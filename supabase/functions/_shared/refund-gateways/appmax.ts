// Adaptador de estorno Appmax (conta nova AppStore / API v1).
// Interface igual ao adaptador do Mercado Pago: consultar pagamento, executar
// estorno e consultar estorno (worker). Credencial: appmax_installations
// (service role). Pedido só encontrado na conta antiga (api/v3) é bloqueado —
// o reembolso dessa conta não foi confirmado na documentação.
// Estorno: POST https://api.appmax.com.br/v1/orders/refund-request
//   { order_id, type: "total" | "partial", value (centavos) }
// Parcial (liberado pelo dono em 29/12): a API aceita, mas não devolve de forma
// confiável o valor já estornado — então o saldo vem do CONTROLE PRÓPRIO
// (gateway_refunds deste pedido). Se a Appmax mostrar estorno que o controle
// não conhece (feito no painel), bloqueia até ser registrado como manual.

const API = "https://api.appmax.com.br";
export const APPMAX_PAID = ["aprovado", "approved", "paid", "pago", "integrado"];
// "autorizado" = análise em andamento, pagamento ainda NÃO capturado
// (mesma regra do appmax-webhook). Nunca é tratado como pago para estorno.
export const APPMAX_AUTHORIZED = ["autorizado", "authorized"];
export const APPMAX_AUTHORIZED_BLOCK = "Pedido Appmax ainda em análise/autorizado — aguarde a aprovação do pagamento para estornar";
export const APPMAX_REFUNDED = ["estornado", "refunded", "reembolsado"];
export const APPMAX_PARTIAL = ["estornado_parcialmente", "partially_refunded", "estorno_parcial", "parcialmente_estornado"];
export const APPMAX_LEGACY_BLOCK = "Conta Appmax antiga — estorno pelo sistema indisponível";
export const APPMAX_OUTSIDE_PARTIAL = "Pedido Appmax já foi parcialmente estornado fora do sistema — registre esse estorno como manual antes de pedir outro por aqui";
/** Estornos que já saíram (ou podem ter saído) do saldo do pedido. */
export const APPMAX_LEDGER_STATUSES = ["concluido", "concluido_manual", "processando", "verificar"];
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Soma do que o sistema já estornou neste pedido Appmax. null = não deu para ler (bloqueia). */
export async function appmaxLedger(supabase: any, orderId: string, excludeRefundId?: string | null): Promise<number | null> {
  try {
    const { data, error } = await supabase.from("gateway_refunds").select("id, amount, status")
      .eq("gateway", "appmax").eq("payment_id", String(orderId)).in("status", APPMAX_LEDGER_STATUSES).limit(100);
    if (error || !Array.isArray(data) || data.length >= 100) return null;
    return r2(data.filter((r: any) => !excludeRefundId || r.id !== excludeRefundId).reduce((a: number, r: any) => a + Number(r.amount || 0), 0));
  } catch (_) { return null; }
}

/** Valor estornado que a própria Appmax informa no pedido, quando informa (API nova: centavos). */
export function appmaxRefundedField(raw: any): number | null {
  const v = raw?.refunded_amount ?? raw?.total_refunded ?? raw?.refund_amount ?? raw?.refund_value;
  const n = Number(v);
  if (v == null || !isFinite(n) || n <= 0) return null;
  return Number.isInteger(n) ? n / 100 : r2(n);
}

let tokenCache: { token: string; exp: number } | null = null;

export async function appmaxToken(supabase: any): Promise<string | null> {
  if (tokenCache && tokenCache.exp > Date.now()) return tokenCache.token;
  const { data } = await supabase.from("appmax_installations")
    .select("merchant_client_id, merchant_client_secret").eq("env", "production").eq("status", "installed").maybeSingle();
  if (!data?.merchant_client_id || !data?.merchant_client_secret) return null;
  const r = await fetch("https://auth.appmax.com.br/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: data.merchant_client_id, client_secret: data.merchant_client_secret }).toString(),
  });
  if (!r.ok) throw new Error(`oauth2 HTTP ${r.status}`);
  const t = String((await r.json()).access_token || "");
  if (!t) throw new Error("oauth2 sem token");
  tokenCache = { token: t, exp: Date.now() + 50 * 60 * 1000 };
  return t;
}

export interface AppmaxPayment {
  orderId: string;
  status: string;
  amount: number | null;      // reais
  method: "pix" | "cartao" | "boleto" | null;
  cardBrand: string | null;
  cardLast4: string | null;
  installments: number | null;
  dateApproved: string | null;
  raw: any;
}

export type AppmaxLookup =
  | { kind: "ok"; payment: AppmaxPayment }
  | { kind: "legacy" }
  | { kind: "not_found" }
  | { kind: "no_credentials" }
  | { kind: "retry"; error: string };

function toReais(v: any, localTotal: number | null): number | null {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return null;
  // A API v1 trabalha em centavos; alguns campos vêm em reais. Decide pela
  // proximidade com o total local quando houver; senão inteiro = centavos.
  if (localTotal && localTotal > 0) {
    const asCents = n / 100;
    return Math.abs(asCents - localTotal) < Math.abs(n - localTotal) ? Math.round(asCents * 100) / 100 : n;
  }
  return Number.isInteger(n) ? n / 100 : n;
}

function normalize(orderId: string, payload: any, localTotal: number | null): AppmaxPayment | null {
  const o = payload?.data?.order || payload?.data || payload?.order || payload;
  if (!o || String(o.id ?? "") !== String(orderId)) return null;
  const pay = o.payment || o.payments?.[0] || {};
  const typeRaw = String(o.payment_type || o.payment_method || pay.type || pay.method || "").toLowerCase();
  const method = typeRaw.includes("pix") ? "pix" : typeRaw.includes("boleto") ? "boleto" : typeRaw ? "cartao" : null;
  const card = pay.card || o.card || {};
  return {
    orderId: String(o.id),
    status: String(o.status || "").toLowerCase(),
    // API v1: total_paid em CENTAVOS (conferido: 35999 = R$ 359,99).
    amount: o.total_paid != null && isFinite(Number(o.total_paid)) && Number(o.total_paid) > 0
      ? Math.round(Number(o.total_paid)) / 100
      : toReais(o.total ?? o.total_amount ?? o.amount ?? pay.amount, localTotal),
    method,
    cardBrand: method === "cartao" ? (String(card.brand || pay.brand || o.card_brand || "").toLowerCase() || "cartao") : null,
    cardLast4: card.last_four_digits || card.last4 || pay.last4 || null,
    installments: Number(o.installments || pay.installments) || null,
    dateApproved: o.paid_at || o.approved_at || pay.paid_at || null,
    raw: o,
  };
}

/** Consulta o pedido na conta nova; se não existir lá, confere se é da conta antiga. */
export async function appmaxGetPayment(supabase: any, orderId: string, localTotal: number | null): Promise<AppmaxLookup> {
  let token: string | null;
  try { token = await appmaxToken(supabase); } catch (e: any) { return { kind: "retry", error: e?.message || "token" }; }
  if (!token) return { kind: "no_credentials" };
  let r: Response;
  try { r = await fetch(`${API}/v1/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }); }
  catch (e: any) { return { kind: "retry", error: e?.message || "rede" }; }
  if (r.status >= 500 || r.status === 429) return { kind: "retry", error: `HTTP ${r.status}` };
  if (r.ok) {
    const p = normalize(orderId, await r.json().catch(() => null), localTotal);
    if (p) return { kind: "ok", payment: p };
  }
  // Não está na conta nova: é da conta antiga?
  const legacy = Deno.env.get("APPMAX_ACCESS_TOKEN");
  if (legacy) {
    try {
      const lr = await fetch(`https://admin.appmax.com.br/api/v3/order/${encodeURIComponent(orderId)}`, { headers: { "access-token": legacy } });
      if (lr.ok) {
        const j = await lr.json().catch(() => null);
        const o = j?.data?.order || j?.data;
        if (o && String(o.id ?? "") === String(orderId)) return { kind: "legacy" };
      }
    } catch (_) { /* sem prova de conta antiga */ }
  }
  return { kind: "not_found" };
}

export interface AppmaxCheck {
  ok: boolean;
  error?: string;
  retry?: boolean;
  payment?: AppmaxPayment;
  remaining?: number;
  refundedSoFar?: number;
}

/** Saldo estornável pelo controle próprio. Pura: recebe o pedido da Appmax e o que o sistema já estornou. */
export function appmaxRefundRoom(p: AppmaxPayment, localTotal: number, ledgerRefunded: number, requestedAmount: number | null): AppmaxCheck {
  if (APPMAX_REFUNDED.includes(p.status)) return { ok: false, error: "Este pagamento já foi totalmente estornado.", payment: p, remaining: 0 };
  if (APPMAX_AUTHORIZED.includes(p.status)) return { ok: false, error: APPMAX_AUTHORIZED_BLOCK, payment: p };
  const partial = APPMAX_PARTIAL.includes(p.status);
  if (!partial && !APPMAX_PAID.includes(p.status)) return { ok: false, error: `Pedido Appmax não consta como pago (status ${p.status || "desconhecido"})`, payment: p };
  const captured = r2(p.amount ?? localTotal);
  if (!(captured > 0)) return { ok: false, error: "Valor do pedido Appmax indisponível — estorno pelo sistema indisponível", payment: p };
  const provider = appmaxRefundedField(p.raw);
  // A Appmax mostra estorno que o controle não conhece: não dá para saber o saldo.
  if ((partial && !(ledgerRefunded > 0.009)) || (provider != null && provider > ledgerRefunded + 0.009)) {
    return { ok: false, error: APPMAX_OUTSIDE_PARTIAL, payment: p };
  }
  const remaining = r2(captured - ledgerRefunded);
  if (!(remaining > 0.009)) return { ok: false, error: "Este pagamento já foi totalmente estornado.", payment: p, remaining: 0, refundedSoFar: ledgerRefunded };
  if (requestedAmount != null && requestedAmount > remaining + 0.009) {
    return { ok: false, error: `Valor maior que o disponível para estorno (${remaining.toFixed(2).replace(".", ",")}).`, payment: p, remaining, refundedSoFar: ledgerRefunded };
  }
  return { ok: true, payment: p, remaining, refundedSoFar: ledgerRefunded };
}

/** Só pedido pago na conta nova; integral ou parcial até o saldo do controle próprio. */
export async function appmaxCheckPayment(supabase: any, orderId: string, localTotal: number, requestedAmount: number | null, excludeRefundId?: string | null): Promise<AppmaxCheck> {
  const look = await appmaxGetPayment(supabase, orderId, localTotal);
  if (look.kind === "retry") return { ok: false, retry: true, error: "Não foi possível consultar o gateway agora" };
  if (look.kind === "no_credentials") return { ok: false, error: "Conta Appmax não conectada — estorno pelo sistema indisponível" };
  if (look.kind === "legacy") return { ok: false, error: APPMAX_LEGACY_BLOCK };
  if (look.kind === "not_found") return { ok: false, error: "Pedido Appmax não encontrado na conta conectada — estorno pelo sistema indisponível" };
  const ledger = await appmaxLedger(supabase, orderId, excludeRefundId);
  if (ledger == null) return { ok: false, retry: true, error: "Não foi possível conferir os estornos já feitos neste pedido", payment: look.payment };
  return appmaxRefundRoom(look.payment, localTotal, ledger, requestedAmount);
}

export type AppmaxRefundResult =
  | { kind: "done"; raw: any; refundId: string | null }
  | { kind: "processing"; raw: any; refundId: string | null }
  | { kind: "verificar"; error: string; raw?: any }
  | { kind: "failed"; error: string; raw?: any };

/** Executa o estorno (integral, ou parcial com opts.partial). Idempotência por consulta prévia do pedido. */
export async function appmaxExecuteRefund(supabase: any, orderId: string, amount: number, opts: { partial?: boolean; localTotal?: number } = {}): Promise<AppmaxRefundResult> {
  const partial = !!opts.partial;
  const pre = await appmaxGetPayment(supabase, orderId, opts.localTotal ?? amount);
  if (pre.kind === "retry") return { kind: "verificar", error: `Não consegui consultar a Appmax antes do estorno (${pre.error}).` };
  if (pre.kind !== "ok") return { kind: "failed", error: pre.kind === "legacy" ? APPMAX_LEGACY_BLOCK : "Pedido Appmax não encontrado na conta conectada." };
  if (APPMAX_REFUNDED.includes(pre.payment.status)) {
    // Parcial com o pedido já todo estornado: nada foi enviado por esta solicitação.
    return partial ? { kind: "failed", error: "Este pagamento já foi totalmente estornado na Appmax.", raw: pre.payment.raw } : { kind: "done", raw: pre.payment.raw, refundId: null };
  }
  if (APPMAX_AUTHORIZED.includes(pre.payment.status)) return { kind: "failed", error: APPMAX_AUTHORIZED_BLOCK, raw: pre.payment.raw };
  if (!APPMAX_PAID.includes(pre.payment.status) && !(partial && APPMAX_PARTIAL.includes(pre.payment.status))) return { kind: "failed", error: `Pedido Appmax não consta como pago (status ${pre.payment.status}).`, raw: pre.payment.raw };

  let token: string | null;
  try { token = await appmaxToken(supabase); } catch (e: any) { return { kind: "verificar", error: `Falha ao autenticar na Appmax: ${e?.message}` }; }
  if (!token) return { kind: "failed", error: "Conta Appmax não conectada." };
  let r: Response;
  try {
    r = await fetch(`${API}/v1/orders/refund-request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ order_id: Number(orderId), type: partial ? "partial" : "total", value: Math.round(amount * 100) }),
    });
  } catch (e: any) {
    return { kind: "verificar", error: `Falha de rede ao chamar a Appmax: ${e?.message}` };
  }
  const raw = await r.json().catch(() => ({}));
  if (r.status >= 500) return { kind: "verificar", error: `Appmax instável (HTTP ${r.status}) — verificando se o estorno foi processado.`, raw };
  if (!r.ok) {
    const msg = String(raw?.message || raw?.error || raw?.text || `HTTP ${r.status}`);
    return { kind: "failed", error: `Appmax recusou o estorno: ${msg}`.slice(0, 400), raw };
  }
  const d = raw?.data || raw;
  const refundId = d?.id != null ? String(d.id) : d?.refund_id != null ? String(d.refund_id) : null;
  const st = String(d?.status || "").toLowerCase();
  if (APPMAX_REFUNDED.includes(st) && !partial) return { kind: "done", raw, refundId };
  return { kind: "processing", raw, refundId };
}

export interface AppmaxPartialEvidence {
  /** O que o controle próprio já tinha estornado ANTES desta solicitação. */
  priorRefunded: number;
  /** refund_value do aviso (webhook) deste pedido, quando houver. */
  webhookRefundValue?: number | null;
}

/** Pura: um estorno PARCIAL já aparece na Appmax? Sem prova, continua pendente (nunca conclui no escuro). */
export function appmaxPartialProgress(p: AppmaxPayment, amount: number, ev: AppmaxPartialEvidence): "done" | "pending" | "not_refunded" {
  if (APPMAX_REFUNDED.includes(p.status)) return "done";
  const provider = appmaxRefundedField(p.raw);
  if (provider != null && provider + 0.009 >= ev.priorRefunded + amount) return "done";
  if (APPMAX_PARTIAL.includes(p.status)) {
    // Primeiro parcial do pedido: o status já prova. Depois disso, só com o valor do aviso.
    if (!(ev.priorRefunded > 0.009)) return "done";
    const w = Number(ev.webhookRefundValue);
    if (isFinite(w) && w > 0 && (Math.abs(w - amount) < 0.009 || Math.abs(w / 100 - amount) < 0.009)) return "done";
    return "pending";
  }
  if (APPMAX_PAID.includes(p.status) || APPMAX_AUTHORIZED.includes(p.status)) return "not_refunded";
  return "pending";
}

/** Worker: confere pelo status do pedido (e, no parcial, pelas provas de appmaxPartialProgress). */
export async function appmaxCheckRefund(supabase: any, orderId: string, amount: number, partial?: AppmaxPartialEvidence): Promise<"done" | "pending" | "not_refunded" | "retry"> {
  const look = await appmaxGetPayment(supabase, orderId, amount);
  if (look.kind === "retry") return "retry";
  if (look.kind !== "ok") return "pending";
  if (partial) return appmaxPartialProgress(look.payment, amount, partial);
  if (APPMAX_REFUNDED.includes(look.payment.status)) return "done";
  // Autorizado ainda não foi capturado: o estorno não aconteceu (libera nova tentativa).
  if (APPMAX_PAID.includes(look.payment.status) || APPMAX_AUTHORIZED.includes(look.payment.status)) return "not_refunded";
  return "pending";
}
