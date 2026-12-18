import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * Expedição: leituras por lista de pedidos em blocos.
 * O servidor de mentira recusa ("Bad Request") qualquer consulta com mais de 600 ids no endereço,
 * que é o que acontecia com "todas as lojas" e deixava os cartões com 0 item.
 */
type Call = { table: string; ins: Record<string, string[]>; range: [number, number] | null; limit: number | null; ors: string[]; overlaps: string[] };
const h = vi.hoisted(() => ({
  sales: [] as any[], calls: [] as any[], rpcCalls: [] as { name: string; args: any }[],
  failItemsFor: "" as string, failTables: new Set<string>(), failRpc: new Set<string>(),
  running: 0, maxRunning: 0, lockFor: "" as string, productIds: [] as string[],
}));
vi.mock("@/integrations/supabase/client", () => {
  const answer = async (st: Call) => {
    h.running++; h.maxRunning = Math.max(h.maxRunning, h.running);
    await Promise.resolve(); h.running--;
    const ids = Object.values(st.ins)[0] || st.overlaps;
    if (ids.length > 600) return { data: null, error: { message: "Bad Request" } };
    if (h.failTables.has(st.table)) return { data: null, error: { message: "falha simulada" } };
    if (st.table === "pos_sales") {
      let rows = st.ins.id ? h.sales.filter((s) => st.ins.id.includes(s.id)) : h.sales;
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1); else if (st.limit != null) rows = rows.slice(0, st.limit);
      return { data: rows, error: null };
    }
    if (st.table === "pos_sale_items") {
      if (h.failItemsFor && st.ins.sale_id.includes(h.failItemsFor)) return { data: null, error: { message: "falha simulada" } };
      return { data: st.ins.sale_id.map((id) => ({ id: `i-${id}`, sale_id: id, product_name: "Tênis", quantity: 1, expedition_conference_qty: 1 })), error: null };
    }
    if (st.table === "trocas_devolucoes") return { data: st.ins.pedido_novo_id.includes(h.lockFor) ? [{ pedido_novo_id: h.lockFor, codigo_devolucao: "TD-9", status: "aguardando_retorno", modo_expedicao: "aguarda_retorno" }] : [], error: null };
    return { data: [], error: null };
  };
  const from = (table: string) => {
    const st: Call = { table, ins: {}, range: null, limit: null, ors: [], overlaps: [] };
    h.calls.push(st);
    const b: any = {};
    for (const m of ["select", "order", "eq", "neq", "gte", "lte", "not", "is", "like", "contains"]) b[m] = () => b;
    b.or = (v: string) => { st.ors.push(v); return b; };
    b.in = (col: string, vals: string[]) => { st.ins[col] = vals; return b; };
    b.overlaps = (_c: string, vals: string[]) => { st.overlaps = vals; return b; };
    b.limit = (n: number) => { st.limit = n; return b; };
    b.range = (a: number, z: number) => { st.range = [a, z]; return b; };
    b.then = (ok: any, bad: any) => answer(st).then(ok, bad);
    return b;
  };
  const rpc = (name: string, args: any) => {
    h.rpcCalls.push({ name, args });
    const run = async () => {
      if (h.failRpc.has(name)) return { data: null, error: { message: "falha simulada" } };
      if (name === "expedition_concluded_product_search") return { data: h.productIds.slice(args.p_offset, args.p_offset + args.p_limit).map((sale_id) => ({ sale_id })), error: null };
      if (name === "exchange_reverse_states") return { data: (args.p_replacement_sale_ids || []).includes(h.lockFor) ? [{ td_id: "td1", pedido_novo_id: h.lockFor, codigo_devolucao: "TD-9", status: "aguardando_retorno", modo_expedicao: "aguarda_retorno" }] : [], error: null };
      return { data: [], error: null };
    };
    return { then: (ok: any, bad: any) => run().then(ok, bad) };
  };
  return { supabase: { from, rpc } };
});

import { CONCLUDED_PAGE, fetchConcludedPage, fetchExpeditionOrders } from "@/lib/pos/expedition";
import { loadCardExtras } from "@/lib/pos/expeditionExtras";
import { readInChunks } from "@/lib/pos/chunkedRead";
import { ItemsCount, LoadGapsBanner, emptyListMessage, loadGapLabels } from "@/components/pos/expedition/ExpLoadGaps";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const makeSales = (n: number, stage: string) => Array.from({ length: n }, (_, i) => ({
  id: id(i), store_id: "s1", created_at: new Date(2026, 11, 18, 12, 0, i).toISOString(), status: "paid", sale_type: "online",
  expedition_stage: stage, total: 409.99, customer_name: `Cliente ${i}`, payment_details: {}, source_order_id: null,
}));
const itemCalls = () => h.calls.filter((c: Call) => c.table === "pos_sale_items");

beforeEach(() => {
  h.calls.length = 0; h.rpcCalls.length = 0; h.failItemsFor = ""; h.failTables.clear(); h.failRpc.clear();
  h.running = 0; h.maxRunning = 0; h.lockFor = ""; h.productIds = [];
});

describe("Expedição: itens em blocos", () => {
  it("800 pedidos com todas as lojas: todos os cartões recebem os itens, em blocos de 100", async () => {
    h.sales = makeSales(850, "novo");
    const orders = await fetchExpeditionOrders("all", "novo");
    expect(orders).toHaveLength(800);
    expect(orders.every((o) => o.items.length === 1 && !o.load_gaps)).toBe(true);
    expect(itemCalls()).toHaveLength(8);
    expect(itemCalls().every((c: Call) => c.ins.sale_id.length <= 100)).toBe(true);
  });
  it("falha de um bloco: os 100 pedidos dele ficam como 'itens não carregados', nunca com zero silencioso", async () => {
    h.sales = makeSales(850, "novo");
    h.failItemsFor = id(250);
    const orders = await fetchExpeditionOrders("all", "novo");
    const gap = orders.filter((o) => o.load_gaps?.includes("items"));
    expect(gap).toHaveLength(100);
    expect(gap.some((o) => o.id === id(250))).toBe(true);
    expect(orders.filter((o) => !o.load_gaps).every((o) => o.items.length === 1)).toBe(true);
    expect(orders.some((o) => o.items.length === 0 && !o.load_gaps)).toBe(false);
  });
  it("nas etapas por item, pedido com itens não carregados continua na lista", async () => {
    h.sales = makeSales(150, "conferencia");
    h.failItemsFor = id(120);
    const orders = await fetchExpeditionOrders("all", "conferencia");
    expect(orders).toHaveLength(150);
    expect(orders.filter((o) => o.load_gaps?.includes("items"))).toHaveLength(50);
  });
  it("pedido com itens não carregados só aparece na aba da etapa gravada na venda", async () => {
    h.sales = makeSales(150, "separacao");
    h.failItemsFor = id(120);
    const waiting = await fetchExpeditionOrders("all", "aguardando");
    expect(waiting.some((o) => o.load_gaps?.includes("items"))).toBe(false);
    const picking = await fetchExpeditionOrders("all", "separacao");
    expect(picking.filter((o) => o.load_gaps?.includes("items"))).toHaveLength(50);
  });
  it("os blocos vão um de cada vez e a falha de um não derruba os outros", async () => {
    let running = 0, max = 0;
    const r = await readInChunks<{ id: string }>(Array.from({ length: 250 }, (_, i) => String(i)), 100, async (chunk) => {
      running++; max = Math.max(max, running); await Promise.resolve(); running--;
      return chunk.includes("150") ? { data: null, error: { message: "x" } } : { data: chunk.map((c) => ({ id: c })), error: null };
    });
    expect(max).toBe(1); expect(r.rows).toHaveLength(150); expect(r.failedIds).toHaveLength(100);
  });
});

describe("Expedição: Concluídos em páginas de 200 e busca no servidor", () => {
  it("850 concluídos: 200 por página, com 'há mais' até a última", async () => {
    h.sales = makeSales(850, "concluido");
    const first = await fetchConcludedPage("all", undefined, "all", "", { limit: CONCLUDED_PAGE, offset: 0 });
    expect(first.orders).toHaveLength(200); expect(first.hasMore).toBe(true);
    expect(first.orders.every((o) => o.items.length === 1)).toBe(true);
    const last = await fetchConcludedPage("all", undefined, "all", "", { limit: CONCLUDED_PAGE, offset: 800 });
    expect(last.orders).toHaveLength(50); expect(last.hasMore).toBe(false);
    expect(last.orders[0].id).toBe(id(800));
  });
  it("busca por produto acha concluído fora da primeira página, junto com o texto do cliente", async () => {
    h.sales = makeSales(850, "concluido");
    h.productIds = [id(790)];
    const r = await fetchConcludedPage("all", { from: "2026-12-01T03:00:00.000Z" }, "all", "maria", { limit: CONCLUDED_PAGE, offset: 0, product: "tenis branco" });
    expect(r.orders.map((o) => o.id)).toEqual([id(790)]); expect(r.hasMore).toBe(false);
    const call = h.rpcCalls.find((c) => c.name === "expedition_concluded_product_search")!;
    expect(call.args).toMatchObject({ p_store_id: null, p_product: "tenis branco", p_customer: "maria", p_from: "2026-12-01T03:00:00.000Z", p_limit: 200, p_offset: 0 });
  });
  it("busca por cliente procura também pelo rastreio, no servidor", async () => {
    h.sales = makeSales(10, "concluido");
    await fetchConcludedPage("all", undefined, "all", "888031143638628", { limit: CONCLUDED_PAGE, offset: 0 });
    const sale = h.calls.find((c: Call) => c.table === "pos_sales") as Call;
    expect(sale.ors.some((o) => o.includes("tracking_code.ilike.*888031143638628*") && o.includes("customer_phone.ilike"))).toBe(true);
  });
  it("produto sem resultado não consulta pedidos", async () => {
    h.sales = makeSales(10, "concluido");
    const r = await fetchConcludedPage("all", undefined, "all", "", { limit: CONCLUDED_PAGE, offset: 0, product: "maria" });
    expect(r.orders).toEqual([]); expect(h.calls.some((c: Call) => c.table === "pos_sales")).toBe(false);
  });
});

describe("Expedição: complementos dos cartões cobrem a lista inteira", () => {
  const ids = Array.from({ length: 650 }, (_, i) => id(i));
  it("trava de troca do 620º pedido aparece (antes só os 500 primeiros eram olhados)", async () => {
    h.lockFor = id(620);
    const x = await loadCardExtras(ids, "novo");
    expect(x.failed).toEqual([]);
    expect(x.locks[id(620)]).toMatchObject({ code: "TD-9", canConclude: false });
    const freight = h.rpcCalls.filter((c) => c.name === "latest_sale_freight_summaries");
    expect(freight.map((c) => c.args.p_sale_ids.length)).toEqual([200, 200, 200, 50]);
    expect(h.rpcCalls.filter((c) => c.name === "expedition_shipment_packages")).toHaveLength(4);
    expect(h.calls.filter((c: Call) => c.table === "correios_shipments").every((c: Call) => c.overlaps.length <= 100)).toBe(true);
    expect(h.calls.filter((c: Call) => c.table === "correios_shipments")).toHaveLength(7);
  });
  it("leitura da reversa falhou: a trava vem da consulta simples, em blocos", async () => {
    h.lockFor = id(620); h.failRpc.add("exchange_reverse_states");
    const x = await loadCardExtras(ids, "novo");
    expect(x.failed).toEqual([]);
    expect(x.locks[id(620)]?.canConclude).toBe(false);
  });
  it("as duas leituras da trava falharam: avisa, em vez de liberar", async () => {
    h.failRpc.add("exchange_reverse_states"); h.failTables.add("trocas_devolucoes");
    const x = await loadCardExtras(ids, "novo");
    expect(x.failed).toEqual(["locks"]);
  });
  it("cotação, selo, pacotes e nota reduzida com falha são avisados um a um", async () => {
    h.failRpc.add("latest_sale_freight_summaries"); h.failRpc.add("expedition_shipment_packages");
    h.failTables.add("correios_shipments"); h.failTables.add("pos_sale_price_adjustments");
    const x = await loadCardExtras(ids, "novo");
    expect(x.failed).toEqual(["freight", "correios", "packages", "priceAdj"]);
  });
});

describe("Expedição: o que a tela mostra", () => {
  it("cartão com itens não carregados oferece tentar de novo no lugar do zero", () => {
    const retry = vi.fn();
    render(<ItemsCount order={{ items: [], load_gaps: ["items"] }} onRetry={retry} />);
    expect(screen.queryByText("0 item(ns)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Itens não carregados — tentar de novo" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it("cartão carregado mostra a quantidade", () => {
    render(<ItemsCount order={{ items: [{}, {}] }} onRetry={() => undefined} />);
    expect(screen.getByText("2 item(ns)")).toBeTruthy();
  });
  it("faixa de aviso lista o que não carregou e some quando está tudo certo", () => {
    expect(loadGapLabels([{ items: [] }], [])).toEqual([]);
    const retry = vi.fn();
    const { container, rerender } = render(<LoadGapsBanner orders={[{ items: [], load_gaps: ["items"] }]} failed={["locks"]} onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("itens de alguns pedidos, trava de produto de troca");
    expect(screen.getByRole("alert").textContent).toContain("EXCLUIR fica travado");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(<LoadGapsBanner orders={[{ items: [{}] }]} failed={[]} onRetry={retry} />);
    expect(container.textContent).toBe("");
  });
  it("lista vazia diz qual campo procurar", () => {
    expect(emptyListMessage("concluido", "", "maria")).toBe("Nenhum produto com esse nome — para buscar cliente use o campo ao lado");
    expect(emptyListMessage("concluido", "tenis", "")).toContain("para buscar produto use o campo “Produto / SKU”");
    expect(emptyListMessage("novo", "maria", "")).toBe("Nenhum pedido nesta etapa");
  });
});
