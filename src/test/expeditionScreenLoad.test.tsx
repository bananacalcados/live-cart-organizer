import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/** A tela da Expedição inteira, com um servidor de mentira que recusa consultas com mais de 600 ids no endereço. */
const h = vi.hoisted(() => ({ sales: [] as any[], failItemsFor: "", failLocks: false, productIds: [] as string[] }));
vi.mock("@/integrations/supabase/client", () => {
  const answer = async (st: any) => {
    const ids: string[] = (Object.values(st.ins)[0] as string[]) || st.overlaps;
    if (ids.length > 600) return { data: null, error: { message: "Bad Request" } };
    if (st.table === "pos_sales") {
      let rows = h.sales.filter((s) => (!st.eqs.expedition_stage || s.expedition_stage === st.eqs.expedition_stage) && (!st.ins.id || st.ins.id.includes(s.id)));
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1); else if (st.limit != null) rows = rows.slice(0, st.limit);
      return { data: rows, error: null };
    }
    if (st.table === "pos_sale_items") {
      if (h.failItemsFor && st.ins.sale_id?.includes(h.failItemsFor)) return { data: null, error: { message: "falha simulada" } };
      return { data: (st.ins.sale_id || []).map((id: string) => ({ id: `i-${id}`, sale_id: id, product_name: "Tênis Branco", sku: "SKU-1", quantity: 1, expedition_completed_qty: 1 })), error: null };
    }
    if (st.table === "trocas_devolucoes" && h.failLocks) return { data: null, error: { message: "falha simulada" } };
    return { data: st.single ? null : [], error: null, count: 0 };
  };
  const from = (table: string) => {
    const st: any = { table, ins: {}, eqs: {}, range: null, limit: null, overlaps: [], single: false };
    const b: any = new Proxy({}, { get: (_t, m: string) => {
      if (m === "then") return (ok: any, bad: any) => answer(st).then(ok, bad);
      if (m === "in") return (col: string, vals: string[]) => { st.ins[col] = vals; return b; };
      if (m === "eq") return (col: string, v: string) => { st.eqs[col] = v; return b; };
      if (m === "overlaps") return (_c: string, vals: string[]) => { st.overlaps = vals; return b; };
      if (m === "limit") return (n: number) => { st.limit = n; return b; };
      if (m === "range") return (a: number, z: number) => { st.range = [a, z]; return b; };
      if (m === "maybeSingle" || m === "single") return () => { st.single = true; return b; };
      return () => b;
    } });
    return b;
  };
  const rpc = (name: string, args: any) => ({ then: (ok: any, bad: any) => (async () => {
    if (name === "exchange_reverse_states" && h.failLocks) return { data: null, error: { message: "falha simulada" } };
    if (name === "pos_expedition_stage_counts") return { data: [{ stage: "concluido", total: h.sales.length }], error: null };
    if (name === "expedition_concluded_product_search") return { data: h.productIds.slice(args.p_offset, args.p_offset + args.p_limit).map((sale_id) => ({ sale_id })), error: null };
    return { data: [], error: null };
  })().then(ok, bad) });
  const channel: any = new Proxy({}, { get: (_t, m: string) => (m === "then" ? undefined : () => channel) });
  return { supabase: { from, rpc, channel: () => channel, removeChannel: () => undefined,
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }) },
    functions: { invoke: async () => ({ data: null, error: null }) } } };
});

import { POSExpedition } from "@/components/pos/expedition/POSExpedition";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const makeSales = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: id(i), store_id: "s1", created_at: new Date(2026, 11, 18, 12, 0, 0, 0).toISOString().replace("00.000Z", `${String(59 - (i % 60)).padStart(2, "0")}.000Z`), status: "paid", sale_type: "online",
  expedition_stage: "concluido", total: 409.99, customer_name: `Cliente ${i}`, customer_phone: `33999${String(i).padStart(6, "0")}`, payment_details: {}, source_order_id: null,
  expedition_finished_at: "2026-12-18T15:25:00.000Z", tracking_code: `888${String(i).padStart(12, "0")}`, shipping_carrier: "J&T",
}));
const open = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><POSExpedition storeId="s1" storeName="Pérola" /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Conclu[ií]do/i }));
};

beforeEach(() => { h.failItemsFor = ""; h.failLocks = false; h.productIds = []; h.sales = makeSales(850); });

describe("Expedição (tela): Concluídos com 850 pedidos", () => {
  it("mostra os itens, 200 por vez, e 'Carregar mais' traz os próximos", async () => {
    await open();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("200 concluído(s) carregado(s) — há mais no período"), { timeout: 30_000 });
    expect(screen.queryByText("0 item(ns)")).toBeNull();
    expect(screen.getAllByText("1 item(ns)").length).toBeGreaterThan(0);
    expect(screen.getByPlaceholderText("Cliente, telefone ou rastreio")).toBeTruthy();
    expect(screen.getByPlaceholderText("Produto / SKU")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais 200" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("400 concluído(s) carregado(s)"), { timeout: 30_000 });
    expect(screen.queryByText("0 item(ns)")).toBeNull();
  }, 90_000);

  it("falha de um bloco de itens e da trava de troca: aviso e EXCLUIR travado, nunca zero", async () => {
    h.sales = makeSales(120); h.failItemsFor = id(110); h.failLocks = true;
    await open();
    const alert = await screen.findByText(/Não carregou: itens de alguns pedidos, trava de produto de troca/, {}, { timeout: 30_000 });
    expect(alert.textContent).toContain("EXCLUIR fica travado");
    expect(screen.queryByText("0 item(ns)")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Itens não carregados — tentar de novo" }).length).toBeGreaterThan(0);
    h.failItemsFor = ""; h.failLocks = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByText(/Não carregou:/)).toBeNull(), { timeout: 30_000 });
    expect(screen.queryByRole("button", { name: "Itens não carregados — tentar de novo" })).toBeNull();
  }, 90_000);

  it("produto digitado sem resultado orienta a usar o campo de cliente", async () => {
    h.sales = makeSales(30);
    await open();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("30 concluído(s) carregado(s) — fim da lista do período"), { timeout: 30_000 });
    fireEvent.change(screen.getByPlaceholderText("Produto / SKU"), { target: { value: "maria" } });
    expect(await screen.findByText("Nenhum produto com esse nome — para buscar cliente use o campo ao lado", {}, { timeout: 30_000 })).toBeTruthy();
  }, 90_000);
});
