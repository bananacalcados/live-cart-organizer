import { assertEquals } from "jsr:@std/assert@1";
import { payerMatchReasons } from "./payer-search.ts";

const who = { cpf: "63571978587", email: "a@b.com", name: "Juliana Silveira Guimarães", phone: "5577991743093", amounts: [341.99, 359.99] };
const row = (o: any) => ({ docs: [], emails: [], names: [], phones: [], amount: null, ...o });

Deno.test("pagadora bate por CPF, e-mail, telefone e valor", () => {
  assertEquals(payerMatchReasons(who, row({ docs: ["635.719.785-87"], emails: ["A@B.com"], phones: ["77991743093"], amount: 341.99 })), ["cpf", "email", "telefone", "valor"]);
});
Deno.test("nome exige primeiro nome mais um sobrenome", () => {
  assertEquals(payerMatchReasons(who, row({ names: ["JULIANA S GUIMARAES"] })), ["nome"]);
  assertEquals(payerMatchReasons(who, row({ names: ["Juliana Souza"] })), []);
  assertEquals(payerMatchReasons(who, row({ names: ["Mariana Silveira"] })), []);
});
Deno.test("outra pagadora com outro valor não aparece", () => {
  assertEquals(payerMatchReasons(who, row({ docs: ["11122233344"], emails: ["x@y.com"], amount: 341.98 })), []);
});
