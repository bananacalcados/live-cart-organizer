// Regras puras da auditoria de gateways (sem Deno): normalização do que cada
// gateway devolve e o resumo por pedido/venda. Só leitura; nunca guarda dado
// de cartão além do final.

export interface AuditRefund { id: string | null; valor: number | null; data: string | null; status: string | null }

export interface AuditPayment {
  gateway: "mercadopago" | "appmax" | "pagarme" | "austpay";
  id: string;
  conta?: string | null;
  achado_por: string;
  status: string | null;
  status_detail?: string | null;
  metodo: string | null;
  valor: number | null;
  parcelas: number | null;
  cartao_final: string | null;
  data_aprovacao: string | null;
  data_criacao?: string | null;
  referencia?: string | null;
  /** Dinheiro que chegou a ser capturado neste pagamento (mesmo que depois devolvido). */
  valor_aprovado: number;
  /** Quanto já voltou para a cliente segundo o gateway. null = gateway não informa o valor. */
  valor_estornado: number | null;
  estornos: AuditRefund[];
  extra?: Record<string, unknown>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => { const n = Number(v); return v == null || !Number.isFinite(n) ? null : n; };
const last4 = (v: unknown): string | null => { const d = String(v ?? "").replace(/\D/g, ""); return d.length >= 4 ? d.slice(-4) : null; };

const MP_CAPTURED = ["approved", "refunded", "charged_back", "in_mediation"];

export function normalizeMpPayment(p: any, conta: string, achado_por: string): AuditPayment {
  const status = String(p?.status || "").toLowerCase();
  const amount = num(p?.transaction_amount) ?? 0;
  const refunded = num(p?.transaction_amount_refunded) ?? 0;
  return {
    gateway: "mercadopago", id: String(p?.id), conta, achado_por, status,
    status_detail: p?.status_detail ?? null,
    metodo: [p?.payment_type_id, p?.payment_method_id].filter(Boolean).join("/") || null,
    valor: amount, parcelas: num(p?.installments), cartao_final: last4(p?.card?.last_four_digits),
    data_aprovacao: p?.date_approved ?? null, data_criacao: p?.date_created ?? null,
    referencia: p?.external_reference ?? null,
    valor_aprovado: p?.live_mode !== false && MP_CAPTURED.includes(status) ? r2(amount) : 0,
    valor_estornado: r2(refunded),
    estornos: (Array.isArray(p?.refunds) ? p.refunds : []).map((r: any) => ({ id: r?.id != null ? String(r.id) : null, valor: num(r?.amount), data: r?.date_created ?? null, status: r?.status ?? null })),
    extra: { producao: p?.live_mode !== false, total_pago: num(p?.transaction_details?.total_paid_amount) },
  };
}

export const APPMAX_PAID = ["aprovado", "approved", "paid", "pago", "integrado"];
export const APPMAX_REFUNDED = ["estornado", "refunded", "reembolsado"];
export const APPMAX_PARTIAL = ["estornado_parcialmente", "partially_refunded", "estorno_parcial", "parcialmente_estornado"];
export const APPMAX_CHARGEBACK = ["chargeback", "chargeback_em_disputa", "chargeback_em_tratativa", "chargeback_perdido", "chargeback_ganho", "chargeback_vencido"];

/** Campos soltos do pedido Appmax que falam de estorno/chargeback/cancelamento (só valores simples). */
export function appmaxRefundFields(o: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o || {})) {
    if (!/refund|estorn|chargeback|cancel|reembols/i.test(k)) continue;
    if (v == null || typeof v === "object") continue;
    out[k] = v;
  }
  return out;
}

export function normalizeAppmaxOrder(orderId: string, payload: any, achado_por: string, conta: string): AuditPayment | null {
  const o = payload?.data?.order || payload?.data || payload?.order || payload;
  if (!o || String(o.id ?? "") !== String(orderId)) return null;
  const pay = o.payment || o.payments?.[0] || {};
  const card = pay.card || o.card || {};
  const status = String(o.status || "").toLowerCase();
  const typeRaw = String(o.payment_type || o.payment_method || pay.type || pay.method || "").toLowerCase();
  // API nova: total_paid em centavos. Conta antiga (v3): total em reais.
  const paidCents = num(o.total_paid);
  const valor = conta === "nova" && paidCents != null && paidCents > 0 ? r2(paidCents / 100) : num(o.total ?? o.total_amount ?? o.amount ?? pay.amount);
  const captured = [...APPMAX_PAID, ...APPMAX_REFUNDED, ...APPMAX_PARTIAL, ...APPMAX_CHARGEBACK].includes(status);
  const fields = appmaxRefundFields(o);
  const refundedField = num((o as any).refunded_amount ?? (o as any).total_refunded ?? (o as any).refund_amount);
  const valor_estornado = APPMAX_REFUNDED.includes(status) ? (valor ?? null)
    : APPMAX_PARTIAL.includes(status) ? (refundedField != null ? (conta === "nova" ? r2(refundedField / 100) : refundedField) : null)
    : 0;
  return {
    gateway: "appmax", id: String(o.id), conta, achado_por, status,
    metodo: typeRaw || null, valor, parcelas: num(o.installments ?? pay.installments),
    cartao_final: last4(card.last_four_digits ?? card.last4 ?? pay.last4 ?? o.card_last_digits),
    data_aprovacao: o.paid_at || o.approved_at || pay.paid_at || null, data_criacao: o.created_at ?? null,
    valor_aprovado: captured && valor != null ? valor : 0,
    valor_estornado,
    estornos: [],
    extra: { campos_estorno: fields, chargeback: APPMAX_CHARGEBACK.includes(status), valor_em_centavos_incerto: conta !== "nova" },
  };
}

export function normalizePagarmeCharge(c: any, achado_por: string): AuditPayment {
  const tx = c?.last_transaction || {};
  const status = String(c?.status || "").toLowerCase();
  const paid = num(c?.paid_amount) ?? (["paid", "overpaid"].includes(status) ? num(c?.amount) ?? 0 : 0);
  const canceled = num(c?.canceled_amount) ?? 0;
  return {
    gateway: "pagarme", id: String(c?.id), achado_por, status,
    status_detail: tx.status ? `${tx.transaction_type || "tx"}:${tx.status}` : null,
    metodo: c?.payment_method ?? null, valor: r2((num(c?.amount) ?? 0) / 100),
    parcelas: num(tx.installments), cartao_final: last4(tx.card?.last_four_digits),
    data_aprovacao: c?.paid_at ?? null, data_criacao: c?.created_at ?? null,
    referencia: c?.order?.id ?? c?.order_id ?? null,
    valor_aprovado: r2(paid / 100), valor_estornado: r2(canceled / 100),
    estornos: canceled > 0 ? [{ id: null, valor: r2(canceled / 100), data: c?.canceled_at ?? c?.updated_at ?? null, status: status }] : [],
    extra: { chargeback: status === "chargedback" },
  };
}

export function normalizeAustpayTx(raw: any, achado_por: string): AuditPayment | null {
  const tx = raw?.id ? raw : raw?.data;
  if (!tx?.id) return null;
  const status = String(tx.status || "").toUpperCase();
  const approved = num(tx.approved_amount) ?? 0;
  const refunded = num(tx.refunded_amount);
  return {
    gateway: "austpay", id: String(tx.id), achado_por, status,
    metodo: tx.payment_method ?? null, valor: r2((num(tx.amount) ?? approved) / 100),
    parcelas: num(tx.installments), cartao_final: last4(tx.card?.last_four_digits ?? tx.card?.last4 ?? tx.card_last4),
    data_aprovacao: tx.approved_at ?? null, data_criacao: tx.created_at ?? null,
    referencia: tx.external_reference ?? tx.metadata?.order_id ?? tx.metadata?.sale_id ?? null,
    valor_aprovado: ["APPROVED", "REFUNDED", "PARTIALLY_REFUNDED", "CHARGEBACK"].includes(status) ? r2(approved / 100) : 0,
    valor_estornado: status === "REFUNDED" && !refunded ? r2(approved / 100) : refunded != null ? r2(refunded / 100) : null,
    estornos: (Array.isArray(tx.refunds) ? tx.refunds : []).map((r: any) => ({ id: r?.id != null ? String(r.id) : null, valor: num(r?.amount) != null ? r2(Number(r.amount) / 100) : null, data: r?.created_at ?? r?.completed_at ?? null, status: r?.status ?? null })),
  };
}

export function dedupePayments(list: AuditPayment[]): AuditPayment[] {
  const seen = new Map<string, AuditPayment>();
  for (const p of list) { const k = `${p.gateway}:${p.id}`; if (!seen.has(k)) seen.set(k, p); }
  return [...seen.values()];
}

export interface AuditSummary {
  aprovados_total: number;
  estornado_total: number;
  liquido_recebido: number;
  pagamentos_aprovados: number;
  pagamentos_ainda_com_dinheiro: number;
  estorno_com_valor_desconhecido: boolean;
  possivel_duplicidade: boolean;
}

/**
 * Duplicidade = dois ou mais pagamentos distintos que ainda seguram dinheiro e
 * o líquido passa de 1,3x o valor esperado (juros de cartão e pagamento
 * dividido ficam abaixo disso). Sem valor esperado, dois já acusam.
 */
export function summarize(payments: AuditPayment[], esperado: number | null): AuditSummary {
  const list = dedupePayments(payments).filter(p => p.valor_aprovado > 0);
  const aprovados = r2(list.reduce((s, p) => s + p.valor_aprovado, 0));
  const estornado = r2(list.reduce((s, p) => s + (p.valor_estornado ?? 0), 0));
  const unknown = list.some(p => p.valor_estornado == null);
  const holding = list.filter(p => p.valor_estornado == null || p.valor_aprovado - p.valor_estornado > 0.009);
  const liquido = r2(aprovados - estornado);
  return {
    aprovados_total: aprovados, estornado_total: estornado, liquido_recebido: liquido,
    pagamentos_aprovados: list.length, pagamentos_ainda_com_dinheiro: holding.length,
    estorno_com_valor_desconhecido: unknown,
    possivel_duplicidade: holding.length >= 2 && (esperado == null || esperado <= 0 || liquido > esperado * 1.3),
  };
}
