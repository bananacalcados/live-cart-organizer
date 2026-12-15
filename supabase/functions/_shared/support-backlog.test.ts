import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { backlogDeadlineException, withBacklogApology } from "./support-backlog.ts";

const e = { elegivel: "needs_human", motivo: "fora_do_prazo_14d", prazo_ate: "2026-12-08", entrega_em: "2026-12-01T18:31:40+00:00" };

Deno.test("contato dentro do prazo e sem resposta de atendente: gera link mesmo fora do prazo", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-07T12:00:00Z" }, { from: "loja", at: "2026-12-07T12:01:00Z", human: false }], e).ok, true);
});
Deno.test("primeiro contato depois do prazo: regra normal", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-11T12:00:00Z" }], e).motivo, "primeiro_contato_depois_do_prazo");
});
Deno.test("mensagem antes da entrega não conta como contato sobre o pedido", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-11-30T12:00:00Z" }], e).ok, false);
});
Deno.test("atendente respondeu depois do contato: regra normal", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-07T12:00:00Z" }, { from: "loja", at: "2026-12-07T15:00:00Z", human: true }], e).motivo, "atendente_ja_respondeu");
});
Deno.test("dentro do prazo ou sem datas: não é exceção", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-07T12:00:00Z" }], { ...e, elegivel: "eligible", motivo: "dentro_do_prazo" }).ok, false);
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-07T12:00:00Z" }], { ...e, entrega_em: null }).ok, false);
});
Deno.test("último dia do prazo vale até 23:59 de Brasília", () => {
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-09T02:30:00Z" }], e).ok, true);
  assertEquals(backlogDeadlineException([{ from: "cliente", at: "2026-12-09T03:30:00Z" }], e).ok, false);
});
Deno.test("desculpa uma vez só", () => {
  assertEquals(withBacklogApology("Tudo certo!"), "Desculpa a demora em te responder! Tudo certo!");
  assertEquals(withBacklogApology("Desculpe a demora! Tudo certo!"), "Desculpe a demora! Tudo certo!");
  assertEquals(withBacklogApology(""), "");
});
