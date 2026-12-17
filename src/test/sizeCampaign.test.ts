import { describe, expect, it, vi } from "vitest";
import {
  VITRINE_TOKEN, buildTestComponents, buildVariablesConfig, choicesFromConfig, missingVariable, templateProblem, templateSlots,
} from "@/lib/marketing/sizeCampaign";
import { offerCheckRefusal, offerDiscountRoom, offerDiscountRoomFrom } from "../../supabase/functions/_shared/size-offer-pix";
import { offerCashbackAmount } from "../../supabase/functions/_shared/size-offer";
import { resolveAndReservePrize } from "../../supabase/functions/_shared/prize-discount";

const P1 = "0b1e7a52-3c5d-4f6a-8b9c-0d1e2f3a4b5c";
const quick = [
  { type: "BODY", text: "Oi {{1}}, chegaram ofertas no seu número. {{2}}" },
  { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Quero receber" }, { type: "QUICK_REPLY", text: "Não quero receber" }] },
];
const link = [
  { type: "HEADER", format: "IMAGE" },
  { type: "BODY", text: "Oi {{1}}" },
  { type: "BUTTONS", buttons: [{ type: "URL", text: "Ver ofertas", url: "https://checkout.bananacalcados.com.br/pedido/{{1}}" }] },
];

describe("mensagem da campanha por tamanho", () => {
  it("aceita os botões quero/não quero e o botão de link da vitrine; recusa o resto", () => {
    expect(templateProblem(templateSlots(quick))).toBeNull();
    expect(templateProblem(templateSlots(link))).toBeNull();
    expect(templateProblem(templateSlots([{ type: "BODY", text: "Oi" }]))).toMatch(/não tem os botões/);
    expect(templateProblem(templateSlots([{ type: "BUTTONS", buttons: [{ type: "URL", url: "https://outro.com/{{1}}" }] }]))).toMatch(/não aponta para a vitrine/);
  });

  it("variáveis: nome da cliente, link dela (o servidor preenche) e texto fixo obrigatório", () => {
    const slots = templateSlots(quick);
    expect(slots.bodyVars).toEqual([1, 2]);
    expect(missingVariable(slots, {})).toBe("Preencha o texto da variável {{2}}.");
    const cfg = buildVariablesConfig(slots, { body_2: { kind: "link" } });
    expect(cfg).toEqual({ body_1: { mode: "__first_name__", staticValue: "" }, body_2: { mode: "__static__", staticValue: VITRINE_TOKEN } });
    // depois de salvo o servidor troca o marcador pelo endereço; a tela reconhece de volta
    const saved = { ...cfg, body_2: { mode: "__static__", staticValue: "https://checkout.bananacalcados.com.br/pedido/ofertas-abc123/vitrine" } };
    expect(choicesFromConfig(slots, saved, "ofertas-abc123")).toEqual({ body_1: { kind: "nome" }, body_2: { kind: "link" } });
  });

  it("teste individual leva o link de teste no número escolhido, fora da medição", () => {
    const slots = templateSlots(link);
    const comps = buildTestComponents(slots, { body_1: { mode: "__first_name__", staticValue: "" } }, { firstName: "Teste", slug: "ofertas-abc123", size: "36", token: "tok", headerMediaUrl: "https://x/y.jpg" });
    expect(comps).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://x/y.jpg" } }] },
      { type: "body", parameters: [{ type: "text", text: "Teste" }] },
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "ofertas-abc123/vitrine?n=36&t=tok" }] },
    ]);
  });
});

describe("reserva de par e descontos acumulados", () => {
  it("recusa por reserva e por desconto têm texto próprio; motivo desconhecido vira 'a oferta mudou'", () => {
    expect(offerCheckRefusal("offer_reserved").message).toMatch(/Outra cliente está pagando/);
    expect(offerCheckRefusal("offer_discount").reason).toBe("offer_discount");
    expect(offerCheckRefusal("offer_ended").reason).toBe("offer_ended");
    expect(offerCheckRefusal("qualquer").reason).toBe("offer_changed");
  });

  it("pedido sem item de oferta não consulta nada; com item usa a folga que o banco devolve; erro fecha a favor da loja", async () => {
    const rpc = vi.fn();
    expect(await offerDiscountRoom({ rpc }, "o1", [{ price: 100, quantity: 1 }])).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    const offer = [{ price: 90, quantity: 1, size_offer: { product_id: P1, preco_cheio: 100 } }];
    rpc.mockResolvedValueOnce({ data: { enabled: true, base: 190, teto: 150, permitido: 10 }, error: null });
    expect(await offerDiscountRoom({ rpc }, "o1", offer)).toEqual({ eligibleBase: 180, maxDiscount: 140 });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "fora do ar" } });
    expect(await offerDiscountRoom({ rpc }, "o1", offer)).toEqual({ eligibleBase: 0, maxDiscount: 0 });
    expect(offerDiscountRoomFrom({ base: 0, teto: 0, permitido: 0 })).toEqual({ eligibleBase: 0, maxDiscount: 0 });
  });

  it("cashback usado: vale só na parte com direito, respeita compra mínima e para no custo", () => {
    expect(offerCashbackAmount({ cashback_amount: 30, min_purchase: 0 }, 0, 0)).toBe(0); // só oferta acima de 10%
    expect(offerCashbackAmount({ cashback_amount: 30, min_purchase: 0 }, 100, 100)).toBe(30); // misto: item normal de R$ 100
    expect(offerCashbackAmount({ cashback_amount: 80, min_purchase: 0 }, 90, 50)).toBe(50); // oferta de 10%: para no custo
    expect(offerCashbackAmount({ cashback_amount: 30, min_purchase: 150 }, 100, 100)).toBe(0);
  });

  const prizeDb = (rows: any[]) => {
    const q: any = { select: () => q, eq: () => q, in: () => q, gt: () => q, ilike: () => q, order: () => Promise.resolve({ data: rows, error: null }), update: () => q };
    return { from: () => q };
  };
  const prize = (type: string, value: number) => ({ id: "p", prize_label: "Prêmio", prize_type: type, prize_value: value, coupon_code: "X", applied_order_id: null });

  it("prêmio: pedido normal igual a antes; pedido com oferta vale só nos itens com direito e nunca passa do teto", async () => {
    const normal = await resolveAndReservePrize(prizeDb([prize("discount_percent", 10)]), { orderId: "o", phone: "5533999990000", baseAmount: 200 });
    expect(normal?.discountAmount).toBe(20);
    const misto = await resolveAndReservePrize(prizeDb([prize("discount_percent", 10)]), { orderId: "o", phone: "5533999990000", baseAmount: 180, offerLimit: { eligibleBase: 100, maxDiscount: 100 } });
    expect(misto?.discountAmount).toBe(10);
    const custo = await resolveAndReservePrize(prizeDb([prize("discount_fixed", 70)]), { orderId: "o", phone: "5533999990000", baseAmount: 90, offerLimit: { eligibleBase: 90, maxDiscount: 50 } });
    expect(custo?.discountAmount).toBe(50);
    const acima = await resolveAndReservePrize(prizeDb([prize("discount_percent", 10)]), { orderId: "o", phone: "5533999990000", baseAmount: 80, offerLimit: { eligibleBase: 0, maxDiscount: 0 } });
    expect(acima).toBeNull();
    const frete = await resolveAndReservePrize(prizeDb([prize("free_shipping", 0)]), { orderId: "o", phone: "5533999990000", baseAmount: 80, shippingAmount: 20, offerLimit: { eligibleBase: 0, maxDiscount: 0 } });
    expect(frete?.freeShipping).toBe(true);
  });
});
