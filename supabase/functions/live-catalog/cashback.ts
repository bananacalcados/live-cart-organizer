// Regra de cashback do catálogo cross-sell (pura, testada em src/test/liveCatalogCashback.test.ts). A conta fica em _shared/cashback-eligible.ts.
// Itens promocionais nunca contam; o cupom só vale se o elegível atingir a compra mínima,
// e o abatimento nunca passa do valor elegível.
import { computeCatalogCashback, type CashbackCoupon } from "../_shared/cashback-eligible.ts";
export { computeCatalogCashback };
export type Coupon = CashbackCoupon;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Preço exibido no catálogo: o cashback ainda não usado no carrinho abate do preço normal. */
export function yourPrice(price: number, promo: boolean, coupon: Coupon | null, appliedInCart: number) {
  if (promo || !coupon) return { your_price: r2(price), cashback_discount: 0 };
  const remaining = Math.max(0, Number(coupon.cashback_amount) - appliedInCart);
  const disc = r2(Math.min(remaining, price));
  return { your_price: r2(Math.max(0, price - disc)), cashback_discount: disc };
}
