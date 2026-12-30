import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checkTemplateUtility, judgeTemplateUtility } from "./template-utility.ts";

const t = (o: Record<string, unknown>) => ({ name: "confirm_prod2", language: "pt_BR", status: "APPROVED", category: "UTILITY", ...o });

Deno.test("utilidade aprovada libera o envio", () => {
  assertEquals(judgeTemplateUtility([t({})], "confirm_prod2", "pt_BR").ok, true);
});
Deno.test("modelo reclassificado para marketing barra (caso real cadastro_prod3)", () => {
  const r = judgeTemplateUtility([{ name: "cadastro_prod3", language: "pt_BR", status: "APPROVED", category: "MARKETING", previous_category: "UTILITY" }], "cadastro_prod3", "pt_BR");
  assertEquals([r.ok, r.failed, r.category], [false, false, "MARKETING"]);
});
Deno.test("troca de categoria pendente barra antes de acontecer", () => {
  const r = judgeTemplateUtility([t({ correct_category: "MARKETING" })], "confirm_prod2", "pt_BR");
  assertEquals([r.ok, r.category, r.reason], [false, "MARKETING", "troca_pendente_para_MARKETING"]);
});
Deno.test("em análise, pausado ou não encontrado não envia", () => {
  assertEquals(judgeTemplateUtility([t({ status: "PENDING" })], "confirm_prod2", "pt_BR").ok, false);
  assertEquals(judgeTemplateUtility([t({ status: "PAUSED" })], "confirm_prod2", "pt_BR").ok, false);
  // a busca da Meta é por pedaço do nome: outro modelo parecido não vale
  const r = judgeTemplateUtility([t({ name: "confirm_prod22" })], "confirm_prod2", "pt_BR");
  assertEquals([r.ok, r.failed], [false, true]);
  assertEquals(judgeTemplateUtility(null, "confirm_prod2", "pt_BR").failed, true);
  // dois idiomas e nenhum igual ao pedido: não adivinha
  assertEquals(judgeTemplateUtility([t({ language: "en" }), t({ language: "es" })], "confirm_prod2", "pt_BR").ok, false);
});
Deno.test("consulta que falha nunca libera", async () => {
  const boom = (() => Promise.reject(new Error("rede"))) as unknown as typeof fetch;
  const r1 = await checkTemplateUtility({ accessToken: "x", businessAccountId: "1" }, "confirm_prod2", "pt_BR", boom);
  assertEquals([r1.ok, r1.failed], [false, true]);
  const http500 = (() => Promise.resolve(new Response("{}", { status: 500 }))) as unknown as typeof fetch;
  assertEquals((await checkTemplateUtility({ accessToken: "x", businessAccountId: "1" }, "confirm_prod2", "pt_BR", http500)).failed, true);
  assertEquals((await checkTemplateUtility({ accessToken: "", businessAccountId: "1" }, "a", "pt_BR", boom)).reason, "sem_credencial");
  const ok = (() => Promise.resolve(new Response(JSON.stringify({ data: [t({})] }), { status: 200 }))) as unknown as typeof fetch;
  assertEquals((await checkTemplateUtility({ accessToken: "x", businessAccountId: "1" }, "confirm_prod2", "pt_BR", ok)).ok, true);
});
