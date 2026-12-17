import { describe, expect, it, vi } from "vitest";
import {
  classifyPixForCancel, hasSizeOfferItem, loadOfferPixRule, offerChargeCheck, offerHoldActive, offerPixTotals, offerWithinPixLimit,
  pixCancelRetryDelayMs, processPixCancel,
} from "../../supabase/functions/_shared/size-offer-pix";

const P1 = "0b1e7a52-3c5d-4f6a-8b9c-0d1e2f3a4b5c";
const P2 = "1c2f8b63-4d6e-4a7b-9c0d-1e2f3a4b5c6d";
const normal = (price: number, quantity = 1) => ({ title: "Normal", price, quantity });
const offer = (pid: string, price: number, full: number, extra: Record<string, unknown> = {}) => ({
  title: "Oferta", price, basePrice: full, quantity: 1, promo: true,
  size_offer: { product_id: pid, preco_oferta: price, preco_cheio: full, ativa: true, ...extra },
});
const rule = (costs: Record<string, number> = { [P1]: 40, [P2]: 40 }) => ({ costs });
/** Conta de hoje na criação do Pix (mercadopago-create-pix). */
const legacyPix = (total: number, pct: number) => Math.round((total - Math.round(total * (pct / 100) * 100) / 100) * 100) / 100;

describe("Pix por item nas ofertas por tamanho", () => {
  it("pedido sem item de oferta não consulta nada e fica na conta antiga", async () => {
    const rpc = vi.fn();
    expect(hasSizeOfferItem([normal(100)])).toBe(false);
    expect(await loadOfferPixRule({ rpc }, { event_id: "ev", products: [normal(100)] })).toBeNull();
    expect(await offerChargeCheck({ rpc }, "o1", [normal(100)])).toEqual({ ok: true });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("chave do evento desligada: mesmo com item de oferta vale a conta antiga", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { enabled: false }, error: null });
    expect(await loadOfferPixRule({ rpc }, { event_id: "ev", products: [offer(P1, 80, 100)] })).toBeNull();
  });

  it("falha ao ler a regra é erro (quem cobra recusa), nunca desconto no escuro", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "fora do ar" } });
    await expect(loadOfferPixRule({ rpc }, { event_id: "ev", products: [offer(P1, 80, 100)] })).rejects.toThrow();
  });

  it("limite exato: 10% entra, 10,01% fica fora", () => {
    expect(offerWithinPixLimit(90, 100)).toBe(true);
    expect(offerWithinPixLimit(89.99, 100)).toBe(false);
    expect(offerWithinPixLimit(413.99, 459.99)).toBe(true); // 10% de R$ 459,99 arredondado no centavo
    expect(offerWithinPixLimit(413.98, 459.99)).toBe(false);
  });

  it("oferta até 10% soma com o Pix e bate com a conta de hoje", () => {
    const r = offerPixTotals({ products: [offer(P1, 90, 100)], shipping: 15, pixPct: 5, rule: rule() });
    expect(r.total).toBe(105);
    expect(r.pixTotal).toBe(legacyPix(105, 5));
    expect(r.items[0]).toEqual({ offer: true, pix: true, reason: "ate_10" });
  });

  it("oferta acima de 10% leva só a oferta, sem Pix (nem no frete)", () => {
    const r = offerPixTotals({ products: [offer(P1, 80, 100)], shipping: 15, pixPct: 5, rule: rule() });
    expect(r.total).toBe(95);
    expect(r.pixTotal).toBe(95);
    expect(r.pixDiscount).toBe(0);
    expect(r.items[0].reason).toBe("acima_10");
  });

  it("pedido misto: Pix só nos itens com direito", () => {
    const r = offerPixTotals({ products: [normal(100), offer(P1, 80, 100), offer(P2, 90, 100)], shipping: 10, pixPct: 5, rule: rule() });
    expect(r.total).toBe(280);
    // normal 100 + oferta de 10% 90 + frete 10 = 200 com Pix; a oferta de 20% (80) fica de fora
    expect(r.pixDiscount).toBe(10);
    expect(r.pixTotal).toBe(270);
    expect(r.items.map((x) => x.pix)).toEqual([true, false, true]);
    expect(r.effectivePct).toBeCloseTo((10 / 280) * 100, 6);
  });

  it("oferta + Pix nunca fica abaixo do custo: nesse item o Pix não entra", () => {
    const below = offerPixTotals({ products: [offer(P1, 90, 100)], pixPct: 5, rule: rule({ [P1]: 88 }) });
    expect(below.pixTotal).toBe(90);
    expect(below.items[0].reason).toBe("custo");
    const exact = offerPixTotals({ products: [offer(P1, 90, 100)], pixPct: 5, rule: rule({ [P1]: 85.5 }) });
    expect(exact.pixTotal).toBe(85.5);
    const unknown = offerPixTotals({ products: [offer(P1, 90, 100)], pixPct: 5, rule: rule({}) });
    expect(unknown.pixTotal).toBe(90);
    expect(unknown.items[0].reason).toBe("sem_custo");
  });

  it("cashback ou voucher continua anulando o Pix do pedido inteiro", () => {
    const r = offerPixTotals({ products: [normal(100), offer(P1, 90, 100)], pixPct: 5, noPix: true, rule: rule() });
    expect(r.pixTotal).toBe(190);
  });

  it("desconto do pedido é rateado antes do Pix e item que voltou ao preço cheio conta como normal", () => {
    const r = offerPixTotals({ products: [normal(100), offer(P1, 80, 100)], discountType: "fixed", discountValue: 18, pixPct: 5, rule: rule() });
    expect(r.total).toBe(162);
    expect(r.pixDiscount).toBe(4.5); // só os 90 que sobraram do item normal
    const back = offerPixTotals({ products: [offer(P1, 100, 100, { ativa: false })], pixPct: 5, rule: rule() });
    expect(back.items[0]).toEqual({ offer: false, pix: true, reason: "normal" });
    expect(back.pixTotal).toBe(95);
  });
});

describe("conferência antes da cobrança", () => {
  const items = [offer(P1, 80, 100)];
  it("lote disponível ou chave desligada: segue", async () => {
    expect(await offerChargeCheck({ rpc: vi.fn().mockResolvedValue({ data: { ok: true, checked: false }, error: null }) }, "o", items)).toEqual({ ok: true });
  });
  it("lote esgotado, oferta alterada e conferência fora do ar recusam com mensagem clara", async () => {
    const ended = await offerChargeCheck({ rpc: vi.fn().mockResolvedValue({ data: { ok: false, reason: "offer_ended" }, error: null }) }, "o", items);
    expect(ended).toMatchObject({ ok: false, reason: "offer_ended" });
    const changed = await offerChargeCheck({ rpc: vi.fn().mockResolvedValue({ data: { ok: false, reason: "offer_changed" }, error: null }) }, "o", items);
    expect(changed).toMatchObject({ ok: false, reason: "offer_changed" });
    const down = await offerChargeCheck({ rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "x" } }) }, "o", items);
    expect(down).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("cancelar o Pix quando o lote acaba (provedor simulado)", () => {
  const base = { orderId: "pedido-1", orderPaid: false };
  it("Pix pendente: cancela e só diz cancelado com a confirmação do provedor", async () => {
    const cancelPayment = vi.fn().mockResolvedValue({ ok: true, status: "cancelled" });
    const out = await processPixCancel({ ...base, getPayment: async () => ({ ok: true, status: "pending", externalReference: "pedido-1" }), cancelPayment });
    expect(out).toMatchObject({ status: "cancelado", alert: false });
    expect(cancelPayment).toHaveBeenCalledTimes(1);
  });
  it("cancelamento falho: não finge, registra e avisa a equipe", async () => {
    const out = await processPixCancel({ ...base, getPayment: async () => ({ ok: true, status: "pending" }), cancelPayment: async () => ({ ok: false, error: "cancelamento HTTP 500" }) });
    expect(out).toMatchObject({ status: "falhou", alert: true, error: "cancelamento HTTP 500" });
  });
  it("pagamento em corrida (entrou enquanto cancelava): vira pago com aviso, sem estorno", async () => {
    const getPayment = vi.fn().mockResolvedValueOnce({ ok: true, status: "pending" }).mockResolvedValueOnce({ ok: true, status: "approved" });
    const out = await processPixCancel({ ...base, getPayment, cancelPayment: async () => ({ ok: false, status: "approved" }) });
    expect(out).toMatchObject({ status: "pago", providerStatus: "approved", alert: true });
  });
  it("já pago no provedor ou pedido já pago: não tenta cancelar", async () => {
    const cancelPayment = vi.fn();
    expect(await processPixCancel({ ...base, getPayment: async () => ({ ok: true, status: "approved" }), cancelPayment })).toMatchObject({ status: "pago", alert: true });
    const getPayment = vi.fn();
    expect(await processPixCancel({ ...base, orderPaid: true, getPayment, cancelPayment })).toMatchObject({ status: "pago", alert: false });
    expect(cancelPayment).not.toHaveBeenCalled();
    expect(getPayment).not.toHaveBeenCalled();
  });
  it("cobrança de outro pedido, situação desconhecida ou consulta fora do ar nunca são canceladas", async () => {
    const cancelPayment = vi.fn();
    expect(await processPixCancel({ ...base, getPayment: async () => ({ ok: true, status: "pending", externalReference: "outro" }), cancelPayment })).toMatchObject({ status: "nao_cancelavel", alert: true });
    expect(await processPixCancel({ ...base, getPayment: async () => ({ ok: true, status: "in_mediation" }), cancelPayment })).toMatchObject({ status: "nao_cancelavel", alert: true });
    expect(await processPixCancel({ ...base, getPayment: async () => ({ ok: false, error: "consulta HTTP 500" }), cancelPayment })).toMatchObject({ status: "falhou", alert: true });
    expect(cancelPayment).not.toHaveBeenCalled();
    expect(classifyPixForCancel("cancelled")).toBe("closed");
  });
  it("parte de pagamento dividido: só cancela a cobrança com a referência da própria parte", async () => {
    const cancelPayment = vi.fn().mockResolvedValue({ ok: true, status: "cancelled" });
    const part = { ...base, expectedReference: "split:parte-1" };
    expect(await processPixCancel({ ...part, getPayment: async () => ({ ok: true, status: "pending", externalReference: "split:parte-1" }), cancelPayment })).toMatchObject({ status: "cancelado", alert: false });
    expect(await processPixCancel({ ...part, getPayment: async () => ({ ok: true, status: "pending", externalReference: "pedido-1" }), cancelPayment })).toMatchObject({ status: "nao_cancelavel", alert: true });
    expect(await processPixCancel({ ...part, getPayment: async () => ({ ok: true, status: "approved", externalReference: "split:parte-1" }), cancelPayment })).toMatchObject({ status: "pago", alert: true });
    expect(cancelPayment).toHaveBeenCalledTimes(1);
  });
  it("nova tentativa: espera 45 s, depois 90 s, e na terceira falha para de tentar", () => {
    expect(pixCancelRetryDelayMs(1)).toBe(45_000);
    expect(pixCancelRetryDelayMs(2)).toBe(90_000);
    expect(pixCancelRetryDelayMs(3)).toBeNull();
    expect(pixCancelRetryDelayMs(7)).toBeNull();
  });
});

describe("pedido pago após lote esgotado", () => {
  it("marca ativa segura confirmação e cashback; sem marca ou já liberado segue normal", () => {
    expect(offerHoldActive(null)).toBe(false);
    expect(offerHoldActive(undefined)).toBe(false);
    expect(offerHoldActive({ motivo: "pago_apos_lote_esgotado" })).toBe(true);
    expect(offerHoldActive({ motivo: "pago_apos_lote_esgotado", liberado_em: "2026-12-17T00:00:00Z" })).toBe(false);
  });
  it("cashback: pedido marcado não consulta provedor nem grava crédito; pedido normal segue para a conta de sempre", async () => {
    // Caminho em variável: o módulo usa APIs do servidor e não deve entrar na checagem de tipos do app.
    const modulePath = "../../supabase/functions/_shared/selfservice-cashback";
    const { grantSelfserviceCashback } = await import(/* @vite-ignore */ modulePath);
    const order = (hold: unknown) => ({
      id: "o1", is_paid: true, stage: "paid", size_offer_hold: hold, events: { operation_mode: "whatsapp_autoatendimento" },
    });
    const tables: string[] = [];
    const sb = (hold: unknown) => ({
      from: (t: string) => {
        tables.push(t);
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => (t === "orders" ? { data: order(hold), error: null } : { data: { coupon_code: "CB1" }, error: null }) };
        return q;
      },
    });
    expect(await grantSelfserviceCashback(sb({ motivo: "pago_apos_lote_esgotado" }), "o1")).toEqual({ applicable: true, pending: true, held: true });
    expect(tables).toEqual(["orders"]);
    tables.length = 0;
    expect(await grantSelfserviceCashback(sb(null), "o1")).toMatchObject({ applicable: true, coupon_code: "CB1" });
    expect(tables).toEqual(["orders", "internal_cashback"]);
  });
});
