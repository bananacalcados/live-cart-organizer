// gateway-audit-lookup — SÓ LEITURA. Confere, ao vivo nos gateways (apenas GET),
// os pagamentos e estornos de pedidos/vendas de uma cliente, para evitar estorno
// em dobro. Não escreve em nenhuma tabela, não estorna, não cancela.
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireAuth } from "../_shared/requireAuth.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
import { listAllMpAccountsForPolling } from "../_shared/mp-account.ts";
import { buildMpHeaders } from "../_shared/mp-http.ts";
import { appmaxToken } from "../_shared/refund-gateways/appmax.ts";
import { resolveAustpayConfig } from "../_shared/austpay.ts";
import {
  type AuditPayment, dedupePayments, normalizeAppmaxOrder, normalizeAustpayTx,
  normalizeMpPayment, normalizePagarmeCharge, summarize,
} from "./rules.ts";
import { PayerSearchBody, payerSearch } from "./payer-search.ts";

const TIMEOUT_MS = 8000;
const MAX = 20;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const Body = z.object({
  phone: z.string().trim().min(8).max(25).optional(),
  order_ids: z.array(z.string().uuid()).max(MAX).optional(),
  sale_ids: z.array(z.string().uuid()).max(MAX).optional(),
  since: z.string().refine(v => Number.isFinite(Date.parse(v)), "data inválida").optional(),
}).refine(b => b.phone || b.order_ids?.length || b.sale_ids?.length, { message: "Informe phone, order_ids ou sale_ids" });

/** GET com tempo curto. Nunca lança: devolve o status e o corpo (ou o erro). */
async function get(url: string, headers: Record<string, string>): Promise<{ ok: boolean; status: number; body: any; error?: string }> {
  try {
    const r = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body };
  } catch (e: any) {
    return { ok: false, status: 0, body: null, error: e?.name === "TimeoutError" ? "tempo esgotado" : "falha de rede" };
  }
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

Deno.serve(withAccessLog("gateway-audit-lookup", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const denied = await requireAuth(req, ["estornos"]);
  if (denied) return denied;

  const raw = await req.json().catch(() => null);
  if (raw?.action === "payer_search") {
    // Busca pela pagadora nas contas: só administração, só leitura.
    const adminDenied = await requireAuth(req, [], true);
    if (adminDenied) return adminDenied;
    const ps = PayerSearchBody.safeParse(raw);
    if (!ps.success) return json({ error: ps.error.flatten() }, 400);
    const u = Deno.env.get("SUPABASE_URL"), k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!u || !k) return json({ error: "Configuração indisponível" }, 503);
    return json(await payerSearch(createClient(u, k), ps.data));
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return json({ error: parsed.error.flatten() }, 400);
  const input = parsed.data;
  const since = new Date(input.since ? Date.parse(input.since) : Date.now() - 45 * 86400000).toISOString();

  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return json({ error: "Configuração indisponível" }, 503);
  const sb = createClient(url, key);
  const avisos: string[] = [];

  // ---------- 1) Pedidos e vendas (banco, só leitura) ----------
  const ORDER_COLS = "id,customer_id,created_at,is_paid,paid_at,pos_sale_id,gateway_amount,mercadopago_payment_id,appmax_order_id,pagarme_order_id,austpay_transaction_id,payment_method_label,payment_confirmed_source,paid_externally,merged_into_order_id";
  const SALE_COLS = "id,customer_name,customer_phone,created_at,status,paid_at,total,source_order_id,payment_gateway,payment_method,mercadopago_payment_id,appmax_order_id,pagarme_order_id,austpay_transaction_id,status_cancelamento";
  const orders = new Map<string, any>(), sales = new Map<string, any>();
  const customers = new Map<string, any>();
  let suffix8: string | null = null;

  if (input.phone) {
    const d = digits(input.phone);
    if (d.length < 8) return json({ error: "Telefone inválido" }, 400);
    suffix8 = d.slice(-8);
    const { data: cust, error: ce } = await sb.from("customers").select("id,full_name,instagram_handle,whatsapp").ilike("whatsapp", `%${suffix8}`).limit(50);
    if (ce) return json({ error: "Consulta de clientes indisponível" }, 503);
    const mine = (cust || []).filter((c: any) => digits(c.whatsapp).slice(-8) === suffix8);
    mine.forEach((c: any) => customers.set(c.id, c));
    if (mine.length) {
      const { data, error } = await sb.from("orders").select(ORDER_COLS).in("customer_id", mine.map((c: any) => c.id)).gte("created_at", since).order("created_at", { ascending: false }).limit(MAX + 1);
      if (error) return json({ error: "Consulta de pedidos indisponível" }, 503);
      if ((data || []).length > MAX) avisos.push(`Mais de ${MAX} pedidos no período: mostrando os ${MAX} mais recentes.`);
      (data || []).slice(0, MAX).forEach((o: any) => orders.set(o.id, o));
    }
    const { data: sd, error: se } = await sb.from("pos_sales").select(SALE_COLS).eq("phone_suffix8", suffix8).gte("created_at", since).order("created_at", { ascending: false }).limit(MAX + 1);
    if (se) return json({ error: "Consulta de vendas indisponível" }, 503);
    if ((sd || []).length > MAX) avisos.push(`Mais de ${MAX} vendas no período: mostrando as ${MAX} mais recentes.`);
    (sd || []).slice(0, MAX).forEach((s: any) => sales.set(s.id, s));
  }
  if (input.order_ids?.length) {
    const { data, error } = await sb.from("orders").select(ORDER_COLS).in("id", input.order_ids);
    if (error) return json({ error: "Consulta de pedidos indisponível" }, 503);
    (data || []).forEach((o: any) => orders.set(o.id, o));
  }
  if (input.sale_ids?.length) {
    const { data, error } = await sb.from("pos_sales").select(SALE_COLS).in("id", input.sale_ids);
    if (error) return json({ error: "Consulta de vendas indisponível" }, 503);
    (data || []).forEach((s: any) => sales.set(s.id, s));
  }
  // Clientes dos pedidos vindos por id + total da venda ligada (valor esperado do pedido).
  const missingCust = [...new Set([...orders.values()].map(o => o.customer_id).filter((id: string) => id && !customers.has(id)))];
  if (missingCust.length) {
    const { data } = await sb.from("customers").select("id,full_name,instagram_handle,whatsapp").in("id", missingCust);
    (data || []).forEach((c: any) => customers.set(c.id, c));
  }
  const linkedTotals = new Map<string, number>();
  [...sales.values()].forEach(s => linkedTotals.set(s.id, Number(s.total)));
  const missingSales = [...new Set([...orders.values()].map(o => o.pos_sale_id).filter((id: string) => id && !linkedTotals.has(id)))];
  if (missingSales.length) {
    const { data } = await sb.from("pos_sales").select("id,total").in("id", missingSales);
    (data || []).forEach((s: any) => linkedTotals.set(s.id, Number(s.total)));
  }

  const allIds = [...orders.keys(), ...sales.keys()];
  if (!allIds.length) return json({ consultado_em: new Date().toISOString(), desde: since, telefone_final: suffix8, resultados: [], avisos: [...avisos, "Nenhum pedido ou venda encontrado."] });

  const { data: attempts, error: ae } = await sb.from("pos_checkout_attempts")
    .select("sale_id,gateway,transaction_id,status,amount,payment_method,created_at").in("sale_id", allIds).not("transaction_id", "is", null).order("created_at", { ascending: false }).limit(1000);
  if (ae) avisos.push("Tentativas de pagamento não carregaram: consulta feita só pelos ids gravados no pedido/venda.");
  const { data: splits } = await sb.from("payment_splits").select("id,order_id,sale_id").or(`order_id.in.(${allIds.join(",")}),sale_id.in.(${allIds.join(",")})`).limit(200);

  // ---------- 2) Credenciais (só para leitura) ----------
  const mpAccounts = await listAllMpAccountsForPolling(sb);
  if (!mpAccounts.length) avisos.push("Nenhuma conta Mercado Pago configurada.");
  let appmaxBearer: string | null = null;
  try { appmaxBearer = await appmaxToken(sb); } catch { avisos.push("Appmax: não foi possível autenticar na conta nova."); }
  const appmaxLegacy = Deno.env.get("APPMAX_ACCESS_TOKEN") || null;
  const pagarmeKey = Deno.env.get("PAGARME_SECRET_KEY") || null;
  const pagarmeAuth = pagarmeKey ? { Authorization: `Basic ${btoa(pagarmeKey + ":")}`, Accept: "application/json" } : null;
  const austpay = await resolveAustpayConfig(sb).catch(() => null);

  // Cache por execução: o mesmo pagamento aparece no pedido e na venda ligada.
  const cache = new Map<string, Promise<{ pagamentos: AuditPayment[]; erros: string[] }>>();
  const once = (k: string, fn: () => Promise<{ pagamentos: AuditPayment[]; erros: string[] }>) => {
    if (!cache.has(k)) cache.set(k, fn());
    return cache.get(k)!;
  };

  const mpById = (id: string, why: string) => once(`mp:${id}`, async () => {
    const erros: string[] = [];
    if (!/^\d{1,30}$/.test(id)) return { pagamentos: [], erros: [] };
    for (const acc of mpAccounts) {
      const r = await get(`https://api.mercadopago.com/v1/payments/${id}`, buildMpHeaders({ accessToken: acc.access_token }));
      if (r.ok && r.body?.id) return { pagamentos: [normalizeMpPayment(r.body, acc.account_name, why)], erros: [] };
      if (r.status !== 404 && r.status !== 401 && r.status !== 403) erros.push(`Mercado Pago ${id} (${acc.account_name}): ${r.error || "HTTP " + r.status}`);
    }
    return { pagamentos: [], erros: erros.length ? erros : [`Mercado Pago ${id}: não encontrado em nenhuma conta`] };
  });
  const mpByRef = (ref: string) => once(`mpref:${ref}`, async () => {
    const pagamentos: AuditPayment[] = [], erros: string[] = [];
    for (const acc of mpAccounts) {
      const r = await get(`https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(ref)}&limit=50&sort=date_created&criteria=desc`, buildMpHeaders({ accessToken: acc.access_token }));
      if (!r.ok) { erros.push(`Mercado Pago busca por referência (${acc.account_name}): ${r.error || "HTTP " + r.status}`); continue; }
      for (const p of r.body?.results || []) if (String(p.external_reference) === ref) pagamentos.push(normalizeMpPayment(p, acc.account_name, "referencia"));
    }
    return { pagamentos, erros };
  });
  const appmaxById = (id: string, why: string) => once(`appmax:${id}`, async () => {
    const erros: string[] = [];
    if (!/^[\w-]{1,40}$/.test(id)) return { pagamentos: [], erros: [] };
    if (appmaxBearer) {
      const r = await get(`https://api.appmax.com.br/v1/orders/${encodeURIComponent(id)}`, { Authorization: `Bearer ${appmaxBearer}`, Accept: "application/json" });
      const p = r.ok ? normalizeAppmaxOrder(id, r.body, why, "nova") : null;
      if (p) return { pagamentos: [p], erros: [] };
      if (!r.ok && r.status !== 404) erros.push(`Appmax ${id} (conta nova): ${r.error || "HTTP " + r.status}`);
    }
    if (appmaxLegacy) {
      const r = await get(`https://admin.appmax.com.br/api/v3/order/${encodeURIComponent(id)}`, { "access-token": appmaxLegacy });
      const p = r.ok ? normalizeAppmaxOrder(id, r.body, why, "antiga") : null;
      if (p) return { pagamentos: [p], erros: [] };
      if (!r.ok && r.status !== 404) erros.push(`Appmax ${id} (conta antiga): ${r.error || "HTTP " + r.status}`);
    }
    return { pagamentos: [], erros: erros.length ? erros : [`Appmax ${id}: não encontrado`] };
  });
  const pagarmeById = (id: string, why: string) => once(`pagarme:${id}`, async () => {
    if (!pagarmeAuth) return { pagamentos: [], erros: ["Pagar.me sem credencial configurada"] };
    if (!/^[\w-]{1,60}$/.test(id)) return { pagamentos: [], erros: [] };
    const pagamentos: AuditPayment[] = [], erros: string[] = [];
    if (id.startsWith("ch_")) {
      const r = await get(`https://api.pagar.me/core/v5/charges/${encodeURIComponent(id)}`, pagarmeAuth);
      if (r.ok && r.body?.id) pagamentos.push(normalizePagarmeCharge(r.body, why));
      else erros.push(`Pagar.me ${id}: ${r.error || "HTTP " + r.status}`);
      return { pagamentos, erros };
    }
    const o = await get(`https://api.pagar.me/core/v5/orders/${encodeURIComponent(id)}`, pagarmeAuth);
    if (o.ok) for (const c of o.body?.charges || []) pagamentos.push(normalizePagarmeCharge({ ...c, order_id: id }, why));
    else erros.push(`Pagar.me pedido ${id}: ${o.error || "HTTP " + o.status}`);
    const l = await get(`https://api.pagar.me/core/v5/charges?order_id=${encodeURIComponent(id)}&size=30`, pagarmeAuth);
    if (l.ok) for (const c of l.body?.data || []) pagamentos.push(normalizePagarmeCharge({ ...c, order_id: id }, why));
    else if (!o.ok) erros.push(`Pagar.me cobranças de ${id}: ${l.error || "HTTP " + l.status}`);
    return { pagamentos: dedupePayments(pagamentos), erros };
  });
  const austpayById = (id: string, why: string) => once(`austpay:${id}`, async () => {
    if (!austpay) return { pagamentos: [], erros: ["AustPay sem credencial configurada"] };
    if (!/^[\w-]{1,80}$/.test(id)) return { pagamentos: [], erros: [] };
    const r = await get(`${austpay.baseUrl}/v1/transactions/${encodeURIComponent(id)}`, { "Content-Type": "application/json", "x-api-key": austpay.apiKey });
    const p = r.ok ? normalizeAustpayTx(r.body, why) : null;
    return p ? { pagamentos: [p], erros: [] } : { pagamentos: [], erros: [`AustPay ${id}: ${r.error || "HTTP " + r.status}`] };
  });

  // ---------- 3) Consulta ao vivo por pedido/venda ----------
  type Entity = { tipo: "pedido" | "venda"; row: any };
  const entities: Entity[] = [...[...orders.values()].map(row => ({ tipo: "pedido" as const, row })), ...[...sales.values()].map(row => ({ tipo: "venda" as const, row }))];

  const results = await pool(entities, 3, async ({ tipo, row }) => {
    const mine = (attempts || []).filter((a: any) => a.sale_id === row.id);
    const jobs: Promise<{ pagamentos: AuditPayment[]; erros: string[] }>[] = [];
    if (row.mercadopago_payment_id) jobs.push(mpById(String(row.mercadopago_payment_id), "id_gravado"));
    jobs.push(mpByRef(row.id));
    if (row.appmax_order_id) jobs.push(appmaxById(String(row.appmax_order_id), "id_gravado"));
    if (row.pagarme_order_id) jobs.push(pagarmeById(String(row.pagarme_order_id), "id_gravado"));
    if (row.austpay_transaction_id) jobs.push(austpayById(String(row.austpay_transaction_id), "id_gravado"));
    for (const a of mine) {
      const g = String(a.gateway || "").toLowerCase(), tx = String(a.transaction_id || "");
      if (!tx) continue;
      if (g.includes("mercado")) jobs.push(mpById(tx, "tentativa"));
      // Tentativas guardam às vezes um id interno (uuid), que não existe no gateway: pula.
      else if (g.includes("appmax")) { if (/^\d{1,20}$/.test(tx)) jobs.push(appmaxById(tx, "tentativa")); }
      else if (g.includes("pagar")) { if (/^(or|ch)_/.test(tx)) jobs.push(pagarmeById(tx, "tentativa")); }
      else if (g.includes("austpay") || g.includes("rinne")) jobs.push(austpayById(tx, "tentativa"));
    }
    const done = await Promise.all(jobs);
    const pagamentos = dedupePayments(done.flatMap(d => d.pagamentos)).sort((a, b) => String(a.data_criacao || "").localeCompare(String(b.data_criacao || "")));
    const erros = [...new Set(done.flatMap(d => d.erros))];
    const cust = tipo === "pedido" ? customers.get(row.customer_id) : null;
    const esperado = tipo === "venda" ? Number(row.total)
      : row.gateway_amount != null ? Number(row.gateway_amount)
      : row.pos_sale_id && linkedTotals.has(row.pos_sale_id) ? linkedTotals.get(row.pos_sale_id)! : null;
    return {
      id: row.id, tipo,
      cliente: tipo === "venda" ? { nome: row.customer_name, telefone: row.customer_phone } : { nome: cust?.full_name ?? null, instagram: cust?.instagram_handle ?? null, telefone: cust?.whatsapp ?? null },
      criado_em: row.created_at, pago_em: row.paid_at,
      situacao: tipo === "venda" ? row.status : (row.is_paid ? "pago" : "nao_pago"),
      vinculo: tipo === "venda" ? (row.source_order_id ? { pedido: row.source_order_id } : null) : (row.pos_sale_id ? { venda: row.pos_sale_id } : null),
      valor_esperado: Number.isFinite(esperado as number) ? esperado : null,
      ids_gravados: { mercadopago: row.mercadopago_payment_id ?? null, appmax: row.appmax_order_id ?? null, pagarme: row.pagarme_order_id ?? null, austpay: row.austpay_transaction_id ?? null },
      pagamento_dividido: (splits || []).some((s: any) => s.order_id === row.id || s.sale_id === row.id),
      tentativas: mine.map((a: any) => ({ gateway: a.gateway, transaction_id: a.transaction_id, status: a.status, valor: a.amount, metodo: a.payment_method, data: a.created_at })),
      pagamentos, erros_consulta: erros,
      resumo: { ...summarize(pagamentos, Number.isFinite(esperado as number) ? (esperado as number) : null), consulta_incompleta: erros.length > 0 },
    };
  });

  // ---------- 4) Estornos já registrados no sistema ----------
  const paymentIds = [...new Set(results.flatMap(r => [...r.pagamentos.map(p => p.id), ...Object.values(r.ids_gravados).filter(Boolean).map(String)]))];
  const REFUND_COLS = "id,gateway,source,source_id,payment_id,refund_id,amount,refund_type,reason,status,created_at,approved_at,completed_at,manual_done_at,manual_reference,receipt_code,receipt_path,receipt_sent_at,error_message";
  const refundRows = new Map<string, any>();
  const { data: bySource, error: re1 } = await sb.from("gateway_refunds").select(REFUND_COLS).in("source_id", allIds).limit(500);
  (bySource || []).forEach((r: any) => refundRows.set(r.id, r));
  let re2: any = null;
  for (let i = 0; i < paymentIds.length; i += 100) {
    const { data, error } = await sb.from("gateway_refunds").select(REFUND_COLS).in("payment_id", paymentIds.slice(i, i + 100)).limit(500);
    if (error) re2 = error;
    (data || []).forEach((r: any) => refundRows.set(r.id, r));
  }
  if (re1 || re2) avisos.push("Estornos registrados no sistema não carregaram por completo.");
  const fmtRefund = (r: any) => ({
    id: r.id, gateway: r.gateway, origem: r.source, origem_id: r.source_id, pagamento_id: r.payment_id, estorno_id: r.refund_id,
    valor: Number(r.amount), tipo: r.refund_type, motivo: r.reason, status: r.status,
    pedido_em: r.created_at, aprovado_em: r.approved_at, concluido_em: r.completed_at ?? r.manual_done_at,
    protocolo_manual: r.manual_reference, comprovante: r.receipt_code ? { codigo: r.receipt_code, gerado: !!r.receipt_path, enviado_em: r.receipt_sent_at } : null,
    erro: r.error_message,
  });

  const resultados = results.map(r => {
    const pids = new Set([...r.pagamentos.map(p => p.id), ...Object.values(r.ids_gravados).filter(Boolean).map(String)]);
    return { ...r, estornos_registrados: [...refundRows.values()].filter(x => x.source_id === r.id || pids.has(String(x.payment_id))).map(fmtRefund) };
  });

  // Resumo geral sem contar duas vezes o pagamento que aparece no pedido e na venda ligada.
  const unique = dedupePayments(resultados.flatMap(r => r.pagamentos));
  const geral = summarize(unique, null);
  return json({
    consultado_em: new Date().toISOString(), desde: since, telefone_final: suffix8,
    contas_mercadopago: mpAccounts.map(a => a.account_name),
    gateways_consultados: { mercadopago: mpAccounts.length > 0, appmax_nova: !!appmaxBearer, appmax_antiga: !!appmaxLegacy, pagarme: !!pagarmeAuth, austpay: !!austpay },
    resumo_geral: {
      pagamentos_distintos_aprovados: geral.pagamentos_aprovados, aprovados_total: geral.aprovados_total,
      estornado_total: geral.estornado_total, liquido_recebido: geral.liquido_recebido,
      alguma_possivel_duplicidade: resultados.some(r => r.resumo.possivel_duplicidade),
    },
    resultados, avisos,
  });
}));
