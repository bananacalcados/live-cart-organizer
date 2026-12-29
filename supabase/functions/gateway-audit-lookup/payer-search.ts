// Busca SÓ LEITURA de pagamentos de uma pagadora direto nas contas dos gateways,
// para achar dinheiro que entrou e não ficou ligado a nenhum pedido.
// Só administração. Cada chamada lê um gateway, no máximo 3 leituras de 50 linhas,
// e devolve apenas as linhas que batem com a pagadora (ninguém mais é exposto).
import { z } from "npm:zod@3";
import { listAllMpAccountsForPolling } from "../_shared/mp-account.ts";
import { buildMpHeaders } from "../_shared/mp-http.ts";
import { appmaxToken } from "../_shared/refund-gateways/appmax.ts";
import { resolveAustpayConfig } from "../_shared/austpay.ts";

const TIMEOUT_MS = 12000;
const PAGE = 50;
const MAX_READS = 3;

export const PayerSearchBody = z.object({
  action: z.literal("payer_search"),
  gateway: z.enum(["mercadopago", "pagarme", "appmax_antiga", "appmax_nova", "austpay"]),
  cpf: z.string().regex(/^\d{11}$/).optional(),
  email: z.string().email().max(120).optional(),
  name: z.string().trim().min(5).max(80).optional(),
  phone: z.string().regex(/^\d{8,13}$/).optional(),
  amounts: z.array(z.number().positive().max(100000)).max(6).optional(),
  from: z.string().refine(v => Number.isFinite(Date.parse(v)), "data inválida"),
  to: z.string().refine(v => Number.isFinite(Date.parse(v)), "data inválida"),
  account_index: z.number().int().min(0).max(9).optional(),
  offset: z.number().int().min(0).max(200000).optional(),
  only_approved: z.boolean().optional(),
}).refine(b => b.cpf || b.email || b.name || b.phone, { message: "Informe CPF, e-mail, nome ou telefone" })
  .refine(b => Date.parse(b.to) > Date.parse(b.from) && Date.parse(b.to) - Date.parse(b.from) <= 45 * 86400000, { message: "Período de até 45 dias" });
export type PayerSearchInput = z.infer<typeof PayerSearchBody>;

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const fold = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const maskDoc = (d: string) => d.length >= 6 ? `${d.slice(0, 3)}***${d.slice(-2)}` : d ? "***" : null;

/** Motivos pelos quais uma linha do gateway parece ser da pagadora. Função pura. */
export function payerMatchReasons(input: Pick<PayerSearchInput, "cpf" | "email" | "name" | "phone" | "amounts">, row: { docs: string[]; emails: string[]; names: string[]; phones: string[]; amount: number | null; text?: string }): string[] {
  const why: string[] = [];
  if (input.cpf && row.docs.some(d => digits(d) === input.cpf)) why.push("cpf");
  if (input.email && row.emails.some(e => String(e || "").trim().toLowerCase() === input.email!.toLowerCase())) why.push("email");
  if (input.phone) { const s = input.phone.slice(-8); if (row.phones.some(p => digits(p).length >= 8 && digits(p).slice(-8) === s)) why.push("telefone"); }
  if (input.name) {
    const parts = fold(input.name).split(" ").filter(p => p.length > 2);
    const first = parts[0], rest = parts.slice(1);
    const hit = [...row.names, row.text || ""].some(n => { const f = ` ${fold(n)} `; return !!first && f.includes(` ${first} `) && rest.some(p => f.includes(` ${p} `)); });
    if (hit) why.push("nome");
  }
  if (row.amount != null && (input.amounts || []).some(a => Math.abs(a - row.amount!) < 0.005)) why.push("valor");
  return why;
}

async function get(url: string, headers: Record<string, string>) {
  try {
    const r = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body };
  } catch (e: any) {
    return { ok: false, status: 0, body: null, error: e?.name === "TimeoutError" ? "tempo esgotado" : "falha de rede" };
  }
}
const shape = (v: any) => v && typeof v === "object" ? (Array.isArray(v) ? { lista: v.length, chaves: Object.keys(v[0] || {}).slice(0, 40) } : { chaves: Object.keys(v).slice(0, 40) }) : typeof v;

export async function payerSearch(sb: any, input: PayerSearchInput) {
  const offset = input.offset || 0;
  const out: any = { gateway: input.gateway, de: input.from, ate: input.to, offset, lidas: 0, achados: [] as any[], avisos: [] as string[], fim: false, proximo_offset: null as number | null };

  if (input.gateway === "mercadopago") {
    const accounts = await listAllMpAccountsForPolling(sb);
    const acc = accounts[input.account_index || 0];
    out.contas = accounts.map((a: any) => a.account_name);
    if (!acc) { out.fim = true; out.avisos.push("Conta inexistente."); return out; }
    out.conta = acc.account_name;
    let off = offset;
    for (let i = 0; i < MAX_READS; i++) {
      const qs = new URLSearchParams({ range: "date_created", begin_date: new Date(input.from).toISOString(), end_date: new Date(input.to).toISOString(), sort: "date_created", criteria: "asc", limit: String(PAGE), offset: String(off) });
      if (input.only_approved !== false) qs.set("status", "approved");
      const r = await get(`https://api.mercadopago.com/v1/payments/search?${qs}`, buildMpHeaders({ accessToken: acc.access_token }));
      if (!r.ok) { out.avisos.push(`Mercado Pago (${acc.account_name}): ${(r as any).error || "HTTP " + r.status}`); out.erro = true; break; }
      const rows = r.body?.results || [];
      out.total = r.body?.paging?.total ?? null;
      out.lidas += rows.length;
      for (const p of rows) {
        const bank = p?.point_of_interaction?.transaction_data?.bank_info?.payer || {};
        const addl = p?.additional_info?.payer || {};
        const why = payerMatchReasons(input, {
          docs: [p?.payer?.identification?.number, bank?.identification?.number, p?.card?.cardholder?.identification?.number],
          emails: [p?.payer?.email, bank?.email],
          names: [[p?.payer?.first_name, p?.payer?.last_name].filter(Boolean).join(" "), bank?.account_holder_name, [addl?.first_name, addl?.last_name].filter(Boolean).join(" "), p?.card?.cardholder?.name],
          phones: [[p?.payer?.phone?.area_code, p?.payer?.phone?.number].filter(Boolean).join(""), [addl?.phone?.area_code, addl?.phone?.number].filter(Boolean).join("")],
          amount: Number.isFinite(Number(p?.transaction_amount)) ? Number(p.transaction_amount) : null,
          text: p?.description || "",
        });
        if (!why.length) continue;
        out.achados.push({
          id: String(p.id), conta: acc.account_name, bate_por: why, status: p.status, detalhe: p.status_detail, valor: p.transaction_amount,
          metodo: [p.payment_type_id, p.payment_method_id].filter(Boolean).join("/"), tipo_operacao: p.operation_type,
          criado: p.date_created, aprovado: p.date_approved, referencia: p.external_reference ?? null, descricao: p.description ?? null,
          estornado: p.transaction_amount_refunded ?? 0,
          sem_pedido: !p.external_reference, banco: bank?.long_name ?? null, pix_e2e: p?.point_of_interaction?.transaction_data?.e2e_id ?? null,
          pagador: { nome: [p?.payer?.first_name, p?.payer?.last_name].filter(Boolean).join(" ") || bank?.account_holder_name || p?.card?.cardholder?.name || null, doc: maskDoc(digits(p?.payer?.identification?.number || bank?.identification?.number)), email_bate: why.includes("email") },
        });
      }
      if (rows.length) out.cobertura = { primeira: out.cobertura?.primeira ?? rows[0].date_created, ultima: rows[rows.length - 1].date_created };
      off += rows.length;
      if (rows.length < PAGE) { out.fim = true; break; }
    }
    out.proximo_offset = out.fim ? null : off;
    return out;
  }

  if (input.gateway === "pagarme") {
    const key = Deno.env.get("PAGARME_SECRET_KEY");
    if (!key) { out.fim = true; out.avisos.push("Pagar.me sem credencial configurada."); return out; }
    const auth = { Authorization: `Basic ${btoa(key + ":")}`, Accept: "application/json" };
    const custIds = new Set<string>();
    if (input.cpf) {
      const c = await get(`https://api.pagar.me/core/v5/customers?document=${input.cpf}&size=10`, auth);
      if (!c.ok) out.avisos.push(`Pagar.me clientes por CPF: ${(c as any).error || "HTTP " + c.status}`);
      for (const x of c.body?.data || []) if (digits(x.document) === input.cpf) custIds.add(String(x.id));
    }
    if (input.email && custIds.size < 2) {
      const c = await get(`https://api.pagar.me/core/v5/customers?email=${encodeURIComponent(input.email)}&size=10`, auth);
      if (!c.ok) out.avisos.push(`Pagar.me clientes por e-mail: ${(c as any).error || "HTTP " + c.status}`);
      for (const x of c.body?.data || []) if (String(x.email || "").toLowerCase() === input.email.toLowerCase()) custIds.add(String(x.id));
    }
    out.clientes_encontrados = custIds.size;
    for (const id of [...custIds].slice(0, 1)) {
      const o = await get(`https://api.pagar.me/core/v5/orders?customer_id=${encodeURIComponent(id)}&size=${PAGE}`, auth);
      if (!o.ok) { out.avisos.push(`Pagar.me pedidos: ${(o as any).error || "HTTP " + o.status}`); continue; }
      out.lidas += (o.body?.data || []).length;
      for (const ord of o.body?.data || []) out.achados.push({
        id: String(ord.id), bate_por: ["cliente"], status: ord.status, valor: Number(ord.amount || 0) / 100, criado: ord.created_at, referencia: ord.code ?? null,
        cobrancas: (ord.charges || []).map((c: any) => ({ id: c.id, status: c.status, valor: Number(c.amount || 0) / 100, pago: Number(c.paid_amount || 0) / 100, metodo: c.payment_method, pago_em: c.paid_at ?? null })),
      });
    }
    if (custIds.size > 1) out.avisos.push("Mais de um cadastro no Pagar.me: lido só o primeiro.");
    out.fim = true;
    return out;
  }

  // Appmax e AustPay: lista por página e filtra pela pagadora aqui no servidor.
  let url = "", headers: Record<string, string> = {};
  const page = Math.floor(offset / PAGE) + 1;
  if (input.gateway === "appmax_antiga") {
    const tk = Deno.env.get("APPMAX_ACCESS_TOKEN");
    if (!tk) { out.fim = true; out.avisos.push("Appmax (conta antiga) sem credencial."); return out; }
    url = `https://admin.appmax.com.br/api/v3/order?limit=${PAGE}&offset=${offset}&page=${page}&sortBy=id&sortOrder=desc`; headers = { "access-token": tk };
  } else if (input.gateway === "appmax_nova") {
    let bearer: string | null = null;
    try { bearer = await appmaxToken(sb); } catch { /* aviso abaixo */ }
    if (!bearer) { out.fim = true; out.avisos.push("Appmax (conta nova): não autenticou."); return out; }
    url = `https://api.appmax.com.br/v1/orders?limit=${PAGE}&page=${page}`; headers = { Authorization: `Bearer ${bearer}`, Accept: "application/json" };
  } else {
    const cfg = await resolveAustpayConfig(sb).catch(() => null);
    if (!cfg) { out.fim = true; out.avisos.push("AustPay sem credencial."); return out; }
    const qs = new URLSearchParams({ limit: String(PAGE), page: String(page), created_at_from: new Date(input.from).toISOString(), created_at_to: new Date(input.to).toISOString() });
    url = `${cfg.baseUrl}/v1/transactions?${qs}`; headers = { "Content-Type": "application/json", "x-api-key": cfg.apiKey };
  }
  const r = await get(url, headers);
  if (!r.ok) { out.erro = true; out.fim = true; out.avisos.push(`${input.gateway}: listagem indisponível (${(r as any).error || "HTTP " + r.status})`); out.formato = shape(r.body); return out; }
  const b = r.body;
  const list: any[] = Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : Array.isArray(b?.data?.data) ? b.data.data : Array.isArray(b?.data?.orders) ? b.data.orders : Array.isArray(b?.items) ? b.items : Array.isArray(b?.transactions) ? b.transactions : [];
  out.lidas = list.length;
  const stamp = (o: any) => o?.created_at || o?.createdAt || o?.date_created || null;
  out.cobertura = { primeira: stamp(list[0]), ultima: stamp(list[list.length - 1]), paginacao: shape(b?.meta || b?.pagination || b?.paging || b?.data?.meta || null) };
  out.formato = { resposta: shape(b), linha: shape(list[0]), cliente: shape(list[0]?.customer) };
  const fromMs = Date.parse(input.from), toMs = Date.parse(input.to);
  let older = 0;
  for (const o of list) {
    const c = o?.customer || o?.consumer || o?.payer || {};
    const created = o?.created_at || o?.createdAt || o?.date_created || null;
    const ms = created ? Date.parse(String(created).replace(" ", "T")) : NaN;
    if (Number.isFinite(ms) && ms < fromMs - 86400000) older++;
    if (Number.isFinite(ms) && (ms < fromMs - 86400000 || ms > toMs + 86400000)) continue;
    const cents = input.gateway === "austpay";
    const rawAmt = Number(o?.total ?? o?.amount ?? o?.total_products ?? NaN);
    const amount = Number.isFinite(rawAmt) ? (cents ? rawAmt / 100 : rawAmt) : null;
    const why = payerMatchReasons(input, {
      docs: [c?.document_number, c?.document, c?.cpf, c?.tax_id, o?.customer_document],
      emails: [c?.email, o?.customer_email],
      names: [[c?.firstname, c?.lastname].filter(Boolean).join(" "), c?.fullname, c?.name, o?.customer_name, o?.card_holder_name],
      phones: [c?.telephone, c?.phone, c?.phone_number, o?.customer_phone],
      amount,
    });
    if (!why.length) continue;
    out.achados.push({ id: String(o?.id), bate_por: why, status: o?.status ?? null, valor: amount, metodo: o?.payment_type ?? o?.payment_method ?? null, criado: created, pago_em: o?.paid_at ?? null,
      pagador: { nome: [c?.firstname, c?.lastname].filter(Boolean).join(" ") || c?.fullname || c?.name || null, doc: maskDoc(digits(c?.document_number || c?.document || c?.cpf)) } });
  }
  out.fim = list.length < PAGE || older === list.length;
  out.proximo_offset = out.fim ? null : offset + list.length;
  return out;
}
