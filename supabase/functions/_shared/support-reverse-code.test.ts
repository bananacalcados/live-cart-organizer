import { assertEquals } from "jsr:@std/assert@1";
import { asksForReverseCode, reverseCodeDecision, type SupportReverseCodeContext } from "./support-reverse-code.ts";
import { finalDecision, runAgent, type Triage } from "./support-ai.ts";

const now = Date.parse("2026-12-05T15:00:00Z");
const base: SupportReverseCodeContext = { latestOrderAt: "2026-11-18T21:52:12Z", latestRequestAt: "2026-11-19T10:00:00Z", latestOrderHasOpenRequest: true, code: "AB123456789BR", validUntil: "2026-12-05", status: "aguardando_postagem", postedAt: null };

Deno.test("código válido e não postado é reenviado; no dia do vencimento ainda vale", () => {
  assertEquals(reverseCodeDecision(base, now), "valid");
});

Deno.test("código vencido sem postagem não é reemitido", () => {
  assertEquals(reverseCodeDecision({ ...base, validUntil: "2026-12-04" }, now), "expired");
  assertEquals(reverseCodeDecision({ ...base, validUntil: "2026-12-04", status: "postada" }, now), "none");
  assertEquals(reverseCodeDecision({ ...base, validUntil: null }, now), "unknown");
});

Deno.test("pedido mais novo sem solicitação aberta exige escolher o pedido", () => {
  assertEquals(reverseCodeDecision({ ...base, latestOrderAt: "2026-12-01T10:00:00Z", latestRequestAt: "2026-11-19T10:00:00Z", latestOrderHasOpenRequest: false }, now), "newer_order");
});

Deno.test("só pedido de código/link novo ou reenvio entra na regra", () => {
  assertEquals(asksForReverseCode("Pode reenviar o código de postagem?"), true);
  assertEquals(asksForReverseCode("Quero trocar o tamanho"), false);
});

const order = { ref: "P1", data: "2026-11-18", canal: "online" as const, status: "paid", entregue_em: "2026-11-20", itens: [{ item: "I1", produto: "Tênis", tamanho: "38", quantidade: 1 }] };
const triage: Triage = { categoria: "troca", confianca: 1, justificativa: "teste", motivo_tamanho: false, facts: {} };
const cfg = { apiKey: "x", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const depsFor = (reverse: SupportReverseCodeContext) => ({ orders: [order], now, reverseCode: async () => reverse, offersAlreadyMade: 0, maxOffers: 1,
  checkEligibility: async () => { throw new Error("não devia checar elegibilidade"); }, sizesInStock: async () => ({ tamanhos: [] }) });

Deno.test("IA reenvia código válido sem criar link nem chamar modelo", async () => {
  let modelCalled = false;
  const out = await runAgent(cfg, "x", "", "Ana", triage, [{ from: "cliente", text: "Pode reenviar o código?", at: "2026-12-05T14:00:00Z" }], depsFor(base) as any, () => {}, () => { modelCalled = true; });
  assertEquals(modelCalled, false);
  assertEquals(out.link, null);
  assertEquals(finalDecision(out, [order]).reason, "codigo_postagem_valido_reenviado");
});

Deno.test("IA responde código vencido sem fora_do_prazo e sem fila", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage, [{ from: "cliente", text: "Preciso de um novo código", at: "2026-12-05T14:00:00Z" }], depsFor({ ...base, validUntil: "2026-12-04" }) as any, () => {});
  assertEquals(out.handoff, null);
  assertEquals(finalDecision(out, [order]), { decision: "conversa", reason: "codigo_postagem_vencido_sem_reemissao" });
});
