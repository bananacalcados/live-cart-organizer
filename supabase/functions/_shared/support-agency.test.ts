import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AGENCY_WAIT_TEXT, agencyRefusalText, forbiddenContractClaim } from "./support-agency.ts";

const SIM = [
  "Boa tarde, vcs estão com o cartão suspenso nos correios", "E deu a mensagem cartao suspenso", "Está informando contrato suspenso de voces",
  "Levei o meu código no correio está falando que foi cancelado", "O meu código está cancelado", "O seu contrato com os correios está suspenso!",
  "Oi boa tarde! Td bem? O cartão está suspenso para postagem!", "eles estão falando q meu código esta invalido", "a conta de vocês nos correios está suspensa",
  "Código não aceito", "não aceitou o código", "Não consigo postar", "não consegui postar a caixa", "Estou no correio e o código não passa",
  "estou na agência e não deixam postar", "Aqui nos correios disseram que tem erro na postagem",
];
const NAO = [
  "Estou no correio postando agora, deu tudo certo", "Qual o código de rastreio?", "Paguei no cartão e quero cancelar o pedido", "Meu cartão foi recusado no pagamento",
  "Vou postar amanhã", "o código de postagem chegou, obrigada", "Não consigo pagar com cartão", "minha conta foi cancelada no instagram",
  "meu cartão foi bloqueado, posso pagar no pix?", "o codigo pix esta invalido", "não consigo postar no instagram", "não aceitou o código do cupom",
];

Deno.test("relatos reais de 23/12 e os termos pedidos disparam o alerta", () => { for (const t of SIM) assert(agencyRefusalText(t), t); });
Deno.test("pagamento, rastreio e conversa normal não disparam", () => { for (const t of NAO) assertEquals(agencyRefusalText(t), false, t); });
Deno.test("a IA não pode afirmar situação do contrato", () => {
  assert(forbiddenContractClaim("Do nosso lado está tudo certo e o contrato com os Correios está ativo, sem suspensão nem pendência."));
  assert(forbiddenContractClaim("O contrato está ativo, pode tentar de novo"));
  assert(forbiddenContractClaim("Conferi e está sem suspensão"));
  assertEquals(forbiddenContractClaim(AGENCY_WAIT_TEXT), false);
  assertEquals(forbiddenContractClaim("Seu código de postagem continua o mesmo, vale até 30/12."), false);
});
