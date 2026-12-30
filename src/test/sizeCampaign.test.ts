import { describe, expect, it, vi } from "vitest";
import {
  VITRINE_TOKEN, buildTestComponents, buildVariablesConfig, choicesFromConfig, missingVariable, templateProblem, templateSlots,
} from "@/lib/marketing/sizeCampaign";
import { offerCheckRefusal, offerDiscountRoom, offerDiscountRoomFrom } from "../../supabase/functions/_shared/size-offer-pix";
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

import { buildTestComponents as btc, buildVariablesConfig as bvc, calendarFromLegacy, calendarSizes, choicesFromConfig as cfc, cleanCalendar, fixedSizeProblem, mentionsShoeSize, previewTemplate, templateProblem as tp, templateSlots as ts, toggleCalendar } from "@/lib/marketing/sizeCampaign";
import { launchPhotosClosing } from "../../supabase/functions/_shared/size-offer";

describe("regras de 30/12: número da cliente, calendário e lançamentos", () => {
  const comps = [{ type: "BODY", text: "Oii {{1}} seu cadastro foi confirmado {{2}}" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Sim, Quero" }, { type: "QUICK_REPLY", text: "Nao, Obrigado" }] }];
  const slots = ts(comps);

  it("variável “Número que ela calça” vai para o disparo e volta na edição, no teste e na prévia", () => {
    const cfg = bvc(slots, { body_1: { kind: "nome" }, body_2: { kind: "numero" } });
    expect(cfg.body_2).toEqual({ mode: "__shoe_size__", staticValue: "" });
    expect(cfc(slots, cfg).body_2).toEqual({ kind: "numero" });
    const test = btc(slots, cfg, { firstName: "Teste", slug: "ofertas-abc123", size: "37", token: "t" });
    expect(test.find((c: any) => c.type === "body").parameters[1]).toEqual({ type: "text", text: "37" });
    expect(previewTemplate(comps, cfg, "Maria", "34").body).toBe("Oii Maria seu cadastro foi confirmado 34");
    expect(previewTemplate(comps, cfg, "Maria", "37").body).toBe("Oii Maria seu cadastro foi confirmado 37");
  });

  it("texto fixo com número de calçado é barrado quando a campanha tem mais de um número (erro de 23/12)", () => {
    const fixo = { body_1: { kind: "nome" as const }, body_2: { kind: "texto" as const, text: "com o número 34. Separei alguns pares" } };
    expect(fixedSizeProblem(slots, fixo, ["34", "37"])).toMatch(/cita um número de calçado fixo/);
    expect(fixedSizeProblem(slots, fixo, ["34"])).toBeNull();
    expect(fixedSizeProblem(slots, { ...fixo, body_2: { kind: "texto", text: "com o seu número" } }, ["34", "37"])).toBeNull();
    expect(fixedSizeProblem(slots, { ...fixo, body_2: { kind: "numero" } }, ["34", "37"])).toBeNull();
    expect([mentionsShoeSize("calça 37"), mentionsShoeSize("por R$ 39,90"), mentionsShoeSize("https://x.com/a37b"), mentionsShoeSize("pedido 123456"), mentionsShoeSize("em 2026")])
      .toEqual([true, false, false, false, false]);
  });

  it("calendário dia × números", () => {
    let cal = toggleCalendar({}, 1, "37");
    cal = toggleCalendar(cal, 1, "34");
    cal = toggleCalendar(cal, 2, "35");
    expect(cal).toEqual({ "1": ["34", "37"], "2": ["35"] });
    expect(toggleCalendar(cal, 2, "35")).toEqual({ "1": ["34", "37"] });
    expect(calendarSizes(cal)).toEqual(["34", "35", "37"]);
    expect(calendarFromLegacy([1, 3], ["34", "37"])).toEqual({ "1": ["34", "37"], "3": ["34", "37"] });
    expect(cleanCalendar({ "9": ["34"], "2": [] })).toEqual({});
  });

  it("lançamento: mensagem só precisa dos botões de resposta e o fecho não tem vitrine de oferta", () => {
    expect(tp(slots, "lancamento")).toBeNull();
    expect(tp(ts([{ type: "BODY", text: "Oi" }]), "lancamento")).toMatch(/botões de resposta/);
    expect(launchPhotosClosing("36")).not.toMatch(/Ver todos|desconto|vitrine/);
    expect(launchPhotosClosing("36")).toMatch(/lançamentos que chegaram no seu número \(36\)/);
    expect(launchPhotosClosing("36", "https://bananacalcados.com.br/novidades")).toMatch(/Ver todos: https:\/\/bananacalcados\.com\.br\/novidades$/);
    expect(launchPhotosClosing("36", "javascript:alert(1)")).not.toMatch(/Ver todos/);
  });
});
