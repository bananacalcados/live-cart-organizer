import { assert, assertEquals, assertFalse, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { correiosRefusedCode } from "./support-sensitivity.ts";
import { CORREIOS_RETRY_MARKER, runAgent, type Triage } from "./support-ai.ts";
const cfg = { apiKey: "x", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const tri = (categoria: any): Triage => ({ categoria, confianca: 0.9, justificativa: "j", motivo_tamanho: true, facts: {} as any });
const order = { ref: "P1", data: "2026-11-14", canal: "online" as const, status: "paid", entregue_em: "2026-11-20", itens: [] };
const now = Date.now();
const at = (min: number) => new Date(now - min * 60e3).toISOString();
const base = (o: any = {}) => ({ orders: [order], checkEligibility: async () => ({ elegivel: "eligible", motivo: "dentro_do_prazo", prazo_ate: null }), sizesInStock: async () => ({ tamanhos: [] }), offersAlreadyMade: 0, maxOffers: 1, now, reverseInfo: async () => ({ codigo: "AP815218139BR", valido_ate: "2026-12-05" }), ...o });

Deno.test("Cristina: 'numeração não estava correta' nos Correios = código, não tamanho", async () => {
  const msg = "tentei colocar o tênis no correio e disseram que essa numeração não estava correta";
  assert(correiosRefusedCode(msg));
  assertFalse(correiosRefusedCode("a numeração não ficou boa, quero trocar"));
  const o = await runAgent(cfg, "x", "", "Cristina", tri("troca"), [{ from: "cliente", text: msg, at: at(1) }], base(), () => {});
  // Regra de 24/12: a IA não afirma situação do contrato; avisa que chamou a equipe e passa o caso.
  assertEquals(o.link, null); assertEquals(o.handoff?.motivo, "correios_recusou_codigo"); assert(o.correiosAlert);
  assertEquals(o.text, "Já chamei a equipe agora 🙏 Não sai daí, em poucos minutos a gente te responde aqui.");
  assertFalse(/contrato|ativo|suspens/i.test(o.text));
});

Deno.test("Riva: recusa de novo após nossa resposta vai pra equipe com alerta", async () => {
  const conv = [
    { from: "cliente" as const, text: "os correios não aceitaram o código", at: at(30) },
    { from: "loja" as const, text: `conferi aqui... ${CORREIOS_RETRY_MARKER}`, at: at(29) },
    { from: "cliente" as const, text: "fui de novo e recusaram o código", at: at(1) },
  ];
  const o = await runAgent(cfg, "x", "", "Riva", tri("devolucao"), conv, base(), () => {});
  assertEquals(o.handoff?.motivo, "correios_recusou_codigo"); assert(o.correiosAlert);
  const foto = await runAgent(cfg, "x", "", "Riva", tri("devolucao"), [{ from: "cliente", text: "[imagem] correios recusou o código", at: at(1) }], base(), () => {});
  assertEquals(foto.handoff?.motivo, "correios_recusou_codigo");
});

Deno.test("Rosangela: CPF depois do pedido sempre recebe resposta", async () => {
  const conv = [
    { from: "cliente" as const, text: "quero devolver", at: at(10) },
    { from: "loja" as const, text: "Rosangela, não achei sua compra por este número 😕 Pode me passar o CPF de quem fez a compra?", at: at(9) },
    { from: "cliente" as const, text: "123.456.789-09", at: at(1) },
  ];
  const o = await runAgent(cfg, "x", "", "Rosangela", tri("nada"), conv, base({ orders: [], cpfLookup: async () => ({ error: "cpf_sem_pedido_unico" }) }), () => {});
  assertEquals(o.handoff?.motivo, "cpf_sem_pedido_unico");
  assertStringIncludes(o.text, "equipe");
});
