import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { LATE_FEE_MARKER, runAgent, type AgentDeps, type ConvMessage, type OrderCtx, type Triage } from "./support-ai.ts";
import { firstReturnRequestAt, isReturnRequestText, withRequestDate } from "./support-request-date.ts";
import { WHICH_ITEM_MARK } from "./support-multi-orders.ts";

// Regra do dono (21/12/2026): quem pediu troca/devolução dentro do prazo recebe o link da reversa na hora, mesmo que a resposta saia depois.
// A conta do prazo em si é testada no banco (src/test/supportRequestAnchor.database.sql).
const cfg = { apiKey: "unused", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const item = (n: number, produto: string, tamanho: string) => ({ item: `I${n}`, produto, tamanho, quantidade: 1 });
const order = (itens = [item(1, "Tênis Nike Air Force", "40")]): OrderCtx => ({ ref: "P1", data: "2026-12-05", canal: "online", status: "completed", entregue_em: "2026-12-10", itens });
type El = Awaited<ReturnType<AgentDeps["checkEligibility"]>>;
const deps = (e: El, extra: Partial<AgentDeps> = {}): AgentDeps => ({
  orders: [order()], offersAlreadyMade: 0, maxOffers: 1, checkEligibility: async () => e, sizesInStock: async () => ({ tamanhos: [] }), defectPhoto: async () => null,
  now: Date.parse("2026-12-17T17:57:00Z"), ...extra,
});
const triage = (categoria: Triage["categoria"] = "troca"): Triage => ({ categoria, confianca: 1, justificativa: "simulação", motivo_tamanho: false, facts: {} });
const m = (from: "cliente" | "loja", text: string, at: string, instance_id = "meta"): ConvMessage => ({ from, text, at, instance_id } as ConvMessage);

const DELIVERED = "2026-12-10T16:42:00Z";
// Caso real reconstruído: três instâncias, primeiro pedido 5 minutos depois da entrega.
const klautau = [
  m("cliente", "Boa tarde! Chegou meu pedido", "2026-12-10T16:44:00Z", "meta"),
  m("cliente", "O tênis ficou apertado, como faço a troca?", "2026-12-10T16:47:00Z", "meta"),
  m("cliente", "Nike Air Force 41", "2026-12-12T13:10:00Z", "centro"),
  m("loja", "É só registrar aqui: https://checkout.bananacalcados.com.br/central/troca/abc", "2026-12-15T14:00:00Z", "perola"),
  m("cliente", "Oi, e a minha troca? Preciso do código pra postar", "2026-12-17T17:55:00Z", "perola"),
];
const toRaw = (eligible: string, reason: string, requested_at: string | null = null) => ({ eligible, reason, delivered_at: DELIVERED, requested_at, fee: 30 });

Deno.test("reconhece pedido de troca/devolução e reclamação de tamanho; ignora conversa comum", () => {
  for (const t of ["quero trocar", "Como faço a troca?", "ficou apertado", "ficou muito grande", "não serviu", "quero devolver", "preciso de um número maior", "quero meu reembolso"]) assert(isReturnRequestText(t), t);
  for (const t of ["Boa tarde! Chegou meu pedido", "obrigada", "qual o código de rastreio?", "amei o tênis"]) assertFalse(isReturnRequestText(t), t);
});

Deno.test("primeiro pedido: só depois da entrega, em qualquer instância, o mais antigo", () => {
  assertEquals(firstReturnRequestAt(klautau, DELIVERED), "2026-12-10T16:47:00.000Z");
  assertEquals(firstReturnRequestAt([m("cliente", "quero trocar", "2026-12-09T10:00:00Z"), ...klautau.slice(2)], DELIVERED), "2026-12-17T17:55:00.000Z");
  assertEquals(firstReturnRequestAt([m("cliente", "chegou, amei", "2026-12-11T10:00:00Z")], DELIVERED), null);
});

Deno.test("(a) caso Klautau: pediu no dia da entrega, resposta no 8º dia → link da troca, não a taxa", async () => {
  let asked: string | null = null;
  const raw = await withRequestDate(toRaw("paid_shipping", "troca_frete_cliente"), {
    loadMessages: async () => klautau.filter((x) => x.from === "cliente"),
    recheck: async (at) => { asked = at; return toRaw("eligible", "dentro_do_prazo", at); },
  });
  assertEquals(asked, "2026-12-10T16:47:00.000Z"); assertEquals(raw.eligible, "eligible");
  const e: El = { elegivel: raw.eligible, motivo: raw.reason, prazo_ate: "2026-12-17", taxa: null, pedido_da_cliente_em: raw.requested_at };
  // Resposta de 17/12 (8º dia): não pode cair na taxa.
  const out = await runAgent(cfg, "x", "", "Adriana", triage(), klautau.filter((x) => x.from === "cliente"), deps(e), () => {});
  assertEquals(out.link, { ref: "P1", tipo: "troca" }); assertEquals(out.handoff, null);
  assertFalse(out.text.includes(LATE_FEE_MARKER)); assert(out.text.includes("{{link}}"));
  const logged = out.actions.find((a) => a.acao === "prazo_pela_data_do_pedido_da_cliente");
  assertEquals((logged?.resultado as { data: string }).data, "2026-12-10T16:47:00.000Z");
});

Deno.test("(b) primeiro pedido no 9º dia → oferta de troca com frete de R$ 30", async () => {
  const late = [m("cliente", "quero trocar, ficou pequeno", "2026-12-19T10:00:00Z")];
  const raw = await withRequestDate(toRaw("needs_human", "fora_do_prazo_14d"), {
    loadMessages: async () => late, until: Date.parse("2026-12-30T12:00:00Z"),
    recheck: async (at) => toRaw("paid_shipping", "troca_frete_cliente", at),
  });
  assertEquals(raw.requested_at, "2026-12-19T10:00:00.000Z");
  const e: El = { elegivel: raw.eligible, motivo: raw.reason, prazo_ate: null, taxa: 30, pedido_da_cliente_em: raw.requested_at };
  const out = await runAgent(cfg, "x", "", "Ana", triage(), late, deps(e, { now: Date.parse("2026-12-30T12:00:00Z") }), () => {});
  assertEquals(out.link, null); assertEquals(out.handoff, null);
  assert(out.text.includes(LATE_FEE_MARKER)); assert(out.text.includes("R$ 30,00"));
});

Deno.test("sem pedido anterior, falha na leitura ou conferência recusada: mantém o resultado original", async () => {
  const first = toRaw("paid_shipping", "troca_frete_cliente");
  assertEquals(await withRequestDate(first, { loadMessages: async () => [], recheck: async () => { throw new Error("não devia chamar"); } }), first);
  assertEquals(await withRequestDate(first, { loadMessages: async () => { throw new Error("fora do ar"); }, recheck: async () => null }), first);
  assertEquals(await withRequestDate(first, { loadMessages: async () => klautau, recheck: async () => null }), first);
  const ok = toRaw("eligible", "dentro_do_prazo");
  assertEquals(await withRequestDate(ok, { loadMessages: async () => { throw new Error("não devia ler"); }, recheck: async () => null }), ok);
});

const three = [item(1, "Tênis Nike Air Force", "40"), item(2, "Sandália Anabela Caramelo", "37"), item(3, "Bota Coturno Preta", "38")];
const eligible: El = { elegivel: "eligible", motivo: "dentro_do_prazo", prazo_ate: "2026-12-17" };

Deno.test("(c) pedido de 3 itens sem item dito → pergunta só qual item; respondeu → link", async () => {
  const conv = [m("cliente", "quero trocar", "2026-12-12T12:00:00Z")];
  const d = (extra: Partial<AgentDeps> = {}) => deps(eligible, { orders: [order(three)], now: Date.parse("2026-12-12T12:01:00Z"), ...extra });
  const q = await runAgent(cfg, "x", "", "Ana", triage(), conv, d(), () => {});
  assertEquals(q.link, null); assertEquals(q.handoff, null); assert(q.text.includes(WHICH_ITEM_MARK));
  assert(q.text.includes("Sandália Anabela Caramelo (37)")); assertEquals(q.returnFlowPendingLink, "troca");
  const conv2 = [...conv, m("loja", q.text, "2026-12-12T12:01:00Z"), m("cliente", "a segunda", "2026-12-12T12:05:00Z")];
  const a = await runAgent(cfg, "x", "", "Ana", triage("nada"), conv2,
    d({ now: Date.parse("2026-12-12T12:06:00Z"), returnFlow: { state: q.returnFlowState!, reason: null, pendingLink: "troca" } }), () => {});
  assertEquals(a.link, { ref: "P1", tipo: "troca" }); assertEquals(a.handoff, null); assertFalse(a.text.includes(WHICH_ITEM_MARK));
});

Deno.test("3 itens e a cliente já disse qual (ou só um item): link direto, sem pergunta", async () => {
  const said = await runAgent(cfg, "x", "", "Ana", triage(), [m("cliente", "quero trocar a sandália, ficou apertada", "2026-12-12T12:00:00Z")],
    deps(eligible, { orders: [order(three)], now: Date.parse("2026-12-12T12:01:00Z") }), () => {});
  assertEquals(said.link?.tipo, "troca");
  const one = await runAgent(cfg, "x", "", "Ana", triage(), [m("cliente", "quero trocar", "2026-12-12T12:00:00Z")], deps(eligible, { now: Date.parse("2026-12-12T12:01:00Z") }), () => {});
  assertEquals(one.link?.tipo, "troca");
});

Deno.test("devolução dentro do prazo: link primeiro, motivo e oferta de troca depois, sem repetir o link", async () => {
  const conv = [m("cliente", "quero devolver", "2026-12-12T12:00:00Z")];
  const d = (extra: Partial<AgentDeps> = {}) => deps(eligible, { now: Date.parse("2026-12-12T12:01:00Z"), ...extra });
  const first = await runAgent(cfg, "x", "", "Ana", triage("devolucao"), conv, d(), () => {});
  assertEquals(first.link, { ref: "P1", tipo: "devolucao" }); assert(first.text.indexOf("{{link}}") < first.text.indexOf("motivo"));
  assertEquals(first.returnFlowState, "motivo_perguntado");
  const sent = first.text.replace("{{link}}", "https://checkout.bananacalcados.com.br/central/devolucao/tok");
  const conv2 = [...conv, m("loja", sent, "2026-12-12T12:01:00Z"), m("cliente", "ficou grande demais", "2026-12-12T12:05:00Z")];
  const second = await runAgent(cfg, "x", "", "Ana", triage("devolucao"), conv2,
    d({ now: Date.parse("2026-12-12T12:06:00Z"), returnFlow: { state: "motivo_perguntado", reason: null, pendingLink: null } }), () => {});
  assertEquals(second.link, null); assertEquals(second.returnFlowState, "troca_oferecida"); assert(second.exchangeOffered);
});

Deno.test("devolução fora do prazo continua indo para a equipe, sem link", async () => {
  const out = await runAgent(cfg, "x", "", "Ana", triage("devolucao"), [m("cliente", "quero devolver", "2026-12-12T12:00:00Z")],
    deps({ elegivel: "needs_human", motivo: "fora_do_prazo", prazo_ate: null }, { now: Date.parse("2026-12-12T12:01:00Z") }), () => {});
  assertEquals(out.link, null); assert(out.handoff);
});
