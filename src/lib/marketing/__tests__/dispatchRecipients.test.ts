import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { fetchAllDispatchRecipients, fetchDispatchesBySuffix } from "../dispatchRecipients";

const row = (i: number) => ({
  id: `id-${String(i).padStart(5, "0")}`, dispatch_id: "d", phone: `55${i}`, recipient_name: null,
  status: "sent", message_wamid: null, created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`, sent_at: null, last_error: null,
});

/** Servidor falso: junta as duas partes já ordenadas e devolve por cursor. */
function fakeServer(all: ReturnType<typeof row>[]) {
  const calls: Record<string, unknown>[] = [];
  const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
    calls.push(args);
    const start = args.p_after_id ? all.findIndex((r) => r.id === args.p_after_id) + 1 : 0;
    return { data: all.slice(start, start + (args.p_limit as number)), error: null };
  });
  return { rpc, calls };
}

describe("fetchAllDispatchRecipients", () => {
  it("lê um disparo dividido em várias páginas sem repetir nem perder linha", async () => {
    const all = Array.from({ length: 2300 }, (_, i) => row(i));
    const s = fakeServer(all);
    const got = await fetchAllDispatchRecipients("d", { client: s });
    expect(got).toHaveLength(2300);
    expect(new Set(got.map((r) => r.id)).size).toBe(2300);
    expect(s.rpc).toHaveBeenCalledTimes(3);
    expect(s.calls[0]).toMatchObject({ p_after_created_at: null, p_after_id: null });
    expect(s.calls[1]).toMatchObject({ p_after_created_at: all[999].created_at, p_after_id: all[999].id });
  });

  it("para no limite pedido e repassa o filtro de status", async () => {
    const s = fakeServer(Array.from({ length: 2300 }, (_, i) => row(i)));
    const got = await fetchAllDispatchRecipients("d", { client: s, max: 1000, statuses: ["sent"] });
    expect(got).toHaveLength(1000);
    expect(s.rpc).toHaveBeenCalledTimes(1);
    expect(s.calls[0]).toMatchObject({ p_statuses: ["sent"] });
  });

  it("falha em voz alta quando o servidor recusa, em vez de mostrar disparo vazio", async () => {
    const client = { rpc: async () => ({ data: null, error: { message: "forbidden" } }) };
    await expect(fetchAllDispatchRecipients("d", { client })).rejects.toThrow("forbidden");
  });
});

describe("fetchDispatchesBySuffix", () => {
  it("avança o deslocamento pelas linhas recebidas até a página curta", async () => {
    const offsets: number[] = [];
    const client = {
      rpc: async (_f: string, a: Record<string, unknown>) => {
        offsets.push(a.p_offset as number);
        const n = a.p_offset === 0 ? 1000 : 12;
        return { data: Array.from({ length: n }, () => ({ dispatch_id: "d", status: "read", created_at: "2026-01-01T00:00:00Z" })), error: null };
      },
    };
    expect(await fetchDispatchesBySuffix("99887766", client)).toHaveLength(1012);
    expect(offsets).toEqual([0, 1000]);
  });
});
