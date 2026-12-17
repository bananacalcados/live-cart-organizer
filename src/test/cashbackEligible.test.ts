import { describe, expect, it } from "vitest";
import { CASHBACK_PROMO_KEY, cashbackEligibleBase, cashbackPromoRuleOn, computeCatalogCashback, isPromoItem } from "../../supabase/functions/_shared/cashback-eligible";

const normal = { price: 100, quantity: 1 };
const live = { price: 80, basePrice: 100, quantity: 1, promotion: "Oferta da apresentação" };
const catalog = { price: 80, quantity: 1, promo: true };
const sizeOffer = { price: 90, quantity: 1, promo: true, size_offer: { product_id: "p", preco_cheio: 100 } };
const coupon = { id: "c1", cashback_amount: 150, min_purchase: 0 };

describe("cashback não é usado em item em promoção", () => {
  it("reconhece item em promoção em qualquer fluxo e nunca confunde item normal", () => {
    expect([live, catalog, sizeOffer, { price: 90, basePrice: 100 }, { price: 50, discounted: true }, { price: 50, promotion_id: "x" }].every(isPromoItem)).toBe(true);
    expect([normal, { price: 100, basePrice: 100, promo: false }, { price: "abc", basePrice: "xyz" }, { price: 100, size_offer: { ativa: false } }, null].some(isPromoItem as any)).toBe(false);
  });

  it("base elegível = soma dos itens fora de promoção; frete não entra", () => {
    expect(cashbackEligibleBase([normal, live, catalog, { price: 19.99, quantity: 2 }])).toBe(139.98);
    expect(cashbackEligibleBase([live, catalog, sizeOffer])).toBe(0);
    expect(cashbackEligibleBase(null)).toBe(0);
  });

  it("chave ligada: carrinho só de promoção não usa cashback; misto usa só nos itens normais; mínimo vale sobre eles", () => {
    expect(computeCatalogCashback([live], coupon, true)).toMatchObject({ amount: 0, cashback_id: null, eligible: 0 });
    expect(computeCatalogCashback([normal, live, sizeOffer], coupon, true)).toMatchObject({ amount: 100, cashback_id: "c1" });
    expect(computeCatalogCashback([normal, live], { ...coupon, cashback_amount: 30, min_purchase: 150 }, true)).toMatchObject({ amount: 0, min_purchase_hint: 150 });
    expect(computeCatalogCashback([normal], { ...coupon, cashback_amount: 30 }, true).amount).toBe(30);
  });

  it("chave desligada: conta antiga do catálogo, igual a antes (só a marca promo)", () => {
    expect(computeCatalogCashback([live], { ...coupon, cashback_amount: 30 }).amount).toBe(30);
    expect(computeCatalogCashback([catalog], coupon).amount).toBe(0);
    expect(computeCatalogCashback([normal, catalog], coupon).amount).toBe(100);
  });

  it("chave nasce desligada e só liga com valor explícito", () => {
    expect(CASHBACK_PROMO_KEY).toBe("cashback_promo_block_enabled");
    expect([undefined, null, false, "true", 1, {}, { enabled: false }].some(cashbackPromoRuleOn)).toBe(false);
    expect([true, { enabled: true }, { enabled: "true" }].every(cashbackPromoRuleOn)).toBe(true);
  });
});
