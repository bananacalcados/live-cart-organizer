import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { correiosRefusedCode, isSensitiveText, mentionsDefect } from "./support-sensitivity.ts";
import { runAgent, type Triage } from "./support-ai.ts";
const cfg = { apiKey: "x", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const tri = (categoria: any, facts = {}): Triage => ({ categoria, confianca: 0.9, justificativa: "j", motivo_tamanho: false, facts });
const order = { ref: "P1", data: "2026-11-05", canal: "online" as const, status: "paid", entregue_em: "2026-11-12", itens: [] };
const deps = (o: any = {}) => ({ orders: [order], checkEligibility: async () => ({ elegivel: "eligible", motivo: "dentro_do_prazo", prazo_ate: null }), sizesInStock: async () => ({ tamanhos: [] }), offersAlreadyMade: 0, maxOffers: 1, ...o });
const c = (text: string, at = new Date().toISOString()) => ({ from: "cliente" as const, text, at });

Deno.test("sensível só para jurídico, chargeback, agressão ou indenização", () => {
  for (const t of ["vou no Procon", "meu advogado vai entrar", "vou abrir reclame aqui", "vou contestar no cartão", "quero indenização", "loja de golpista"]) assert(isSensitiveText(t), t);
  for (const t of ["Bom dia! Pode me orientar sobre a devolução?", "Preciso fazer uma troca… qual o procedimento de envio?", "Posso colocar em outra caixa?",
    "Comprei um tênis, veio com defeito e não serviu, como faço a devolução ou a troca", "Quero fazer a devolução, NÃO É TROCA!", "Oi", "Bom dia"]) assertFalse(isSensitiveText(t), t);
});

Deno.test("conversa não gruda: triagem antiga marcada sensível não escala o 'Bom dia' novo", async () => {
  const o = await runAgent(cfg, "x", "", "Ana", tri("troca", { danger: true }), [c("vou no procon", "2026-11-01T10:00:00Z"), { from: "loja", text: "Vamos resolver", at: "2026-11-01T11:00:00Z" }, c("quero trocar, ficou pequeno")], deps(), () => {});
  assert(o.handoff?.motivo !== "situacao_sensivel");
});

Deno.test("Correios recusou o código escala com motivo próprio", async () => {
  for (const t of ["deu como suspenso o serviço junto a transportadora nos correios", "os correios não aceitou o código", "Informaram que a empresa não pagou os correios", "o código do correio está errado"]) assert(correiosRefusedCode(t), t);
  assertFalse(correiosRefusedCode("já postei nos correios, obrigada"));
  const o = await runAgent(cfg, "x", "", "Ana", tri("devolucao"), [c("fui nos correios e não aceitaram o código")], deps(), () => {});
  assertEquals(o.handoff?.motivo, "correios_recusou_codigo");
});

Deno.test("defeito vai para o link de troca com prazo de defeito", async () => {
  assert(mentionsDefect("veio com defeito")); assert(mentionsDefect("a sola descolou"));
  let reason: unknown = null;
  const o = await runAgent(cfg, "x", "", "Ana", tri("troca"), [c("veio com defeito, quero trocar")], deps({ checkEligibility: async (_r: string, _t: string, _d: unknown, r: unknown) => { reason = r; return { elegivel: "eligible", motivo: "dentro_do_prazo", prazo_ate: null }; } }), () => {});
  assertEquals(o.link?.tipo, "troca"); assertEquals(reason, "defeito"); assert(o.defect);
});
