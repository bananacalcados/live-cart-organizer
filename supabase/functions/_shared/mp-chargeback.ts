// Chargeback (contestação) do Mercado Pago: busca o caso, casa com a venda, grava e bloqueia.
// Usado pelo payment-webhook e pela importação (mp-chargeback-sync). A gravação, o casamento
// e o bloqueio acontecem numa única transação no banco (RPC mp_chargeback_register).
// Nunca registra o access token em log nem em resposta.
import { buildMpHeaders, mpGetPayment } from "./mp-http.ts";

const MP_API = "https://api.mercadopago.com";

export interface MpCbAccount {
  account_id: string | null;
  access_token: string;
  account_name: string;
  mp_user_id?: string | null;
}

export interface MpCbInput {
  caseId?: string;
  paymentId?: string;
  /** Pagamento já consultado na API (evita nova chamada). */
  payment?: any;
  /** Conta que já respondeu por este pagamento. */
  account?: MpCbAccount | null;
  /** Quando informado, o caso precisa ser deste pagamento (número digitado pela equipe). */
  expectPaymentId?: string;
}

export interface MpCbResult {
  ok: boolean;
  skipped?: string;
  error?: string;
  id?: string;
  created?: boolean;
  changed?: boolean;
  match_status?: string;
  matched_via?: string | null;
  banned?: boolean;
  ban_error?: string | null;
  case_id?: string | null;
  payment_id?: string | null;
}

/** JSON.parse que preserva inteiros longos (o id do caso passa de 2^53) como texto. */
export function parseJsonBigIds(raw: string): any {
  return JSON.parse(raw.replace(/([:\[,]\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
}

/** data.id exatamente como veio no corpo da notificação (sem perder dígitos). */
export function rawDataId(rawBody: string): string {
  try {
    const id = parseJsonBigIds(rawBody || "{}")?.data?.id;
    return id === undefined || id === null ? "" : String(id);
  } catch {
    return "";
  }
}

/** Notificação de chargeback: tipo/tópico de chargeback ou ação começando com "chargeback". */
export function isChargebackNotification(type: unknown, body: any): boolean {
  const t = String(type || "").toLowerCase();
  if (t === "chargebacks" || t === "chargeback" || t === "topic_chargebacks_wh") return true;
  const actions = [body?.action, ...(Array.isArray(body?.actions) ? body.actions : [])];
  return actions.some((a) => typeof a === "string" && a.toLowerCase().startsWith("chargeback"));
}

const digits = (v: unknown) => (/^\d+$/.test(String(v ?? "")) ? String(v) : "");
const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

async function listAccounts(supabase: any, first?: MpCbAccount | null): Promise<MpCbAccount[]> {
  const out: MpCbAccount[] = [];
  const { data, error } = await supabase
    .from("mercadopago_accounts")
    .select("id, name, access_token, mp_user_id, is_active")
    .order("is_active", { ascending: false });
  if (error) console.warn("[mp-chargeback] contas:", error.message);
  for (const r of data || []) {
    if (!r.access_token) continue;
    out.push({ account_id: r.id, access_token: r.access_token, account_name: r.name, mp_user_id: r.mp_user_id });
  }
  const envToken = Deno.env.get("MERCADOPAGO_ACCESS_TOKEN");
  if (envToken && !out.some((a) => a.access_token === envToken)) {
    out.push({ account_id: null, access_token: envToken, account_name: "Conta Legado (env)", mp_user_id: null });
  }
  if (first) {
    const i = out.findIndex((a) => a.access_token === first.access_token);
    if (i > 0) out.unshift(...out.splice(i, 1));
    else if (i < 0) out.unshift(first);
  }
  return out;
}

const sellerCache = new Map<string, string>();

/** Seller id (X-Caller-Id). Busca em /users/me e grava na conta uma única vez. */
async function sellerId(supabase: any, acct: MpCbAccount): Promise<string> {
  if (acct.mp_user_id) return String(acct.mp_user_id);
  const cached = sellerCache.get(acct.access_token);
  if (cached) return cached;
  const res = await fetch(`${MP_API}/users/me`, { headers: buildMpHeaders({ accessToken: acct.access_token }) });
  if (!res.ok) {
    await res.text().catch(() => "");
    return "";
  }
  const id = text((await res.json())?.id);
  if (!id) return "";
  sellerCache.set(acct.access_token, id);
  acct.mp_user_id = id;
  if (acct.account_id) {
    const { error } = await supabase.from("mercadopago_accounts").update({ mp_user_id: id }).eq("id", acct.account_id).is("mp_user_id", null);
    if (error) console.warn("[mp-chargeback] mp_user_id:", error.message);
  }
  return id;
}

async function fetchCase(supabase: any, caseId: string, accounts: MpCbAccount[]) {
  for (const acct of accounts) {
    try {
      const sid = await sellerId(supabase, acct);
      if (!sid) continue;
      const res = await fetch(`${MP_API}/v1/chargebacks/${caseId}`, {
        headers: { ...buildMpHeaders({ accessToken: acct.access_token }), "X-Caller-Id": sid },
      });
      const body = await res.text();
      if (res.ok) return { data: parseJsonBigIds(body), account: acct };
      console.log(`[mp-chargeback] caso ${caseId} conta ${acct.account_name}: HTTP ${res.status}`);
    } catch (e) {
      console.warn(`[mp-chargeback] caso ${caseId} conta ${acct.account_name}:`, e instanceof Error ? e.message : "erro");
    }
  }
  return null;
}

async function fetchPayment(paymentId: string, accounts: MpCbAccount[]) {
  for (const acct of accounts) {
    try {
      const res = await mpGetPayment(acct.access_token, paymentId);
      if (res.ok) return { data: await res.json(), account: acct };
      await res.text().catch(() => "");
    } catch (e) {
      console.warn(`[mp-chargeback] pagamento ${paymentId}:`, e instanceof Error ? e.message : "erro");
    }
  }
  return null;
}

/** Dados do pagador vindos do Mercado Pago (usados só quando não há venda casada). */
export function payerFromPayment(pay: any): Record<string, string> {
  const p = pay?.payer ?? {};
  const ap = pay?.additional_info?.payer ?? {};
  const holder = pay?.card?.cardholder ?? {};
  const join = (...v: unknown[]) => v.map(text).filter(Boolean).join(" ");
  const phone = (ph: any) => `${text(ph?.area_code)}${text(ph?.number)}`.replace(/\D/g, "");
  const out: Record<string, string> = {
    name: join(p.first_name, p.last_name) || join(ap.first_name, ap.last_name) || text(holder.name),
    email: text(p.email),
    cpf: text(p.identification?.number) || text(holder.identification?.number),
    phone: phone(p.phone) || phone(ap.phone),
    cep: text(ap.address?.zip_code),
    street: text(ap.address?.street_name),
    number: text(ap.address?.street_number),
  };
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}

function slimPayment(pay: any) {
  if (!pay) return null;
  return {
    id: pay.id, status: pay.status, status_detail: pay.status_detail, external_reference: pay.external_reference,
    transaction_amount: pay.transaction_amount, currency_id: pay.currency_id, installments: pay.installments,
    payment_method_id: pay.payment_method_id, payment_type_id: pay.payment_type_id,
    date_created: pay.date_created, date_approved: pay.date_approved, date_last_updated: pay.date_last_updated,
    description: pay.description, payer: pay.payer ?? null, additional_info_payer: pay.additional_info?.payer ?? null,
    card: pay.card ? { first_six_digits: pay.card.first_six_digits, last_four_digits: pay.card.last_four_digits, cardholder: pay.card.cardholder ?? null } : null,
  };
}

/** Id do caso quando o próprio pagamento o informa. */
export function caseIdFromPayment(pay: any): string {
  const list = Array.isArray(pay?.chargebacks) ? pay.chargebacks : [];
  const first = list[0];
  return digits(typeof first === "object" && first ? first.id : first) || digits(pay?.chargeback_id) || digits(pay?.chargeback?.id);
}

/** Monta o que a RPC grava. Função pura (testada sem rede). */
export function buildRegisterPayload(args: { caseId: string; paymentId: string; accountId: string | null; cb: any; payment: any }) {
  const { cb, payment } = args;
  const payStatus = payment
    ? (payment.status === "charged_back" ? text(payment.status_detail) || "charged_back" : text(payment.status))
    : "";
  const p: Record<string, unknown> = {
    case_id: args.caseId || null,
    payment_id: args.paymentId || null,
    account_id: args.accountId,
    amount: cb?.amount ?? payment?.transaction_amount ?? null,
    date: cb?.date_created ?? payment?.date_last_updated ?? payment?.date_created ?? null,
    mp_status: text(cb?.status) || payStatus || null,
    mp_reason: text(cb?.reason) || null,
    external_reference: text(payment?.external_reference) || null,
    payer: payerFromPayment(payment),
    payload: { chargeback: cb ?? null, payment: slimPayment(payment) },
  };
  if (cb) {
    p.documentation_status = text(cb.documentation_status) || null;
    p.documentation_deadline = cb.date_documentation_deadline ?? null;
    p.coverage_applied = typeof cb.coverage_applied === "boolean" ? cb.coverage_applied : null;
    const eligible = cb.coverage_eligible ?? cb.coverage_elegible;
    p.coverage_eligible = typeof eligible === "boolean" ? eligible : null;
  }
  return p;
}

/** Registra/atualiza um chargeback a partir do caso e/ou do pagamento. */
export async function syncMpChargeback(supabase: any, input: MpCbInput): Promise<MpCbResult> {
  let caseId = digits(input.caseId);
  let paymentId = digits(input.paymentId) || digits(input.payment?.id);
  if (!caseId && !paymentId) return { ok: false, error: "sem_id" };

  const accounts = await listAccounts(supabase, input.account);
  if (accounts.length === 0) return { ok: false, error: "sem_conta" };

  let cb: any = null;
  let account: MpCbAccount | null = input.account ?? null;
  if (caseId) {
    const found = await fetchCase(supabase, caseId, accounts);
    if (found) {
      cb = found.data;
      account = found.account;
      const casePayments = (Array.isArray(cb?.payments) ? cb.payments : []).map((p: unknown) => digits(typeof p === "object" && p ? (p as any).id : p)).filter(Boolean);
      const expect = digits(input.expectPaymentId);
      if (expect && casePayments.length > 0 && !casePayments.includes(expect)) {
        return { ok: false, error: "caso_de_outro_pagamento", case_id: caseId, payment_id: expect };
      }
      if (!paymentId) paymentId = casePayments[0] || "";
    } else if (input.expectPaymentId) {
      return { ok: false, error: "caso_nao_encontrado", case_id: caseId, payment_id: paymentId || null };
    }
  }

  let payment = input.payment ?? null;
  if (!payment && paymentId) {
    const ordered = account ? [account, ...accounts.filter((a) => a.access_token !== account!.access_token)] : accounts;
    const found = await fetchPayment(paymentId, ordered);
    if (found) {
      payment = found.data;
      account = account ?? found.account;
    }
  }

  if (!cb && payment) {
    const fromPayment = caseIdFromPayment(payment);
    if (fromPayment && !caseId) {
      const ordered = account ? [account, ...accounts.filter((a) => a.access_token !== account!.access_token)] : accounts;
      const found = await fetchCase(supabase, fromPayment, ordered);
      if (found) {
        cb = found.data;
        caseId = fromPayment;
        account = found.account;
      }
    }
  }

  // Sem o caso confirmado, só registra se o próprio pagamento está como chargeback.
  if (!cb && payment?.status !== "charged_back") {
    return { ok: true, skipped: caseId ? "caso_nao_encontrado" : "pagamento_sem_chargeback", case_id: caseId || null, payment_id: paymentId || null };
  }

  const payload = buildRegisterPayload({ caseId, paymentId, accountId: account?.account_id ?? null, cb, payment });
  const { data, error } = await supabase.rpc("mp_chargeback_register", { p: payload });
  if (error) {
    console.error("[mp-chargeback] gravação falhou:", error.message);
    return { ok: false, error: error.message, case_id: caseId || null, payment_id: paymentId || null };
  }
  return { ok: true, ...(data || {}), case_id: caseId || null, payment_id: paymentId || null };
}

/** Importação: todos os pagamentos em chargeback de todas as contas. */
export async function importMpChargebacks(supabase: any, maxPages = 20) {
  const accounts = await listAccounts(supabase);
  const seen = new Set<string>();
  const summary = { accounts: [] as Array<Record<string, unknown>>, found: 0, created: 0, updated: 0, matched: 0, unmatched: 0, banned: 0, errors: 0, with_case: 0 };
  for (const acct of accounts) {
    const row = { account: acct.account_name, found: 0, http: 200 as number };
    for (let page = 0; page < maxPages; page++) {
      const url = `${MP_API}/v1/payments/search?status=charged_back&sort=date_created&criteria=desc&limit=50&offset=${page * 50}`;
      const res = await fetch(url, { headers: buildMpHeaders({ accessToken: acct.access_token }) });
      if (!res.ok) {
        row.http = res.status;
        await res.text().catch(() => "");
        break;
      }
      const results: any[] = (await res.json())?.results || [];
      for (const pay of results) {
        const pid = digits(pay?.id);
        if (!pid || seen.has(pid)) continue;
        seen.add(pid);
        row.found++;
        summary.found++;
        const out = await syncMpChargeback(supabase, { paymentId: pid, payment: pay, account: acct });
        if (!out.ok) { summary.errors++; continue; }
        if (out.skipped) continue;
        if (out.case_id) summary.with_case++;
        if (out.created) summary.created++; else if (out.changed) summary.updated++;
        if (out.match_status === "matched") summary.matched++; else summary.unmatched++;
        if (out.banned) summary.banned++;
      }
      if (results.length < 50) break;
    }
    summary.accounts.push(row);
  }
  return summary;
}

/** Consulta o caso direto no Mercado Pago (usado antes de enviar a contestação). */
export async function loadMpCase(supabase: any, caseId: string, preferAccountId?: string | null) {
  const id = digits(caseId);
  if (!id) return null;
  const accounts = await listAccounts(supabase);
  const ordered = preferAccountId ? [...accounts].sort((a, b) => Number(b.account_id === preferAccountId) - Number(a.account_id === preferAccountId)) : accounts;
  const found = await fetchCase(supabase, id, ordered);
  if (!found) return null;
  return { data: found.data, account: found.account, sellerId: await sellerId(supabase, found.account) };
}
