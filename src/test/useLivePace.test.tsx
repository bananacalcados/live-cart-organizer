import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLivePace } from "@/hooks/useLivePace";

const rpc = vi.fn();
const upsert = vi.fn(async (..._args: unknown[]) => ({ error: null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  rpc: (...args: unknown[]) => rpc(...args),
  from: () => ({ upsert: (...args: unknown[]) => upsert(...args) }),
  auth: { getUser: async () => ({ data: { user: { email: "jessica@loja" } } }) },
} }));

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

  it("comentário e carrinho da mesma cliente contam um pedido só", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-3 * MIN) : { data: true }));
    const { result, rerender } = renderHook(({ comments, orders }) => useLivePace("e1", comments, orders), {
      initialProps: { comments: [] as { comment_text: string; created_at: string; username?: string }[], orders: [] as { id: string; products: any[]; created_at: string; handle?: string }[] },
    });
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status).not.toBeNull());
    rerender({ comments: [{ comment_text: "T280 36", created_at: iso(1000), username: "@Ana" }], orders: [{ id: "o1", products: [{ id: "x", erp_master_id: "m1" }], created_at: iso(2000), handle: "ana" }] });
    expect(result.current.status?.orders).toBe(1);
  });

  it("produto sem numeração: comentário só com o código apaga o aviso", async () => {
    const bag = syncResult(-7 * MIN, [], "T280");
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? { data: { ...bag.data, model: { ...bag.data.model, sized: false } } } : { data: true }));
    const { result, rerender } = renderHook(({ comments }) => useLivePace("e1", comments, []), { initialProps: { comments: [] as { comment_text: string; created_at: string }[] } });
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status?.level).toBe("vermelho"));
    rerender({ comments: [{ comment_text: "t281 7898", created_at: iso(1000) }] });
    expect(result.current.status).toMatchObject({ level: "none", orders: 1 });
  });

  it("marcação errada: esconde o amarelo/vermelho, registra o aviso uma vez e o botão marca pelo caminho manual de sempre", async () => {
    const mismatch = { master_id: "m9", name: "Samba Liso", code: "T233", count: 2, last_at: iso(-30_000), expires_at: iso(2 * MIN), can_mark: true, marked_name: "Tênis 530" };
    let wrong = true;
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? { data: { ...syncResult(-7 * MIN).data, mismatch: wrong ? mismatch : null } } : { data: true }));
    const { result } = renderHook(() => useLivePace("e1", [], []));
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.mismatch?.code).toBe("T233"));
    expect(result.current.status).toMatchObject({ level: "none", message: null }); // 7 min sem pedido, mas o marcado está errado
    await waitFor(() => expect(rpc.mock.calls.filter(([name]) => name === "live_pace_mismatch_alert")).toHaveLength(1));
    expect(rpc.mock.calls.find(([name]) => name === "live_pace_mismatch_alert")?.[1]).toEqual({ p_event_id: "e1", p_code: "T233", p_count: 2 });
    expect(rpc.mock.calls.some(([name]) => name === "live_pace_alert")).toBe(false);

    wrong = false;
    let error: string | null = "x";
    await act(async () => { error = await result.current.markOnAir("T233"); });
    expect(error).toBeNull();
    expect(upsert).toHaveBeenCalledWith({ event_id: "e1", code: "T233" }, { onConflict: "event_id,code", ignoreDuplicates: true });
    expect(rpc).toHaveBeenCalledWith("set_live_shown_product", { p_event_id: "e1", p_code: "T233", p_shown_by: "jessica@loja", p_source: "manual" });
    expect(result.current.mismatch).toBeNull();
    expect(result.current.reloadKey).toBe(1);
  });

  it("pedido de outro produto confere a marcação uma vez (por evento, sem repetir por tempo)", async () => {
    rpc.mockImplementation(async (name: string) => (name === "live_pace_sync" ? syncResult(-1 * MIN) : { data: true }));
    const { result, rerender } = renderHook(({ comments }) => useLivePace("e1", comments, []), { initialProps: { comments: [] as { comment_text: string; created_at: string }[] } });
    act(() => result.current.onCurrentChange("T280"));
    await waitFor(() => expect(result.current.status).not.toBeNull());
    rerender({ comments: [{ comment_text: "mostra o samba", created_at: iso(500) }, { comment_text: "T280 36", created_at: iso(600) }] });
    await new Promise((r) => setTimeout(r, 3300));
    expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(1); // comentário comum e código do modelo no ar não consultam
    rerender({ comments: [{ comment_text: "S100 36", created_at: iso(900) }, { comment_text: "S101 37", created_at: iso(950) }] });
    await waitFor(() => expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(2), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(rpc.mock.calls.filter(([name]) => name === "live_pace_sync")).toHaveLength(2);
  }, 15000);
});
