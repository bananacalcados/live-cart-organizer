import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { classifyDeliveryEvent } from "./delivery-event.ts";
import { extractGroupNameText } from "./group-name-utils.ts";
import { supportSalesMatchingAnswers, supportSalesMatchingName, supportSalesMatchingOrderNumber } from "./support-phone.ts";
import { activeExchangeReply, asksActiveExchangeStatus, reportsAlreadyPosted } from "./support-active-exchange.ts";
import { customerReceiptFromConversation } from "./support-received-date.ts";
import { extraExchangeQuestionAnswer, isPolicyQuestion } from "./support-policy.ts";
import { finalDecision, runAgent, type AgentDeps, type ConvMessage, type OrderCtx, type Triage } from "./support-ai.ts";

const NOW = Date.parse("2026-12-09T22:00:00Z");

Deno.test("Item 2: identifica cliente por nome com prefixo e nome do meio omitido", () => {
  const sales = [
    { id: "11111111-0000-0000-0000-000000000001", customer_name: "Márcia Aparecida Barreiros", external_order_id: "54321" },
    { id: "22222222-0000-0000-0000-000000000002", customer_name: "João Carlos Silva", external_order_id: "99887" },
  ];
  assertEquals(supportSalesMatchingName(sales, "Me chamo Márcia Barreiros").length, 1);
  assertEquals(supportSalesMatchingOrderNumber(sales, "Pedido #54321")[0]?.id, sales[0].id);
  assertEquals(supportSalesMatchingAnswers(sales, ["Me chamo Márcia Barreiros", "Quero trocar"]).length, 1);
});

Deno.test("Item 3: troca em andamento confirma postagem e informa status sem fora_do_prazo", () => {
  assertEquals(reportsAlreadyPosted("Tenis postado"), true);
  assertEquals(reportsAlreadyPosted("Acabei de enviar pra vocês o Scarpin! Agora lá no correio!"), true);
  assertEquals(reportsAlreadyPosted("Ainda não postei"), false);
  assertEquals(asksActiveExchangeStatus("A validade que me foi enviada foi 10/12."), true);
  assertEquals(asksActiveExchangeStatus("Posso mandar sexta feira o tênis para troca?"), true);

  const postedReply = activeExchangeReply("Mariusa", {
    saleId: "s1", tipo: "troca", status: "aguardando_postagem", code: "123456789",
    validUntil: "2026-12-12", postedAt: null, open: true, createdAt: "2026-12-05T10:00:00Z",
  }, "Acabei de enviar pra vocês o Scarpin! Agora lá no correio!", NOW);
  assertEquals(postedReply.reason, "troca_em_andamento_postada");
  assertStringIncludes(postedReply.text, "2 dias úteis");

  const statusReply = activeExchangeReply("Valéria", {
    saleId: "s1", tipo: "troca", status: "aguardando_postagem", code: "987654321",
    validUntil: "2026-12-12", postedAt: null, open: true, createdAt: "2026-12-05T10:00:00Z",
  }, "Posso mandar sexta feira?", NOW);
  assertEquals(statusReply.reason, "troca_em_andamento_aguardando_postagem");
  assertStringIncludes(statusReply.text, "987654321");
  assertStringIncludes(statusReply.text, "12/12/2026");
});

Deno.test("Item 4: evidência de posse/escolha de item específico conta como recebimento na data da mensagem", () => {
  const conv: ConvMessage[] = [
    { from: "cliente", text: "Quero trocar meu tênis", at: "2026-12-09T20:00:00Z" },
    { from: "loja", text: "Eloá, qual destes produtos você quer trocar?\n• Tênis 9060 (06/11)", at: "2026-12-09T20:05:00Z" },
    { from: "cliente", text: "9060", at: "2026-12-09T20:10:00Z" },
  ];
  const rec = customerReceiptFromConversation(conv, "2026-11-14T13:35:00Z", NOW, { allowItemPossession: true });
  assertEquals(rec.date, "2026-12-09");
  assertEquals(rec.claimed, true);
});

Deno.test("Item 4 e 6: pedido concreto com chegada + pergunta extra de prazo não cai em política e responde as duas", () => {
  const msg = "Olá. Meus tênis chegaram tudo perfeito. Só que pedi um com a numeração errada. Posso trocar? E será que chega para o Natal?";
  assertEquals(isPolicyQuestion(msg), false);
  const extra = extraExchangeQuestionAnswer(msg);
  assertStringIncludes(extra ?? "", "2 dias úteis");
  assertStringIncludes(extra ?? "", "não conseguimos garantir uma data exata");
});

Deno.test("Item 5: Correios BDE status 68 (Caixa de Correios Inteligente) conta como entrega real", () => {
  assertEquals(classifyDeliveryEvent({
    type: "BDE", status: "68", description: "Objeto entregue na Caixa de Correios Inteligente",
  }, "Correios PAC"), "delivered");
  assertEquals(classifyDeliveryEvent({
    type: "BDE", status: "20", description: "Objeto não entregue - carteiro não atendido",
  }, "Correios PAC"), "failed_attempt");
});

Deno.test("Item 7: extractGroupNameText nunca retorna [object Object] e extrai Name de objeto uazapi", () => {
  assertEquals(extractGroupNameText(null, undefined, { Name: "10 anos Banana Calçados #1" }), "10 anos Banana Calçados #1");
  assertEquals(extractGroupNameText("[object Object]", { subject: "Grupo VIP #2" }), "Grupo VIP #2");
  assertEquals(extractGroupNameText({ foo: "bar" }), null);
});

Deno.test("Item 3 e 6 integrados no runAgent: troca com pergunta de prazo responde as duas e troca em andamento não bloqueia por fora_do_prazo", async () => {
  const order: OrderCtx = {
    ref: "P1", data: "2026-12-01", canal: "online", status: "paid", entregue_em: "2026-12-08",
    itens: [{ item: "I1", produto: "Tênis 9060", tamanho: "37", quantidade: 1 }],
  };
  const triage: Triage = { categoria: "troca", confianca: 0.95, justificativa: "troca", motivo_tamanho: true, facts: {} };
  const conv: ConvMessage[] = [{
    from: "cliente",
    text: "Olá. Meus tênis chegaram. Pedi a numeração errada, posso trocar? E será que chega para o Natal?",
    at: "2026-12-09T21:00:00Z",
  }];
  const deps: AgentDeps = {
    orders: [order],
    checkEligibility: async () => ({ elegivel: "eligible", motivo: "dentro_do_prazo", prazo_ate: "2026-12-15" }),
    sizesInStock: async () => ({ tamanhos: ["38"] }),
    offersAlreadyMade: 0, maxOffers: 1, now: NOW,
  };
  const out = await runAgent({ apiKey: "test", baseURL: "http://localhost", timeoutMs: 5000 }, "test", "", "Sol", triage, conv, deps, () => {});
  assertEquals(finalDecision(out, [order]).decision, "enviar_link");
  assertStringIncludes(out.text, "{{link}}");
  assertStringIncludes(out.text, "2 dias úteis");

  // Troca em andamento com pedido "fora_do_prazo_14d" não deve barrar com fora_do_prazo
  const conv2: ConvMessage[] = [{ from: "cliente", text: "Tenis postado", at: "2026-12-09T21:00:00Z" }];
  const out2 = await runAgent({ apiKey: "test", baseURL: "http://localhost", timeoutMs: 5000 }, "test", "", "Ana", triage, conv2, {
    ...deps,
    checkEligibility: async () => ({ elegivel: "needs_human", motivo: "fora_do_prazo_14d", prazo_ate: null }),
    activeExchange: async () => ({
      saleId: "s1", tipo: "troca", status: "aguardando_postagem", code: "ABC123",
      validUntil: "2026-12-12", postedAt: null, open: true, createdAt: "2026-12-01T10:00:00Z",
    }),
  }, () => {});
  assertEquals(finalDecision(out2, [order]).decision, "conversa");
  assertEquals(finalDecision(out2, [order]).reason, "troca_em_andamento_postada");
});