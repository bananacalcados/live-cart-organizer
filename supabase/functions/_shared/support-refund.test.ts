import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { completedRefundText, isRefundPolicyQuestion, refundConsultNeedsHuman, refundPolicyAnswer } from "./support-refund.ts";
import { finalDecision, runAgent, type Triage } from "./support-ai.ts";
import { isRefundStatusQuestion, type UnifiedMessage } from "./support-policy.ts";
const msg = (text: string): UnifiedMessage => ({ from: "cliente", text, at: "2026-01-01T00:00:00Z", instance_id: "i", human: false });

Deno.test("estorno concluído informa valor, data e reenvio do comprovante", () => {
  const result = { status: "concluido" as const, amount: 459.99, completedAt: "2026-11-11T21:28:16Z", receiptSent: true };
  assertFalse(refundConsultNeedsHuman(result));
  const text = completedRefundText("Vânia", result);
  assert(text.replace(/\u00a0/g, " ").includes("R$ 459,99"));
  assert(text.includes("11/11/2026"));
  assert(text.includes("Reenviei o comprovante"));
});

Deno.test("só pergunta de status/comprovante usa a ferramenta; pedido novo de estorno continua humano", () => {
  assert(isRefundStatusQuestion([msg("Cadê meu estorno?")]));
  assert(isRefundStatusQuestion([msg("Pode reenviar o comprovante do reembolso?")]));
  assertFalse(isRefundStatusQuestion([msg("Quero estorno, quero meu dinheiro de volta")]));
  assertFalse(isRefundStatusQuestion([msg("Estorno? Vou reclamar no Procon")]));
});

Deno.test("estorno pendente, falhou ou erro de envio passa para humano", () => {
  for (const result of [
    { status: "pendente" as const }, { status: "falhou" as const },
    { status: "sem_estorno" as const }, { status: "erro" as const },
    { status: "concluido" as const, receiptSent: false },
  ]) assert(refundConsultNeedsHuman(result));
  assertEquals(refundConsultNeedsHuman({ status: "concluido", receiptSent: true }), false);
});

Deno.test("dúvida de prazo/forma não vira consulta de status", () => {
  assert(isRefundPolicyQuestion([msg("O reembolso vocês fazem depois do envio?")]));
  assert(isRefundPolicyQuestion([msg("Quando recebo meu dinheiro de volta?")]));
  assertFalse(isRefundPolicyQuestion([msg("Cadê meu estorno?")]));
  assertFalse(isRefundPolicyQuestion([msg("Quando vai cair meu estorno?")]));
  assert(isRefundStatusQuestion([msg("Quando vai cair meu estorno?")]));
  assertFalse(isRefundPolicyQuestion([msg("Pode reenviar o comprovante do reembolso?")]));
});

Deno.test("resposta usa apenas as formas reais: Pix e cartão têm seus prazos", () => {
  const both = refundPolicyAnswer("Hayslana", [{ payment_method: "PIX" }, { payment_method: "Cartão de Crédito 10x" }]);
  assert(both.includes("mesma forma de pagamento"));
  assert(both.includes("depois que a devolução chega na loja"));
  assert(both.includes("até 48h"));
  assert(both.includes("até 2 faturas"));
  const pix = refundPolicyAnswer(null, [{ payment_method: "PIX" }]);
  assert(pix.includes("até 48h"));
  assertFalse(pix.includes("2 faturas"));
});

Deno.test("Hayslana pergunta pelo reembolso após link agrupado: responde Pix + cartão sem reenviar link", async () => {
  const orders = ["P1", "P2", "P3", "P4"].map((ref, i) => ({
    ref, data: "2026-11-16", canal: "online" as const, status: "paid", entregue_em: "2026-12-01",
    itens: [{ item: "I1", produto: `Tênis ${i + 1}`, tamanho: "37", quantidade: 1 }],
    payment_method: i === 2 ? "Cartão de Crédito 10x" : "PIX",
  }));
  const conversation = [
    { from: "loja" as const, text: "Hayslana, qual destes produtos você quer devolver?", at: "2026-12-01T18:29:30Z" },
    { from: "cliente" as const, text: "Todos 🥺", at: "2026-12-01T18:30:00Z" },
    { from: "loja" as const, text: "Como os 4 pedidos vieram no mesmo pacote, é um link só: https://checkout.bananacalcados.com.br/central/devolucao/grupo", at: "2026-12-02T19:04:00Z" },
    { from: "cliente" as const, text: "O reembolso vocês fazem depois do envio?", at: "2026-12-02T19:10:00Z" },
  ];
  let modelCalled = false;
  const triage: Triage = { categoria: "devolucao", confianca: 0.99, justificativa: "dúvida de reembolso", motivo_tamanho: false, facts: {} };
  const out = await runAgent({ apiKey: "x", baseURL: "http://127.0.0.1:1", timeoutMs: 10 }, "x", "", "Hayslana", triage, conversation, {
    orders, now: Date.parse("2026-12-02T19:12:00Z"), offersAlreadyMade: 0, maxOffers: 1,
    checkEligibility: async () => { throw new Error("não deve gerar outro link"); },
    sizesInStock: async () => ({ tamanhos: [] }),
  }, () => {}, () => { modelCalled = true; });
  assertFalse(modelCalled);
  assertEquals(out.handoff, null);
  assertEquals(out.link, null);
  assertEquals(out.linkGroups ?? null, null);
  assertEquals(out.actions[0]?.acao, "responder_prazo_reembolso");
  assert(out.text.includes("até 48h") && out.text.includes("até 2 faturas"));
  assertFalse(out.text.includes("http"));
  assertEquals(finalDecision(out, orders).reason, "prazo_reembolso_respondido");
});
