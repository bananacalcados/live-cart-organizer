import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { AI_DISCLOSURE, inFreeModeCohort, invoiceDecision, isClosingThanks, isHumanRequest, isInvoiceRequest, withAiDisclosure } from "./support-free-mode.ts";
import { refundPolicyAnswer } from "./support-refund.ts";
import { completedRefundText } from "./support-refund.ts";
import type { ConvMessage } from "./support-ai.ts";
const now = Date.parse("2026-12-02T19:00:00Z");
const m = (from: "cliente" | "loja", text: string, at = "2026-12-02T18:00:00Z"): ConvMessage => ({ from, text, at } as any);

Deno.test("prazo de estorno Pix + cartão usa as duas regras", () => {
  const t = refundPolicyAnswer("Hayslana", [{ payment_method: "pix" }, { payment_method: "credit_card" }] as any);
  assert(/48h/.test(t)); assert(/2 faturas/.test(t));
});
Deno.test("cadê meu estorno com estorno concluído informa valor e data", () => {
  const t = completedRefundText("Ana", { status: "concluido", amount: 199.9, completedAt: "2026-11-30T12:00:00Z", receiptSent: true } as any);
  assert(t.replace(/\u00a0/g, " ").includes("R$ 199,90")); assert(t.includes("30/11/2026"));
});
Deno.test("pedido de NF normal → envia o link da DANFE", () => {
  assert(isInvoiceRequest("Recebi meu pedido, porém não recebi a NF. Poderia me enviar?"));
  assertEquals(invoiceDecision([{ status: "authorized", valor_total: 359.99, danfe_url: "https://x/danfe.pdf" }], 359.99), { kind: "enviar", url: "https://x/danfe.pdf" });
});
Deno.test("NF reduzida → equipe, nunca envia", () => {
  assertEquals(invoiceDecision([{ status: "authorized", valor_total: 36, danfe_url: "https://x/d.pdf" }], 359.99), { kind: "equipe", motivo: "nf_reduzida" });
  assertEquals(invoiceDecision([], 100), { kind: "equipe", motivo: "nf_nao_autorizada" });
});
Deno.test("obrigada após resolução encerra; pergunta não encerra", () => {
  for (const t of ["Obrigada!", "ok", "Deu certo, obrigada 🙏", "valeu", "👍"]) assert(isClosingThanks(t), t);
  for (const t of ["obrigada, mas e o estorno?", "ok cadê meu pedido", "não chegou ainda"]) assertFalse(isClosingThanks(t), t);
});
Deno.test("quero falar com humano → equipe", () => {
  for (const t of ["quero falar com um atendente", "Preciso falar com uma pessoa", "atendente", "não quero falar com robô"]) assert(isHumanRequest(t), t);
  assertFalse(isHumanRequest("quero trocar o tamanho"));
});
Deno.test("aviso de IA na 1ª mensagem, não repete em 24h, volta depois", () => {
  const first = withAiDisclosure("Oi!", [m("cliente", "oi")], now);
  assert(first.endsWith(AI_DISCLOSURE));
  assertEquals(withAiDisclosure("Oi de novo", [m("loja", first)], now), "Oi de novo");
  assert(withAiDisclosure("Oi", [m("loja", first, "2026-11-30T10:00:00Z")], now).includes(AI_DISCLOSURE));
});
Deno.test("coorte estável perto de 20%", () => {
  let n = 0; for (let i = 0; i < 2000; i++) if (inFreeModeCohort("55279" + String(10000000 + i * 7919), 20)) n++;
  assert(n > 300 && n < 500, String(n));
  assertEquals(inFreeModeCohort("5527999686545", 20), inFreeModeCohort("5527999686545", 20));
});

import { freeModeReplaces } from "./support-free-mode.ts";
Deno.test("coorte livre: responde de verdade só sem ação nem caso protegido", () => {
  const free = { text: "Seu pedido está a caminho 😊", handoff: null };
  if (!freeModeReplaces({ handoff: null }, free)) throw new Error("devia responder");
  if (!freeModeReplaces({ handoff: { motivo: "ia_sem_resposta" } }, free)) throw new Error("devia resolver em vez de escalar");
  if (freeModeReplaces({ link: { ref: "P1" } }, free)) throw new Error("link do fluxo deve prevalecer");
  if (freeModeReplaces({ tracking: {} }, free)) throw new Error("rastreio do fluxo deve prevalecer");
  if (freeModeReplaces({ correiosAlert: true }, free)) throw new Error("Correios recusou deve prevalecer");
  if (freeModeReplaces({ handoff: { motivo: "sensivel_procon" } }, free)) throw new Error("sensível vai pra equipe");
  if (freeModeReplaces({ handoff: { motivo: "nf_reduzida" } }, free)) throw new Error("NF reduzida vai pra equipe");
  if (freeModeReplaces({ handoff: null }, { text: "x", handoff: "estorno" })) throw new Error("livre pediu equipe");
});
