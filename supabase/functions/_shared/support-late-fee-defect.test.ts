import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { LATE_FEE_MARKER, lateFeeAccepted, runAgent, type AgentDeps, type ConvMessage, type Triage } from "./support-ai.ts";

// Prazos do dono (01/12/2026): troca 8º–14º dia só com frete pago; defeito fora dos 7 dias só com foto + aprovação.
const cfg = { apiKey: "unused", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const order = { ref: "P1", data: "2026-11-05", canal: "online" as const, status: "paid", entregue_em: "2026-11-12", itens: [] };
const el = (elegivel: string, motivo: string, taxa: number | null = null) => async () => ({ elegivel, motivo, prazo_ate: null, taxa });
const deps = (extra: Partial<AgentDeps> = {}): AgentDeps => ({
  orders: [order], offersAlreadyMade: 1, maxOffers: 1,
  checkEligibility: el("eligible", "dentro_do_prazo"), sizesInStock: async () => ({ tamanhos: [] }), defectPhoto: async () => null, ...extra,
});
const triage = (categoria: Triage["categoria"] = "troca"): Triage => ({ categoria, confianca: 1, justificativa: "simulação", motivo_tamanho: false, facts: {} });
const msg = (from: "cliente" | "loja", text: string, at: string): ConvMessage => ({ from, text, at: `2026-12-01T1${at}:00:00Z` });

Deno.test("dia 8 a 14: oferece só a troca com frete por conta da cliente, sem link da Central", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "quero trocar, ficou pequeno", "1")],
    deps({ checkEligibility: el("paid_shipping", "troca_frete_cliente", 30) }), () => {});
  assertEquals(out.link, null); assertEquals(out.handoff, null);
  assert(out.text.includes(LATE_FEE_MARKER)); assert(out.text.includes("R$ 30,00")); assert(out.text.includes("7 dias"));
});

Deno.test("cliente aceita o frete: recebe link de pagamento do frete, não da troca", async () => {
  let created = 0;
  const conv = [msg("cliente", "quero trocar", "1"), msg("loja", `Mas ainda dá pra fazer a TROCA com o ${LATE_FEE_MARKER} (R$ 30,00). Quer seguir assim?`, "2"), msg("cliente", "sim, pode mandar", "3")];
  const out = await runAgent(cfg, "x", "", "Ana", triage("nada"), conv, deps({
    checkEligibility: el("paid_shipping", "troca_frete_cliente", 30),
    lateFeeLink: async () => { created++; return { url: "https://checkout.bananacalcados.com.br/checkout-loja/s/v", total: 30 }; },
  }), () => {});
  assertEquals(created, 1); assertEquals(out.link, null); assert(out.text.includes("checkout-loja")); assertEquals(out.lateFee?.total, 30);
});

Deno.test("cliente recusa o frete: não cria link", async () => {
  const conv = [msg("loja", `troca com o ${LATE_FEE_MARKER}. Quer seguir assim?`, "1"), msg("cliente", "não, obrigada", "2")];
  assertFalse(lateFeeAccepted(conv));
});

Deno.test("dia 15: vai para a equipe com fora_do_prazo_14d", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "quero trocar", "1")], deps({ checkEligibility: el("needs_human", "fora_do_prazo_14d") }), () => {});
  assertEquals(out.handoff?.motivo, "fora_do_prazo_14d"); assertEquals(out.link, null);
});

Deno.test("defeito sem foto fora dos 7 dias: pede a foto e não libera link", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "veio com defeito, quero trocar. mandei a foto", "1")],
    deps({ checkEligibility: el("needs_human", "defeito_aguardando_aprovacao") }), () => {});
  assertEquals(out.link, null); assertEquals(out.handoff, null); assert(out.text.includes("foto")); assertFalse(!!out.defect?.photo);
});

Deno.test("defeito com foto real: vai para a equipe aprovar, sem link", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "veio com defeito, quero trocar", "1")],
    deps({ checkEligibility: el("needs_human", "defeito_aguardando_aprovacao"), defectPhoto: async () => "https://x/foto.jpg" }), () => {});
  assertEquals(out.link, null); assertEquals(out.handoff?.motivo, "defeito_aguardando_aprovacao"); assert(out.defect?.awaitingApproval);
});

Deno.test("defeito aprovado: manda o link normal", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "veio com defeito, quero trocar", "1")],
    deps({ checkEligibility: el("eligible", "defeito_aprovado"), defectPhoto: async () => "https://x/foto.jpg" }), () => {});
  assertEquals(out.link?.tipo, "troca");
});

Deno.test("dia 5: link normal", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "quero trocar, ficou pequeno", "1")], deps(), () => {});
  assertEquals(out.link?.tipo, "troca");
});
Deno.test("dia 30 'não serviu': não é defeito, explica que encerrou e passa para a equipe", async () => {
  let reason: string | null | undefined = "x";
  const out = await runAgent(cfg, "x", "", "Ana", triage(), [msg("cliente", "não serviu, quero trocar", "1")],
    deps({ checkEligibility: async (_r, _t, _d, why) => { reason = why; return { elegivel: "needs_human", motivo: "fora_do_prazo_14d", prazo_ate: null }; } }), () => {});
  assertEquals(reason, undefined); assertEquals(out.defect, undefined);
  assertEquals(out.handoff?.motivo, "fora_do_prazo_14d"); assert(out.text.includes("encerrou")); assertEquals(out.link, null);
});
