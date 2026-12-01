// Adaptador de estorno Pagar.me (API v5). Mesma interface dos outros adaptadores:
// consultar, executar e conferir. Credencial: PAGARME_SECRET_KEY (Basic auth).
// Estorno: DELETE /core/v5/charges/{charge_id} { amount (centavos) } — total ou parcial,
// cartão (volta no cartão) e Pix (devolução Pix). Idempotency-Key = idempotency_key da linha.
// Falha de rede/5xx => "verificar" (nunca repete sozinho); o worker/webhook re-consulta a charge.

const API = "https://api.pagar.me/core/v5";
export const PAGARME_PAID = ["paid", "overpaid"];
export const PAGARME_REFUNDED = ["canceled", "refunded"];

export interface PagarmeCharge {
  orderId: string;
  chargeId: string;
  status: string;
  method: "pix" | "cartao" | "debito" | "boleto" | null;
  paidCents: number;
  canceledCents: number;
  cardBrand: string | null;
  cardLast4: string | null;
  installments: number | null;
  dateApproved: string | null;
  lastTxStatus: string | null;
  raw: any;
}

export type PagarmeLookup =
  | { kind: "ok"; charge: PagarmeCharge }
  | { kind: "not_found" } | { kind: "no_credentials" } | { kind: "ambiguous" }
  | { kind: "retry"; error: string };

function auth() {
  const key = Deno.env.get("PAGARME_SECRET_KEY");
  return key ? `Basic ${btoa(key + ":")}` : null;
}

export function normalizeCharge(orderId: string, c: any): PagarmeCharge {
  const pm = String(c?.payment_method || "").toLowerCase();
  const tx = c?.last_transaction || {};
  const card = tx.card || {};
  return {
    orderId, chargeId: String(c.id), status: String(c.status || "").toLowerCase(),
    method: pm === "pix" ? "pix" : pm === "credit_card" ? "cartao" : pm === "debit_card" ? "debito" : pm === "boleto" ? "boleto" : null,
    paidCents: Math.round(Number(c.paid_amount ?? (PAGARME_PAID.includes(String(c.status)) ? c.amount : 0)) || 0),
    canceledCents: Math.round(Number(c.canceled_amount ?? 0) || 0),
    cardBrand: card.brand ? String(card.brand).toLowerCase() : null,
    cardLast4: card.last_four_digits || null,
    installments: Number(tx.installments) || null,
    dateApproved: c.paid_at || null,
    lastTxStatus: tx.status ? String(tx.status).toLowerCase() : null,
    raw: { id: c.id, status: c.status, amount: c.amount, paid_amount: c.paid_amount, canceled_amount: c.canceled_amount, payment_method: c.payment_method, last_transaction: { id: tx.id, status: tx.status, transaction_type: tx.transaction_type } },
  };
}

/** Escolhe a charge paga (ou já estornada) da order. Mais de uma paga = ambíguo (fail closed). */
export async function pagarmeGetCharge(orderId: string): Promise<PagarmeLookup> {
  const a = auth();
  if (!a) return { kind: "no_credentials" };
  let r: Response;
  try { r = await fetch(`${API}/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: a, Accept: "application/json" } }); }
  catch (e: any) { return { kind: "retry", error: e?.message || "rede" }; }
  if (r.status >= 500 || r.status === 429) return { kind: "retry", error: `HTTP ${r.status}` };
  if (!r.ok) return { kind: "not_found" };
  const j = await r.json().catch(() => null);
  if (!j || String(j.id) !== String(orderId)) return { kind: "not_found" };
  const charges = (Array.isArray(j.charges) ? j.charges : []).map((c: any) => normalizeCharge(orderId, c));
  const relevant = charges.filter((c: PagarmeCharge) => c.paidCents > 0 || PAGARME_PAID.includes(c.status));
  if (relevant.length > 1) return { kind: "ambiguous" };
  if (relevant.length === 1) return { kind: "ok", charge: relevant[0] };
  if (charges.length === 1) return { kind: "ok", charge: charges[0] };
  return charges.length ? { kind: "ambiguous" } : { kind: "not_found" };
}

export interface PagarmeCheck { ok: boolean; error?: string; retry?: boolean; payment?: PagarmeCharge; remaining?: number; refundedSoFar?: number }

export async function pagarmeCheckPayment(orderId: string, requestedAmount: number | null): Promise<PagarmeCheck> {
  const look = await pagarmeGetCharge(orderId);
  if (look.kind === "retry") return { ok: false, retry: true, error: "Não foi possível consultar o gateway agora" };
  if (look.kind === "no_credentials") return { ok: false, error: "Chave do Pagar.me não configurada — estorno pelo sistema indisponível" };
  if (look.kind === "ambiguous") return { ok: false, error: "Pedido Pagar.me com mais de uma cobrança — estorno pelo sistema indisponível" };
  if (look.kind === "not_found") return { ok: false, error: "Pedido não encontrado no Pagar.me — estorno pelo sistema indisponível" };
  const p = look.charge;
  const remainingCents = Math.max(0, p.paidCents - p.canceledCents);
  const remaining = remainingCents / 100, refundedSoFar = p.canceledCents / 100;
  if (p.status === "chargedback") return { ok: false, error: "Cobrança em chargeback no Pagar.me — estorno pelo sistema bloqueado", payment: p };
  if (PAGARME_REFUNDED.includes(p.status) || (p.paidCents > 0 && remainingCents === 0)) return { ok: false, error: "Este pagamento já foi totalmente estornado.", payment: p, remaining: 0, refundedSoFar };
  if (!PAGARME_PAID.includes(p.status)) return { ok: false, error: `Cobrança Pagar.me não consta como paga (status ${p.status || "desconhecido"})`, payment: p };
  if (p.method === "boleto") return { ok: false, error: "Boleto Pagar.me — estorno pelo sistema indisponível", payment: p };
  if (requestedAmount != null && Math.round(requestedAmount * 100) > remainingCents) {
    return { ok: false, error: `Valor acima do disponível para estorno (${remaining.toFixed(2).replace(".", ",")}).`, payment: p, remaining, refundedSoFar };
  }
  return { ok: true, payment: p, remaining, refundedSoFar };
}

/** Traduz a recusa do Pagar.me para a equipe. */
export function pagarmeErrorMessage(status: number, raw: any): string {
  const parts: string[] = [];
  if (raw?.message) parts.push(String(raw.message));
  if (raw?.errors && typeof raw.errors === "object") for (const v of Object.values(raw.errors)) parts.push(...(Array.isArray(v) ? v.map(String) : [String(v)]));
  const txt = parts.join(" ");
  const t = txt.toLowerCase();
  if (/insufficient|saldo|balance/.test(t)) return "Saldo insuficiente na conta Pagar.me para fazer o estorno.";
  if (/already|j[aá] (foi )?(cancel|estorn)|canceled|cancelad/.test(t)) return "Esta cobrança já foi estornada no Pagar.me.";
  if (/expir|prazo|deadline|limit.*(day|dia)|too old/.test(t)) return "Prazo para estorno expirado no Pagar.me.";
  if (/amount|valor/.test(t) && /(greater|maior|exceed|invalid)/.test(t)) return "Valor do estorno maior que o disponível no Pagar.me.";
  if (status === 401 || status === 403) return "Chave do Pagar.me sem permissão para estornar.";
  if (status === 404) return "Cobrança não encontrada no Pagar.me.";
  return `Pagar.me recusou o estorno: ${txt || `HTTP ${status}`}`.slice(0, 400);
}

export type PagarmeRefundResult =
  | { kind: "done"; raw: any; refundId: string | null; apiStatus: string }
  | { kind: "processing"; raw: any; refundId: string | null; apiStatus: string }
  | { kind: "verificar"; error: string; raw?: any }
  | { kind: "failed"; error: string; raw?: any };

/** Executa. row: { payment_id (order id), amount, idempotency_key }. */
export async function pagarmeExecuteRefund(row: { payment_id: string; amount: number; idempotency_key?: string | null }): Promise<PagarmeRefundResult> {
  const pre = await pagarmeCheckPayment(String(row.payment_id), Number(row.amount));
  if (pre.retry) return { kind: "verificar", error: "Não consegui consultar o Pagar.me antes do estorno." };
  if (!pre.ok || !pre.payment) return { kind: "failed", error: pre.error || "Cobrança não verificável." };
  const before = pre.payment.canceledCents;
  const cents = Math.round(Number(row.amount) * 100);
  const a = auth()!;
  let r: Response;
  try {
    r = await fetch(`${API}/charges/${encodeURIComponent(pre.payment.chargeId)}`, {
      method: "DELETE",
      headers: { Authorization: a, "Content-Type": "application/json", Accept: "application/json", ...(row.idempotency_key ? { "Idempotency-Key": String(row.idempotency_key) } : {}) },
      body: JSON.stringify({ amount: cents }),
    });
  } catch (e: any) {
    return { kind: "verificar", error: `Falha de rede ao chamar o Pagar.me: ${e?.message}`, raw: { charge_id: pre.payment.chargeId, before_canceled_cents: before } };
  }
  const body = await r.json().catch(() => ({}));
  const meta = { charge_id: pre.payment.chargeId, before_canceled_cents: before, target_canceled_cents: before + cents };
  if (r.status >= 500 || r.status === 429) return { kind: "verificar", error: `Pagar.me instável (HTTP ${r.status}) — conferindo se o estorno foi feito.`, raw: { ...meta, response: body } };
  if (!r.ok) return { kind: "failed", error: pagarmeErrorMessage(r.status, body), raw: { ...meta, response: body } };
  const c = normalizeCharge(String(row.payment_id), body);
  const raw = { ...meta, response: c.raw };
  const refundId = (body?.last_transaction?.id && String(body.last_transaction.id)) || null;
  const apiStatus = c.lastTxStatus || c.status;
  if (["failed", "refund_failed", "with_error", "error"].includes(apiStatus)) return { kind: "failed", error: `Pagar.me não concluiu o estorno (status ${apiStatus}).`, raw };
  if (c.canceledCents >= before + cents || (cents >= pre.payment.paidCents - before && PAGARME_REFUNDED.includes(c.status) && !["pending_refund", "waiting_cancellation", "processing"].includes(c.lastTxStatus || ""))) {
    return { kind: "done", raw, refundId, apiStatus };
  }
  return { kind: "processing", raw, refundId, apiStatus };
}

/** Conferência (worker/webhook): estornado quando canceled_amount atingiu o alvo gravado. */
export async function pagarmeCheckRefund(row: { payment_id: string; amount: number; mp_response?: any }): Promise<"done" | "pending" | "failed" | "not_refunded" | "retry"> {
  const look = await pagarmeGetCharge(String(row.payment_id));
  if (look.kind === "retry") return "retry";
  if (look.kind !== "ok") return "pending";
  const c = look.charge;
  const target = Number(row.mp_response?.target_canceled_cents);
  const before = Number(row.mp_response?.before_canceled_cents);
  if (Number.isFinite(target) && target > 0 && c.canceledCents >= target) return "done";
  if (!Number.isFinite(target) && PAGARME_REFUNDED.includes(c.status) && c.canceledCents > 0) return "done";
  if (["refund_failed", "failed"].includes(c.lastTxStatus || "")) return "failed";
  if (Number.isFinite(before) && c.canceledCents === before && PAGARME_PAID.includes(c.status) && !["pending_refund", "waiting_cancellation", "processing"].includes(c.lastTxStatus || "")) return "not_refunded";
  return "pending";
}
