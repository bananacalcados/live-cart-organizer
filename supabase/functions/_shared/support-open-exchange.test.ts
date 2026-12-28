// Regra do dono (28/12/2026): cliente com troca/devolução em andamento nunca recebe link novo da Central.
import { assert, assertEquals, assertFalse, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { activeExchangeReply, firstCodeDeadline, openExchangeMessageKind, salesInProgress, type SupportActiveExchange } from "./support-active-exchange.ts";
import { finalDecision, openExchangeOutcome, type AgentOutcome } from "./support-ai.ts";

const NOW = Date.parse("2026-12-28T21:00:00Z");
const row = (p: Partial<SupportActiveExchange>): SupportActiveExchange => ({
  saleId: "s1", tipo: "troca", status: "", code: null, validUntil: null, postedAt: null, open: true, createdAt: "2026-12-22T17:02:39Z", ...p,
});
const base = (): AgentOutcome => ({ text: "Maravilha! A gente troca pra você", actions: [], link: { ref: "P1", tipo: "troca" }, handoff: null, exchangeOffered: false, tracking: null });
const conv = (text: string, extra: { from: "cliente" | "loja"; text: string; at: string }[] = []) => [...extra, { from: "cliente" as const, text, at: "2026-12-28T20:59:00Z" }];
const run = (active: SupportActiveExchange, text: string, extra: { from: "cliente" | "loja"; text: string; at: string }[] = [], opts = { refKnown: true }) =>
  openExchangeOutcome(base(), "Ana", active, text, conv(text, extra) as never, NOW, opts);

// TD-722 (Paula): código emitido, não postado, válido até 29/12.
const waiting = row({ source: "rev", status: "rotulo_emitido", code: "AP946285119BR", validUntil: "2026-12-29", firstValidUntil: "2026-12-29" });
// TD-670 (Luciana): postada em 22/12, em trânsito.
const transit = row({ source: "rev", status: "rotulo_emitido", code: "AP924124432BR", validUntil: "2026-12-24", postedAt: "2026-12-22T13:18:44Z" });

Deno.test("mensagens reais de 26 a 28/12 são classificadas sem virar pedido novo", () => {
  assertEquals(openExchangeMessageKind("[áudio]"), "audio");
  assertEquals(openExchangeMessageKind("📎 audio"), "audio");
  assertEquals(openExchangeMessageKind("Bjs"), "confirmacao");
  assertEquals(openExchangeMessageKind("📎 image"), "confirmacao");
  assertEquals(openExchangeMessageKind("Eu já postei"), "confirmacao");
  assertEquals(openExchangeMessageKind("Deu certo,  está a caminho..."), "confirmacao");
  assertEquals(openExchangeMessageKind("Porque não entendi aí essa postagem 36 -36"), "muda_troca");
  assertEquals(openExchangeMessageKind("Eu quero um 35"), "muda_troca");
  assertEquals(openExchangeMessageKind("Pode ser esse no 37?"), "muda_troca");
  assertEquals(openExchangeMessageKind("Mas é a diferença de preço que eu tenho que acertar"), "muda_troca");
  assertEquals(openExchangeMessageKind("É com esse código mesmo q consigo postar?"), "status");
  assertEquals(openExchangeMessageKind("Postei dia 22/12, já chegou aí?"), "status");
  assertEquals(openExchangeMessageKind("Olá!"), "status");
  assertEquals(openExchangeMessageKind("Também quero trocar o outro tênis que comprei"), "novo_pedido");
});

Deno.test("código emitido e não postado: lembra código e validade, sem link", () => {
  const o = run(waiting, "É com esse código mesmo q consigo postar?")!;
  assertEquals(o.link, null);
  assertStringIncludes(o.text, "AP946285119BR"); assertStringIncludes(o.text, "29/12/2026");
  assertFalse(/central|\{\{link\}\}/i.test(o.text));
  assertEquals(finalDecision(o, []).decision, "conversa");
});

Deno.test("postado: a caminho da loja; chegou: par novo em até 2 dias úteis; enviado: rastreio", () => {
  assertStringIncludes(run(transit, "como está minha troca?")!.text, "em trânsito pra loja");
  assertStringIncludes(run(row({ source: "td", status: "recebido_conferencia" }), "e minha troca?")!.text, "2 dias úteis");
  const sent = run(row({ source: "td", status: "concluida", replacementShippedAt: "2026-12-26T12:00:00Z", replacementTrackUrl: "https://checkout.bananacalcados.com.br/rastreio/BCX" }), "cadê meu par novo?")!;
  assertStringIncludes(sent.text, "/rastreio/BCX"); assertEquals(sent.link, null);
});

Deno.test("agradecimento, emoji, print e 'já postei' recebem só 'Anotado' e depois silêncio", () => {
  for (const text of ["Bjs", "📎 image", "Deu certo,  está a caminho...", "👍"]) {
    const o = run(transit, text)!;
    assertEquals(o.text, "Anotado, Ana! 😊"); assertEquals(o.link, null);
    assertEquals(finalDecision(o, []).reason, "troca_em_andamento_anotado");
  }
  const again = run(transit, "Bjs", [{ from: "loja", text: "Anotado, Ana! 😊", at: "2026-12-28T15:00:00Z" }])!;
  assertEquals(again.text, ""); assertEquals(finalDecision(again, []), { decision: "nada", reason: "troca_em_andamento_sem_resposta" });
});

Deno.test("dúvida que muda a troca e áudio vão para a equipe sem link e sem código", () => {
  for (const text of ["Porque não entendi aí essa postagem 36 -36", "Pode ser esse no 37?", "Mas é a diferença de preço que eu tenho que acertar", "[áudio]"]) {
    const o = run(waiting, text)!;
    assertEquals(o.link, null); assertEquals(o.text, "");
    assert(o.handoff?.motivo.startsWith("troca_aberta_"));
    assertEquals(finalDecision(o, []).decision, "fila");
  }
});

Deno.test("link novo só para outro pedido sem troca aberta", () => {
  const newer = { ...waiting, newerOrderFree: true };
  // Comprou de novo depois da troca e pede troca do pedido novo: segue o fluxo normal.
  assertEquals(run(newer, "Também quero trocar o outro tênis que comprei", [], { refKnown: false }), null);
  assertEquals(run(newer, "O tênis que foi entregue semana passada ficou apertado", [], { refKnown: false }), null);
  // Sem pedido novo, ou já sabendo que é o pedido da troca aberta: equipe, nunca link.
  assertEquals(run(waiting, "Também quero trocar o outro tênis que comprei")!.handoff?.motivo, "troca_aberta_novo_pedido_mesmo_pedido");
  assertEquals(run(newer, "Também quero trocar o outro tênis que comprei")!.link, null);
  // Áudio, agradecimento e dúvida sobre a troca aberta nunca liberam link, mesmo com pedido novo.
  assertEquals(run(newer, "[áudio]", [], { refKnown: false })!.handoff?.motivo, "troca_aberta_audio");
  assertEquals(run(newer, "Bjs", [], { refKnown: false })!.text, "Anotado, Ana! 😊");
  assertEquals(run(newer, "Porque não entendi aí essa postagem 36 -36", [], { refKnown: false })!.link, null);
});

Deno.test("em andamento: aberta, reversa válida, concluída há até 15 dias; antiga ou cancelada libera link", () => {
  const live = (rows: SupportActiveExchange[]) => salesInProgress(rows, NOW).has("s1");
  assert(live([row({ source: "td", status: "aguardando_retorno" })]));
  assert(live([row({ source: "rev", status: "rotulo_emitido", code: "X", validUntil: "2026-12-29" })]));
  assert(live([row({ source: "ex", status: "aguardando_postagem", createdAt: "2026-12-20T10:00:00Z" })]));
  // TD-528 (Fernanda): concluída em 24/12, par novo a caminho — pedido da Central segue "aguardando_postagem" para sempre.
  assert(live([row({ source: "td", status: "concluida", closedAt: "2026-12-24T20:26:05Z", createdAt: "2026-12-07T13:13:47Z" }), row({ source: "ex", status: "aguardando_postagem", createdAt: "2026-12-07T13:13:47Z" })]));
  assertFalse(live([row({ source: "td", status: "concluida", closedAt: "2026-12-03T15:00:00Z", createdAt: "2026-11-23T13:52:26Z" }), row({ source: "rev", status: "rotulo_emitido", code: "X", validUntil: "2026-11-30", deliveredAt: "2026-12-01T17:49:44Z", createdAt: "2026-11-23T13:52:06Z" })]));
  assertFalse(live([row({ source: "td", status: "concluida", tipo: "devolucao", closedAt: "2026-12-27T15:00:00Z" })]));
  assertFalse(live([row({ source: "td", status: "cancelada", closedAt: "2026-11-19T18:45:03Z", createdAt: "2026-11-09T18:03:48Z" }), row({ source: "rev", status: "criada", code: "AP717374315BR", validUntil: "2026-11-16", createdAt: "2026-11-09T18:02:36Z" })]));
  assertFalse(live([row({ source: "rev", status: "rotulo_emitido", code: "X", validUntil: "2026-11-16", createdAt: "2026-11-09T18:02:36Z" })]));
});

Deno.test("prazo é o do primeiro código da MESMA troca e data passada nunca aparece", () => {
  // Larissa: reversa antiga de outro pedido (até 16/11) não entra no prazo da troca nova.
  const rows = [
    row({ saleId: "antigo", source: "rev", code: "AP717376554BR", validUntil: "2026-11-16", createdAt: "2026-11-09T18:01:27Z" }),
    row({ saleId: "novo", source: "rev", code: "AE351282480BR", validUntil: "2027-01-02", createdAt: "2026-12-26T19:54:28Z" }),
  ];
  assertEquals(firstCodeDeadline(rows, "novo"), "2027-01-02");
  // Reemissão na mesma troca mantém o primeiro prazo enquanto ele não passou.
  const same = [row({ source: "rev", code: "A1", validUntil: "2026-12-30", createdAt: "2026-12-23T10:00:00Z" }), row({ source: "rev", code: "A2", validUntil: "2027-01-03", createdAt: "2026-12-27T10:00:00Z" })];
  assertEquals(firstCodeDeadline(same, "s1"), "2026-12-30");
  assertStringIncludes(activeExchangeReply("Ana", row({ code: "A2", validUntil: "2027-01-03", firstValidUntil: "2026-12-30" }), "qual a validade?", NOW).text, "30/12/2026");
  const past = activeExchangeReply("Ana", row({ code: "A2", validUntil: "2027-01-03", firstValidUntil: "2026-11-16" }), "qual a validade?", NOW).text;
  assertFalse(past.includes("16/11/2026")); assertStringIncludes(past, "03/01/2027");
});
