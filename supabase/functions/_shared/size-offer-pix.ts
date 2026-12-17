// Ofertas por tamanho — ÚNICA conta do valor no Pix para pedido que tem item de oferta.
// Regra do dono (16/12/2026): item com oferta de até 10% (inclusive) também ganha o desconto do Pix;
// item com oferta acima de 10% leva só a oferta. Item normal continua com o Pix de sempre.
// Só é usada quando o pedido tem item de oferta E a chave do evento está ligada; fora disso,
// cada tela/cobrança segue com a conta antiga, intocada.

export const OFFER_PIX_MAX_DISCOUNT_PCT = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round(n * 100) / 100;
const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);

export interface OfferPixRule { costs: Record<string, number> }

/** Item de oferta ainda valendo (item que voltou ao preço cheio conta como normal). */
export function activeOfferProductId(p: any): string | null {
  const so = p?.size_offer;
  if (!so || typeof so !== "object" || so.ativa === false) return null;
  const id = String(so.product_id || "");
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}

export const hasSizeOfferItem = (products: unknown): boolean =>
  Array.isArray(products) && products.some((p) => !!activeOfferProductId(p));

/**
 * Desconto da oferta de até 10%? Conta em centavos: vale o preço de 10% arredondado para o centavo de baixo
 * (R$ 459,99 com 10% = R$ 413,99), então um centavo a menos que isso já fica fora (10,01% de R$ 100 = fora).
 */
export function offerWithinPixLimit(price: unknown, full: unknown): boolean {
  const p = cents(price), f = cents(full);
  if (f <= 0 || p >= f) return true;
  return p >= Math.floor((f * (100 - OFFER_PIX_MAX_DISCOUNT_PCT)) / 100);
}

export interface OfferPixInput {
  products: any[];
  discountType?: string | null;
  discountValue?: number | string | null;
  /** Abatimento extra em reais já decidido no servidor (prêmio da roleta). */
  extraDiscount?: number;
  shipping?: number;
  pixPct: number;
  /** Pedido com cashback ou voucher: sem desconto de Pix, como sempre. */
  noPix?: boolean;
  rule: OfferPixRule;
}

export interface OfferPixResult {
  total: number;
  pixTotal: number;
  pixDiscount: number;
  /** Percentual efetivo sobre o total (para pagamento dividido e rótulos). */
  effectivePct: number;
  items: Array<{ offer: boolean; pix: boolean; reason: "normal" | "ate_10" | "acima_10" | "custo" | "sem_custo" }>;
}

export function offerPixTotals(i: OfferPixInput): OfferPixResult {
  const products = Array.isArray(i.products) ? i.products : [];
  const sub = products.reduce((s, p) => s + (Number(p?.price) || 0) * (Number(p?.quantity) || 1), 0);
  const dv = Number(i.discountValue || 0);
  const disc = (i.discountType && dv ? (i.discountType === "percentage" ? sub * (dv / 100) : dv) : 0) + Math.max(0, Number(i.extraDiscount || 0));
  const goods = Math.max(0, sub - disc);
  const factor = sub > 0 ? goods / sub : 1;
  const shipping = Math.max(0, Number(i.shipping || 0));
  const total = r2(goods + shipping);
  const pct = i.noPix ? 0 : Math.max(0, Number(i.pixPct) || 0);

  let eligible = 0, any = false, all = true;
  const items = products.map((p) => {
    const price = Number(p?.price) || 0;
    const line = price * (Number(p?.quantity) || 1) * factor;
    const pid = activeOfferProductId(p);
    let pix = true;
    let reason: OfferPixResult["items"][number]["reason"] = "normal";
    if (pid) {
      const full = Number(p.size_offer.preco_cheio) || Number(p.basePrice) || price;
      const cost = Number(i.rule.costs?.[pid]);
      if (!offerWithinPixLimit(price, full)) { pix = false; reason = "acima_10"; }
      else if (!(cost > 0)) { pix = false; reason = "sem_custo"; }
      // Oferta + Pix nunca deixa o item abaixo do custo: nesse caso o item fica sem o Pix.
      else if (cents(price * factor * (1 - pct / 100)) < cents(cost)) { pix = false; reason = "custo"; }
      else reason = "ate_10";
    }
    if (pix) { eligible += line; any = true; } else all = false;
    return { offer: !!pid, pix, reason };
  });

  // Frete acompanha a regra de hoje (entra no desconto do Pix) enquanto houver algum item com direito.
  const base = !pct || !any ? 0 : all ? total : eligible + shipping;
  const pixDiscount = r2(Math.min(total, base * (pct / 100)));
  const pixTotal = r2(total - pixDiscount);
  return { total, pixTotal, pixDiscount, effectivePct: total > 0 ? (pixDiscount / total) * 100 : 0, items };
}

/**
 * Carrega a regra para um pedido. Devolve null (= use a conta antiga) quando o pedido não tem item de oferta
 * — sem nenhuma consulta — ou quando a chave do evento está desligada. Erro de leitura é lançado: quem cobra recusa.
 */
export async function loadOfferPixRule(sb: any, order: { event_id?: string | null; products?: unknown } | null | undefined): Promise<OfferPixRule | null> {
  if (!order?.event_id || !hasSizeOfferItem(order.products)) return null;
  const ids = [...new Set((order.products as any[]).map(activeOfferProductId).filter(Boolean))] as string[];
  const { data, error } = await sb.rpc("campanha_oferta_pix_contexto", { p_event_id: order.event_id, p_product_ids: ids });
  if (error) throw new Error(`regra do Pix da oferta indisponível: ${error.message}`);
  if (!data || (data as any).enabled !== true) return null;
  const costs: Record<string, number> = {};
  for (const [k, v] of Object.entries(((data as any).costs || {}) as Record<string, unknown>)) costs[k.toLowerCase()] = Number(v) || 0;
  return { costs };
}

/**
 * Conferência do lote na hora de cobrar (Pix ou cartão). Pedido sem item de oferta: nenhuma consulta, segue.
 * Com a chave do evento ligada e o lote esgotado/alterado, devolve o motivo para a cobrança ser recusada.
 */
export async function offerChargeCheck(sb: any, orderId: string, products: unknown): Promise<{ ok: true } | { ok: false; reason: "offer_ended" | "offer_changed" | "offer_reserved" | "offer_discount" | "unavailable"; message: string }> {
  if (!hasSizeOfferItem(products)) return { ok: true };
  const { data, error } = await sb.rpc("campanha_oferta_cobranca_check", { p_order_id: orderId });
  if (error) return { ok: false, reason: "unavailable", message: "Não foi possível conferir a oferta agora. Tente de novo em instantes." };
  if (!data || (data as any).ok !== false) return { ok: true };
  return offerCheckRefusal((data as any).reason);
}

/** Motivo da recusa devolvido pelo banco → texto para a cliente. Motivo desconhecido cai em "a oferta mudou". */
export function offerCheckRefusal(reason: unknown): { ok: false; reason: "offer_ended" | "offer_changed" | "offer_reserved" | "offer_discount"; message: string } {
  if (reason === "offer_ended") return { ok: false, reason, message: "O lote promocional deste produto acabou. Atualize o carrinho para ver o que continua disponível." };
  // Reserva de par: outra cliente já está com a cobrança deste último par aberta; a reserva dela vence sozinha.
  if (reason === "offer_reserved") return { ok: false, reason, message: "Outra cliente está pagando este último par agora. Se o pagamento dela não entrar, o par volta em alguns minutos: tente de novo." };
  if (reason === "offer_discount") return { ok: false, reason, message: "Um desconto deste pedido não vale para produto em oferta. Já acertamos o valor: atualize o carrinho e confira antes de pagar." };
  return { ok: false, reason: "offer_changed", message: "A oferta mudou. Confira seu carrinho antes de pagar." };
}

/**
 * Quanto de prêmio/cupom o pedido com item de oferta ainda aceita (regra "só até 10%" e nunca abaixo do custo).
 * Pedido sem item de oferta: null, sem nenhuma consulta — quem chama segue a conta de sempre.
 * Erro de leitura fecha a favor da loja: nenhum abatimento extra.
 */
export async function offerDiscountRoom(sb: any, orderId: string, products: unknown): Promise<{ eligibleBase: number; maxDiscount: number } | null> {
  if (!hasSizeOfferItem(products)) return null;
  const { data, error } = await sb.rpc("campanha_oferta_desconto_base", { p_order_id: orderId });
  if (error) return { eligibleBase: 0, maxDiscount: 0 };
  if (!data || (data as any).enabled !== true) return null;
  return offerDiscountRoomFrom(data);
}

export function offerDiscountRoomFrom(d: any): { eligibleBase: number; maxDiscount: number } {
  const used = Math.max(0, Number(d?.permitido) || 0);
  return {
    eligibleBase: r2(Math.max(0, (Number(d?.base) || 0) - used)),
    maxDiscount: r2(Math.max(0, (Number(d?.teto) || 0) - used)),
  };
}

/** O que fazer com um Pix do Mercado Pago de um carrinho que perdeu o lote. */
export function classifyPixForCancel(status: unknown): "cancel" | "paid" | "closed" | "unknown" {
  const s = String(status || "").toLowerCase();
  if (s === "pending" || s === "in_process") return "cancel";
  if (s === "approved" || s === "authorized") return "paid";
  if (s === "cancelled" || s === "rejected" || s === "refunded" || s === "charged_back") return "closed";
  return "unknown";
}

/** Pedido "pago após lote esgotado" ainda sem decisão da equipe: nada de confirmação automática nem cashback. */
export const offerHoldActive = (hold: unknown): boolean =>
  !!hold && typeof hold === "object" && !(hold as Record<string, unknown>).liberado_em;

/** Espera antes de tentar de novo um cancelamento que falhou: 45 s, depois 90 s; na 3ª falha vira aviso. */
export const PIX_CANCEL_MAX_ATTEMPTS = 3;
export const pixCancelRetryDelayMs = (attempts: number): number | null =>
  attempts >= PIX_CANCEL_MAX_ATTEMPTS ? null : Math.max(1, attempts) * 45_000;

export interface PixCancelDeps {
  orderId: string;
  /** Referência que a cobrança precisa ter no provedor (parte de pagamento dividido usa a da parte). Padrão: o pedido. */
  expectedReference?: string | null;
  orderPaid: boolean;
  getPayment: () => Promise<{ ok: boolean; status?: string | null; externalReference?: string | null; error?: string }>;
  cancelPayment: () => Promise<{ ok: boolean; status?: string | null; error?: string }>;
}
export interface PixCancelOutcome {
  status: "cancelado" | "pago" | "nao_cancelavel" | "falhou";
  providerStatus: string | null;
  error: string | null;
  /** Precisa aparecer para a equipe em "Pagamentos para conferir". */
  alert: boolean;
}

/**
 * Cancela no provedor o Pix pendente de um carrinho que perdeu o lote. Nunca estorna e nunca finge:
 * só responde "cancelado" quando o provedor confirma; pago, incerto ou erro vira aviso para a equipe.
 */
export async function processPixCancel(d: PixCancelDeps): Promise<PixCancelOutcome> {
  if (d.orderPaid) return { status: "pago", providerStatus: null, error: null, alert: false }; // a marca "pago após lote esgotado" já cuida
  const cur = await d.getPayment().catch((e) => ({ ok: false, error: String(e?.message || e) } as const));
  if (!cur.ok) return { status: "falhou", providerStatus: null, error: cur.error || "consulta falhou", alert: true };
  const st = String((cur as any).status || "");
  const ref = (cur as any).externalReference;
  if (ref && String(ref) !== String(d.expectedReference || d.orderId)) return { status: "nao_cancelavel", providerStatus: st, error: "cobrança não pertence a este pedido", alert: true };
  const kind = classifyPixForCancel(st);
  if (kind === "closed") return { status: "cancelado", providerStatus: st, error: null, alert: false };
  if (kind === "paid") return { status: "pago", providerStatus: st, error: null, alert: true };
  if (kind === "unknown") return { status: "nao_cancelavel", providerStatus: st, error: "situação desconhecida no provedor", alert: true };
  const res = await d.cancelPayment().catch((e) => ({ ok: false, error: String(e?.message || e) } as const));
  if (res.ok && String((res as any).status || "").toLowerCase() === "cancelled") return { status: "cancelado", providerStatus: "cancelled", error: null, alert: false };
  // Não confirmou: confere de novo, porque o pagamento pode ter entrado no meio (corrida).
  const again = await d.getPayment().catch(() => ({ ok: false } as const));
  const st2 = String((again as any).status || "");
  if (again.ok && classifyPixForCancel(st2) === "paid") return { status: "pago", providerStatus: st2, error: null, alert: true };
  if (again.ok && classifyPixForCancel(st2) === "closed") return { status: "cancelado", providerStatus: st2, error: null, alert: false };
  return { status: "falhou", providerStatus: st2 || st, error: res.error || `provedor respondeu ${(res as any).status || "sem confirmação"}`, alert: true };
}
