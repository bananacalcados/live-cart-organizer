import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLivePace } from "@/hooks/useLivePace";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const MIN = 60_000;
const syncResult = (started: number, signals: string[] = [], code = "T280") => ({
  data: {
    now: iso(0), config: {}, current_code: code,
    session: { id: "s1", master_id: "m1", started_at: iso(started), codes: [code], alerts: [] },
    model: { master_id: "m1", name: "Tênis 530", shopify_product_id: "111", codes: [{ code: "T280", color: "Verde", sizes: [] }, { code: "T281", color: "Branco", sizes: [] }] },
    signals: signals.map((at) => ({ at, kind: "comentario" })),
  },
});

describe("relógio por modelo no painel da apresentadora", () => {
  beforeEach(() => rpc.mockReset());

  it("uma leitura por marcação; repetir a mesma cor não consulta de novo", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-7 * MIN) : { data: true }));
    const { result } = renderHook(() => useLivePace("e1", [], []));
    act(() => result.current.onCurrentChange("T280"));
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status?.level).toBe("vermelho"));
    expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(1);
    // aviso registrado uma vez
    await waitFor(() => expect(rpc.mock.calls.filter(([name]) => name === "live_pace_alert")).toHaveLength(1));
    expect(rpc.mock.calls.find(([name]) => name === "live_pace_alert")?.[1]).toMatchObject({ p_session_id: "s1", p_level: "vermelho", p_kind: "sem_pedido", p_ref: "" });
    act(() => result.current.onCurrentChange("T281")); // outra cor: nova leitura leve
    await waitFor(() => expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(2));
  });

  it("comentário com código + número que chega pelo tempo real apaga o aviso sem nova consulta", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-7 * MIN) : { data: true }));
    const { result, rerender } = renderHook(({ comments, orders }) => useLivePace("e1", comments, orders), {
      initialProps: { comments: [] as { comment_text: string; created_at: string }[], orders: [] as { id: string; products: any[]; created_at: string }[] },
    });
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status?.level).toBe("vermelho"));
    rerender({ comments: [{ comment_text: "que lindo", created_at: iso(1000) }], orders: [] });
    expect(result.current.status?.level).toBe("vermelho"); // comentário comum não conta
    rerender({ comments: [{ comment_text: "que lindo", created_at: iso(1000) }, { comment_text: "quero t281 36", created_at: iso(2000) }], orders: [] });
    expect(result.current.status).toMatchObject({ level: "none", orders: 1 });
    expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(1);
  });

  it("pedido criado com item do modelo também conta; pedido de outro produto não", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-5 * MIN) : { data: true }));
    const { result, rerender } = renderHook(({ orders }) => useLivePace("e1", [], orders), { initialProps: { orders: [] as { id: string; products: any[]; created_at: string }[] } });
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status?.level).toBe("amarelo"));
    rerender({ orders: [{ id: "o1", products: [{ id: "x", erp_master_id: "outro" }], created_at: iso(1000) }] });
    expect(result.current.status?.level).toBe("amarelo");
    rerender({ orders: [{ id: "o2", products: [{ id: "x", erp_master_id: "m1" }], created_at: iso(2000) }] });
    expect(result.current.status).toMatchObject({ level: "none", orders: 1 });
  });

  it("pedidos anteriores vindos da leitura inicial contam para 'parou de pedir'", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-20 * MIN, [iso(-11 * MIN)]) : { data: true }));
    const { result } = renderHook(() => useLivePace("e1", [], []));
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status).toMatchObject({ level: "vermelho", kind: "parou", orders: 1 }));
    expect(result.current.status?.message).toBe("Último pedido do Tênis 530 foi há 11 min. Troque de produto.");
  });
});
