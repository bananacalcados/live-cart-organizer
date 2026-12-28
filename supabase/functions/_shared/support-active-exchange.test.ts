import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { activeExchangeReply, pickActiveExchange, type SupportActiveExchange } from "./support-active-exchange.ts";

const NOW = Date.parse("2026-12-15T22:00:00Z");
const row = (p: Partial<SupportActiveExchange>): SupportActiveExchange => ({
  saleId: "s1", tipo: "troca", status: "", code: null, validUntil: null, postedAt: null, open: true, createdAt: "2026-12-03T11:47:41Z", ...p,
});
// Caso real: etiqueta da reversa parada em "rotulo_emitido", pedido da Central em "aguardando_postagem" e troca do PDV concluída.
const reverse = row({ status: "rotulo_emitido", code: "AP840378013BR", postedAt: "2026-12-05T12:00:00Z", deliveredAt: "2026-12-10T18:03:21Z", createdAt: "2026-12-03T11:47:45Z" });
const central = row({ status: "aguardando_postagem", code: "AP840378013BR" });

Deno.test("troca concluída no PDV vence a etiqueta da reversa: nunca responde em trânsito", () => {
  const picked = pickActiveExchange([reverse, central, row({ status: "concluida", code: "AP840378013BR" }), row({ status: "concluida", createdAt: "2026-12-11T19:43:08Z" })])!;
  assertEquals(picked.status, "concluida");
  const reply = activeExchangeReply("Sandra", { ...picked, replacementShippedAt: "2026-12-11T19:47:25Z", replacementTrackUrl: "https://checkout.bananacalcados.com.br/rastreio/BCTESTE1" }, "então não chegou aí ainda?", NOW);
  assertEquals(reply.reason, "troca_em_andamento_concluida");
  assertStringIncludes(reply.text, "enviado em *11/12*");
  assertStringIncludes(reply.text, "/rastreio/BCTESTE1");
});

Deno.test("pacote entregue na loja e ainda não conferido responde em conferência", () => {
  const picked = pickActiveExchange([reverse, central, row({ status: "aguardando_retorno", code: "AP840378013BR" })])!;
  assertEquals(activeExchangeReply("Ana", picked, "já chegou aí?", NOW).reason, "troca_em_andamento_recebida");
});

Deno.test("postagem sem entrega continua em trânsito e troca antiga concluída não contamina a nova", () => {
  const picked = pickActiveExchange([{ ...reverse, deliveredAt: null }, central, row({ status: "concluida", createdAt: "2026-11-01T10:00:00Z" })])!;
  assertEquals(activeExchangeReply("Ana", picked, "já chegou aí?", NOW).reason, "troca_em_andamento_em_transito");
});

Deno.test("troca concluída sem despacho do novo par avisa que sai em até 2 dias úteis", () => {
  const reply = activeExchangeReply("Ana", row({ status: "concluida" }), "como está minha troca?", NOW);
  assertStringIncludes(reply.text, "2 dias úteis");
  assertStringIncludes(activeExchangeReply("Ana", row({ status: "concluida", tipo: "devolucao" }), "e aí?", NOW).text, "já consta como concluída");
});
