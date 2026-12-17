// Regra única de USO de cashback (decisão do dono, 17/12/2026): ganhar cashback em promoção pode;
// usar cashback para pagar item que já está em promoção não pode. Espelho das funções SQL
// cashback_item_promocional / cashback_base_elegivel / cashback_uso_permitido (migração 0453),
// que são quem garante o valor gravado no pedido. Testado em src/test/cashbackEligible.test.ts.

/** Chave geral em app_settings. Ausente ou false = desligada (valores idênticos aos de antes). */
export const CASHBACK_PROMO_KEY = "cashback_promo_block_enabled";

/** Texto para a cliente quando ela tem cashback e o carrinho só tem item em promoção. */
export const CASHBACK_PROMO_ONLY_MESSAGE = "Seu cashback não vale para produtos em promoção. Ele continua guardado para a próxima compra.";

export interface CashbackItem { price?: unknown; quantity?: unknown; promo?: unknown; promotion?: unknown; promotion_id?: unknown; discounted?: unknown; basePrice?: unknown; size_offer?: unknown }
export interface CashbackCoupon { id: string; cashback_amount: number; min_purchase: number; expires_at?: string }

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  return typeof v === "string" && /^-?[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : null;
};

export function cashbackPromoRuleOn(value: unknown): boolean {
  return value === true || (!!value && typeof value === "object" && String((value as any).enabled) === "true");
}

/** Item em promoção em qualquer fluxo: catálogo/vitrine (promo), promoção da live, oferta por tamanho ativa ou preço abaixo do cheio gravado. */
export function isPromoItem(item: CashbackItem | null | undefined): boolean {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const so = item.size_offer as any;
  return String(item.promo) === "true"
    || (item.promotion != null && String(item.promotion) !== "")
    || (item.promotion_id != null && String(item.promotion_id) !== "")
    || String(item.discounted) === "true"
    || (!!so && typeof so === "object" && !Array.isArray(so) && String(so.ativa) !== "false")
    || (num(item.basePrice) ?? 0) > (num(item.price) ?? 0) + 0.005;
}

/** Base elegível para uso de cashback: soma dos itens NÃO promocionais (frete nunca entra). */
export function cashbackEligibleBase(items: unknown): number {
  if (!Array.isArray(items)) return 0;
  return r2(items.filter((i) => i && typeof i === "object" && !Array.isArray(i) && !isPromoItem(i))
    .reduce((s, i: any) => s + (num(i.price) ?? 0) * Math.max(num(i.quantity) ?? 1, 0), 0));
}

/**
 * Cashback do carrinho do catálogo. `strict` = chave geral ligada: usa a marca única de promoção.
 * Com `strict` desligado vale a conta antiga do catálogo (só a marca `promo`), para o valor ficar idêntico.
 */
export function computeCatalogCashback(items: CashbackItem[], coupon: CashbackCoupon | null, strict = false) {
  const eligible = strict
    ? cashbackEligibleBase(items)
    : r2((items || []).filter((i) => !i.promo).reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 1), 0));
  if (!coupon || Number(coupon.cashback_amount) <= 0) return { cashback_id: null as string | null, amount: 0, eligible, min_purchase_hint: null as number | null };
  const min = Number(coupon.min_purchase || 0);
  if (eligible <= 0 || eligible < min) return { cashback_id: null, amount: 0, eligible, min_purchase_hint: min > 0 ? min : null };
  return { cashback_id: coupon.id, amount: r2(Math.min(Number(coupon.cashback_amount), eligible)), eligible, min_purchase_hint: null };
}
