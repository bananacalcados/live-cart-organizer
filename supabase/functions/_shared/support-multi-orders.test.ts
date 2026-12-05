import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { finalDecision, runAgent, type Triage } from "./support-ai.ts";
const cfg = { apiKey: "x", baseURL: "http://127.0.0.1:1", timeoutMs: 10 };
const now = Date.parse("2026-11-17T18:00:00Z");
const tri = (categoria: any): Triage => ({ categoria, confianca: 0.99, justificativa: "j", motivo_tamanho: false, facts: { selected_ref: null } as any });
const o = (ref: string, produto: string, data = "2026-11-14", entregue_em: string | null = null) => ({ ref, data, canal: "online" as const, status: "paid", entregue_em, itens: [{ item: "I1", produto, tamanho: "36", quantidade: 1 }] });
const T = "https://checkout.bananacalcados.com.br/rastreio/";
const conv = [{ from: "cliente" as const, text: "manda o código de rastreio por favor", at: "2026-11-17T04:17:00Z" }];
const base = (orders: any[], track: Record<string, any>, elig: Record<string, string> = {}) => ({
  orders, now, offersAlreadyMade: 0, maxOffers: 1, sizesInStock: async () => ({ tamanhos: [] }),
  checkEligibility: async (r: string) => ({ elegivel: elig[r] ?? "eligible", motivo: "x", prazo_ate: null }),
  tracking: async (r: string) => track[r] ?? null,
});
const sent = (code: string) => ({ url: T + code, etapa: "enviado", enviado_em: "2026-11-15", entregue_em: null, ocorrencia: false, dias_desde_envio: 2 });
const sep = { url: null, etapa: "em_separacao", enviado_em: null, entregue_em: null, ocorrencia: false, dias_desde_envio: null };

Deno.test("rastreio com 3 pedidos: responde cada um, junta os do mesmo código, sem escalar", async () => {
  const orders = [o("P1", "Tênis Nike Air"), o("P2", "Sandália Bege"), o("P3", "Bota Preta")];
  const out = await runAgent(cfg, "x", "", "Ana", tri("rastreio"), conv, base(orders, { P1: sent("BC1"), P2: sent("BC1"), P3: sep }) as any, () => {});
  assertEquals(out.handoff, null);
  assertEquals(finalDecision(out, orders as any), { decision: "conversa", reason: "rastreio_varios_pedidos" });
  assertStringIncludes(out.text, "Tênis Nike Air e Sandália Bege (foram juntos): enviado. Acompanhe: " + T + "BC1");
  assertStringIncludes(out.text, "Bota Preta: em separação.");
  assertEquals(out.text.split(T + "BC1").length, 2);
});
Deno.test("rastreio: mais de 4 pedidos recentes escala; entregue há mais de 7 dias não conta", async () => {
  const five = ["P1", "P2", "P3", "P4", "P5"].map((r) => o(r, "X"));
  const a = await runAgent(cfg, "x", "", null, tri("rastreio"), conv, base(five, {}) as any, () => {});
  assertEquals(a.handoff?.motivo, "varios_pedidos_mais_de_4");
  const old = [o("P1", "A", "2026-11-01", "2026-11-05"), o("P2", "B", "2026-10-01")];
  const b = await runAgent(cfg, "x", "", null, tri("rastreio"), conv, base(old, {}) as any, () => {});
  assertEquals(b.handoff?.motivo, "pedido_nao_localizado");
});
Deno.test("troca com vários pedidos: pergunta qual produto, sem link", async () => {
  const orders = [o("P1", "Tênis A"), o("P2", "Tênis B"), o("P3", "Tênis C")];
  const out = await runAgent(cfg, "x", "", "Ana", tri("troca"), [{ from: "cliente", text: "quero trocar", at: "2026-11-17T10:00:00Z" }], base(orders, {}, { P3: "ineligible" }) as any, () => {});
  assertEquals(out.link, null); assertEquals(out.handoff, null);
  assertStringIncludes(out.text, "qual destes produtos você quer trocar?");
  assert(out.text.includes("Tênis A") && out.text.includes("Tênis B") && !out.text.includes("Tênis C"));
  assertEquals(finalDecision(out, orders as any).reason, "perguntou_qual_produto");
});

const asked = (txt: string, at: string) => ({ from: "loja" as const, text: txt, at });
const keyOf = (m: Record<string, string>) => (r: string) => m[r] ?? null;
Deno.test("'Todos' depois da lista de 4 do mesmo pacote: um link agrupado, sem repetir a pergunta", async () => {
  const orders = [o("P1", "Tenis New Balance Luxo 530", "2026-11-16"), o("P2", "Tenis New Balance 9060 Beatriz", "2026-11-16"), o("P3", "Tenis Adidas Samba Com Renda", "2026-11-16"), o("P4", "Tenis New Balance Luxo 530", "2026-11-16")];
  const conv2 = [
    { from: "cliente" as const, text: "quero devolver", at: "2026-12-01T18:29:00Z" },
    asked("Hayslana, qual destes produtos você quer devolver?\n• ...", "2026-12-01T18:29:30Z"),
    { from: "cliente" as const, text: "Todos 🥺", at: "2026-12-01T18:30:00Z" },
    { from: "cliente" as const, text: "Vocês não vão me responder nada?", at: "2026-12-02T17:36:00Z" },
  ];
  const deps = { ...base(orders, {}), now: Date.parse("2026-12-02T18:00:00Z"), shipmentKey: keyOf({ P1: "g:1", P2: "g:1", P3: "g:1", P4: "g:1" }) };
  const out = await runAgent(cfg, "x", "", "Hayslana", tri("devolucao"), conv2, deps as any, () => {});
  assertEquals(out.handoff, null);
  assertEquals(out.linkGroups, [{ refs: ["P1", "P2", "P3", "P4"], tipo: "devolucao" }]);
  assertEquals(finalDecision(out, orders as any), { decision: "enviar_link", reason: "link_agrupado_envio" });
  assertStringIncludes(out.text, "{{link1}}");
  assert(!out.text.includes("qual destes produtos"));
});
Deno.test("2 pedidos de envios diferentes: 2 links, um por envio", async () => {
  const orders = [o("P1", "Tênis Nike Air"), o("P2", "Sandália Bege")];
  const conv2 = [asked("Ana, qual destes produtos você quer devolver?", "2026-11-17T10:00:00Z"), { from: "cliente" as const, text: "os dois", at: "2026-11-17T10:01:00Z" }];
  const out = await runAgent(cfg, "x", "", "Ana", tri("devolucao"), conv2, { ...base(orders, {}), shipmentKey: keyOf({ P1: "g:1", P2: "g:2" }) } as any, () => {});
  assertEquals(out.linkGroups?.map((g) => g.refs), [["P1"], ["P2"]]);
  assertEquals(finalDecision(out, orders as any).reason, "links_por_envio");
  assert(out.text.includes("{{link1}}") && out.text.includes("{{link2}}"));
});
Deno.test("citando dois produtos pelo nome seleciona só esses", async () => {
  const orders = [o("P1", "Tênis Nike Air"), o("P2", "Sandália Bege"), o("P3", "Bota Preta")];
  const conv2 = [asked("qual destes produtos você quer devolver?", "2026-11-17T10:00:00Z"), { from: "cliente" as const, text: "a sandália e a bota preta", at: "2026-11-17T10:01:00Z" }];
  const out = await runAgent(cfg, "x", "", null, tri("devolucao"), conv2, { ...base(orders, {}), shipmentKey: keyOf({ P2: "g:1", P3: "g:1" }) } as any, () => {});
  assertEquals(out.linkGroups, [{ refs: ["P2", "P3"], tipo: "devolucao" }]);
});
Deno.test("resposta que não dá para entender depois da pergunta: equipe, nunca a mesma pergunta de novo", async () => {
  const orders = [o("P1", "Tênis A"), o("P2", "Tênis B"), o("P3", "Tênis C"), o("P4", "Tênis D")];
  const conv2 = [asked("qual destes produtos você quer devolver?", "2026-11-17T10:00:00Z"), { from: "cliente" as const, text: "Oi", at: "2026-11-17T10:01:00Z" }];
  const out = await runAgent(cfg, "x", "", null, tri("devolucao"), conv2, base(orders, {}) as any, () => {});
  assertEquals(out.handoff?.motivo, "selecao_produto_nao_entendida");
  assert(!out.text.includes("qual destes produtos"));
  const two = await runAgent(cfg, "x", "", null, tri("devolucao"), [conv2[0], { from: "cliente" as const, text: "os dois", at: "2026-11-17T10:01:00Z" }], base(orders, {}) as any, () => {});
  assertEquals(two.handoff?.motivo, "selecao_produto_nao_entendida");
});

Deno.test("um pedido não recebido com 2 pedidos e 1 rastreio: responde o link e escala expedição", async () => {
  const orders = [o("P1", "Tênis A", "2026-11-18", "2026-11-27"), o("P2", "Tênis B", "2026-11-18", "2026-11-27")];
  const delivered = { url: T + "BC6WUZDL", etapa: "entregue", enviado_em: "2026-11-18", entregue_em: "2026-11-27", ocorrencia: false, dias_desde_envio: 17 };
  const deps = { ...base(orders, { P1: delivered, P2: delivered }), now: Date.parse("2026-12-05T17:39:43Z") };
  const current = [{ from: "cliente" as const, text: "Boa tarde, o meu segundo tênis não chegou", at: "2026-12-05T17:39:43Z" }];
  const out = await runAgent(cfg, "x", "", "Sandra", tri("rastreio"), current, deps as any, () => {});
  assertEquals(out.handoff?.motivo, "possivel_erro_expedicao: 2 pedidos, 1 rastreio");
  assertStringIncludes(out.text, T + "BC6WUZDL");
  assertEquals(finalDecision(out, orders as any), { decision: "conversa", reason: "possivel_erro_expedicao: 2 pedidos, 1 rastreio" });
});
