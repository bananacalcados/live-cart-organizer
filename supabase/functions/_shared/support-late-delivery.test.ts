import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { lateDeliverySummary, lateDeliveryText, openLateDeliveryPi, parsePiOpen } from "./support-late-delivery.ts";
import { finalDecision } from "./support-ai.ts";
import { activeExchangeReply, pickActiveExchange, type SupportActiveExchange } from "./support-active-exchange.ts";

const t = { enviado_em: "2026-12-10", url: "https://x/rastreio/BC-1" };
const sbWith = (row: any) => ({ from: () => ({ select: () => ({ eq: () => ({ in: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: row }) }) }) }) }) }) }) });

Deno.test("atraso grande: resposta nunca vazia, com último status e prazo de 1 dia útil", () => {
  const ok = lateDeliveryText("Ana", t, "Objeto em transferência · BELO HORIZONTE/MG", true);
  assertStringIncludes(ok, "Objeto em transferência");
  assertStringIncludes(ok, "abriu uma reclamação nos Correios");
  assertStringIncludes(ok, "1 dia útil");
  const fail = lateDeliveryText(null, t, null, false);
  assert(fail.trim().length > 20);
  assertStringIncludes(fail, "enviado em 10/12");
  assert(!/reclama[cç][aã]o|protocolo/i.test(fail));
  assertStringIncludes(fail, "1 dia útil");
});

Deno.test("atraso grande: vira resposta enviada (não fila muda) e protocolo vai no resumo", () => {
  assertEquals(finalDecision({ link: null, handoff: { motivo: "atraso_grande", resumo: "x" }, lateDelivery: true } as any, []), { decision: "conversa", reason: "ia_escalou:atraso_grande" });
  assertStringIncludes(lateDeliverySummary("cliente cobrou", 17, { ok: true, protocolo: "123456", existing: false, error: null }), "protocolo 123456");
  assertStringIncludes(lateDeliverySummary(null, 17, { ok: false, protocolo: null, existing: false, error: "Objeto não encontrado no contrato próprio" }), "NÃO aberto: Objeto não encontrado");
});

Deno.test("Pedido de Informação: reaproveita o aberto, abre um novo e registra erro sem lançar", async () => {
  let calls = 0; const post = (_b: unknown) => { calls++; return Promise.resolve({ status: 200, data: { ok: true, request: { protocolo: "777" } } }); };
  assertEquals(await openLateDeliveryPi(sbWith({ protocolo: "555", status: "aberto" }), "s1", post), { ok: true, protocolo: "555", existing: true, error: null });
  assertEquals(calls, 0);
  assertEquals((await openLateDeliveryPi(sbWith(null), "s1", post)).protocolo, "777");
  assertEquals(calls, 1);
  const err = await openLateDeliveryPi(sbWith(null), "s1", () => Promise.reject(new Error("timeout")));
  assertEquals([err.ok, err.error], [false, "timeout"]);
  assertEquals(parsePiOpen(409, { existing: true, request: { protocolo: "9" } }).existing, true);
  assertEquals(parsePiOpen(404, { error: "Objeto não encontrado no contrato próprio dos Correios" }).ok, false);
  assertEquals(parsePiOpen(502, { ok: false, uncertain: true }).ok, false);
  assertEquals(parsePiOpen(200, { ok: false, request: { protocolo: null, error_message: "recusado" } }).error, "recusado");
});

const NOW = Date.parse("2027-01-01T18:00:00Z");
const td: SupportActiveExchange = { source: "td", saleId: "s1", tipo: "troca", status: "aguardando_retorno", code: "AP942704668BR", validUntil: null, postedAt: null, open: true, createdAt: "2026-12-22T10:00:00Z" };
const rev: SupportActiveExchange = { source: "rev", saleId: "s1", tipo: "troca", status: "rotulo_emitido", code: "AP942704668BR", validUntil: "2026-12-28", postedAt: "2026-12-28T13:00:57Z", lastEvent: "Objeto em transferência - por favor aguarde · APARECIDA DE GOIANIA/GO", open: true, createdAt: "2026-12-21T21:29:46Z" };

Deno.test("troca já postada (caso AP942704668BR): não reenvia código nem prazo de postar", () => {
  const ex = pickActiveExchange([td, rev])!;
  assertEquals(ex.postedAt, rev.postedAt);
  const r = activeExchangeReply("Luciana", ex, "oi, como está minha troca?", NOW);
  assertEquals(r.reason, "troca_em_andamento_em_transito");
  assertStringIncludes(r.text, "recebemos a sua postagem do dia 28/12");
  assertStringIncludes(r.text, "Objeto em transferência");
  assertStringIncludes(r.text, "novo par sai em até 2 dias úteis");
  assert(!/AP942704668BR|Pode postar|até essa data/.test(r.text));
});

Deno.test("aguardando postagem sem data conhecida não diz 'até essa data'", () => {
  const r = activeExchangeReply("Bia", { ...td, code: "AA123456789BR" }, "oi", NOW);
  assertEquals(r.reason, "troca_em_andamento_aguardando_postagem");
  assert(!r.text.includes("até essa data"));
  const dated = activeExchangeReply("Bia", { ...td, code: "AA123456789BR", validUntil: "2027-01-05" }, "oi", NOW);
  assertStringIncludes(dated.text, "até essa data");
  assertStringIncludes(dated.text, "05/01/2027");
});
