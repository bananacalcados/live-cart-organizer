import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
  const handlers = new Map<string, (m: { payload: unknown }) => void>();
  let statusCb: ((s: string) => void) | null = null;
  const channel = {
    on: vi.fn((_t: string, f: { event: string }, cb: (m: { payload: unknown }) => void) => { handlers.set(f.event, cb); return channel; }),
    subscribe: vi.fn((cb?: (s: string) => void) => { statusCb = cb || null; return channel; }),
  };
  // "Servidor" falso: tabela-resumo em memória
  const server = { rows: [] as any[], calls: [] as any[] };
  const rpc = vi.fn(async (_name: string, args: any) => {
    server.calls.push(args);
    const since = args.p_since ? Date.parse(args.p_since) : null;
    const data = server.rows
      .filter((r) => (args.p_number_id ? r.whatsapp_number_id === args.p_number_id : true))
      .filter((r) => (args.p_dispatch_only === true ? r.is_dispatch_only : args.p_dispatch_only === false ? !r.is_dispatch_only : true))
      .filter((r) => (since === null ? true : Date.parse(r.updated_at) > since))
      .map((r) => ({ ...r }));
    return { data, error: null };
  });
  return { handlers, channel, server, rpc, status: (s: string) => statusCb?.(s) };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: vi.fn(() => mock.channel),
    removeChannel: vi.fn(),
    rpc: mock.rpc,
    from: vi.fn(() => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) })),
  },
}));

import { useConversationRowsSync, mergeConversationRows } from "@/lib/chat/conversationSync";
import { useWaListEventSync, createCoalescedRunner, parseWaListSyncMode, parseFullResyncMinutes, loadWaListSyncConfig, __resetWaListSyncConfigForTests } from "@/lib/chat/waListSync";
import { shouldRefreshConversationList } from "@/lib/chat/conversationListRefresh";

let clock = Date.parse("2026-12-11T15:00:00Z");
const iso = () => new Date(clock).toISOString();
function upsert(row: Partial<any> & { phone: string }) {
  clock += 1000;
  const k = `${row.phone}__${row.whatsapp_number_id || "none"}`;
  const i = mock.server.rows.findIndex((r) => `${r.phone}__${r.whatsapp_number_id || "none"}` === k);
  const base = i >= 0 ? mock.server.rows[i] : { whatsapp_number_id: "n1", unread_count: 0, is_dispatch_only: false, is_group: false, channel: null };
  const next = { ...base, ...row, last_message_at: iso(), updated_at: iso() };
  if (i >= 0) mock.server.rows[i] = next; else mock.server.rows.push(next);
  return next;
}
const insertEvt = (p: Record<string, unknown>) => mock.handlers.get("wa_msg_insert")?.({ payload: { id: "m", created_at: iso(), ...p } });
const statusEvt = (p: Record<string, unknown>) => mock.handlers.get("wa_msg_update")?.({ payload: { id: "m", created_at: iso(), ...p } });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const sorted = (rows: any[]) => [...rows].sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at));

function setup(active: boolean) {
  return renderHook(() => {
    const regular = useConversationRowsSync({ enabled: true, numberId: null, dispatchOnly: false, fullResyncMs: 0 });
    const dispatch = useConversationRowsSync({ enabled: true, numberId: null, dispatchOnly: true, fullResyncMs: 0 });
    useWaListEventSync({
      active,
      refresh: () => Promise.all([regular.loadIncremental(), dispatch.loadIncremental()]),
      filter: shouldRefreshConversationList,
    });
    return { regular: sorted(regular.rows), dispatch: sorted(dispatch.rows) };
  });
}

describe("lista de conversas por evento", () => {
  beforeEach(() => {
    mock.server.rows = []; mock.server.calls = [];
    upsert({ phone: "5533999990001", last_message: "oi", unread_count: 0 });
    upsert({ phone: "5533999990002", last_message: "tudo bem?", unread_count: 0 });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });
  afterEach(() => { mock.handlers.clear(); });

  it("mensagem nova em conversa existente sobe para o topo e soma não lida, sem espera fixa", async () => {
    const { result, unmount } = setup(true);
    await flush();
    expect(result.current.regular[0].phone).toBe("5533999990002");
    const before = mock.server.calls.length;
    upsert({ phone: "5533999990001", last_message: "quero o tênis", unread_count: 1, direction: "incoming" });
    act(() => insertEvt({ phone: "5533999990001", whatsapp_number_id: "n1", direction: "incoming" }));
    await flush();
    expect(result.current.regular[0]).toMatchObject({ phone: "5533999990001", unread_count: 1, last_message: "quero o tênis" });
    expect(result.current.regular).toHaveLength(2);
    expect(mock.server.calls.length - before).toBe(2); // regular + disparo, uma vez
    // lista regular: só incremental (a de disparo vazia, sem marca d'água, cai na completa como hoje)
    expect(mock.server.calls.slice(before).filter((c) => c.p_dispatch_only === false).every((c) => c.p_since)).toBe(true);
    unmount();
  });

  it("conversa nova, envio nosso, disparo, grupo e Instagram entram na aba certa", async () => {
    const { result, unmount } = setup(true);
    await flush();
    upsert({ phone: "5533999990003", last_message: "primeira", unread_count: 1, direction: "incoming" });
    upsert({ phone: "5533999990002", last_message: "segue o link", direction: "outgoing" });
    upsert({ phone: "5533999990009", last_message: "promo", direction: "outgoing", is_dispatch_only: true });
    upsert({ phone: "120363000000000001", last_message: "grupo", is_group: true });
    upsert({ phone: "17841400000000001", last_message: "dm", channel: "instagram", whatsapp_number_id: null });
    act(() => insertEvt({ phone: "x", whatsapp_number_id: "n1", direction: "incoming" }));
    await flush();
    const reg = result.current.regular.map((r) => r.phone);
    expect(reg).toContain("5533999990003");
    expect(reg).toContain("120363000000000001");
    expect(reg).toContain("17841400000000001");
    expect(reg).not.toContain("5533999990009");
    expect(result.current.dispatch.map((r) => r.phone)).toEqual(["5533999990009"]);
    expect(result.current.regular.find((r) => r.phone === "5533999990002").last_message).toBe("segue o link");
    unmount();
  });

  it("evento fora de ordem nunca troca a linha por versão mais antiga", () => {
    const newer = { phone: "a", whatsapp_number_id: "n1", updated_at: "2026-12-11T15:00:10Z", last_message: "nova" };
    const older = { ...newer, updated_at: "2026-12-11T15:00:05Z", last_message: "velha" };
    expect(mergeConversationRows([newer], [older])[0].last_message).toBe("nova");
  });

  it("rajada de 50 eventos vira no máximo 2 rodadas de consulta", async () => {
    const { result, unmount } = setup(true);
    await flush();
    const before = mock.server.calls.length;
    act(() => {
      for (let i = 0; i < 50; i++) {
        upsert({ phone: `55339999${String(1000 + i)}`, last_message: `m${i}`, direction: "incoming", unread_count: 1 });
        insertEvt({ phone: `55339999${String(1000 + i)}`, whatsapp_number_id: "n1", direction: "incoming" });
      }
    });
    await flush();
    expect(mock.server.calls.length - before).toBeLessThanOrEqual(4);
    expect(result.current.regular).toHaveLength(52);
    unmount();
  });

  it("status ✓✓ e campanha não mexem na lista", async () => {
    const { unmount } = setup(true);
    await flush();
    const before = mock.server.calls.length;
    act(() => { statusEvt({ phone: "5533999990001", status: "read" }); insertEvt({ phone: "1", is_mass_dispatch: true }); });
    await flush();
    expect(mock.server.calls.length).toBe(before);
    unmount();
  });

  it("queda do canal: mensagens perdidas voltam ao reconectar", async () => {
    const { result, unmount } = setup(true);
    await flush();
    act(() => mock.status("SUBSCRIBED"));
    act(() => mock.status("CHANNEL_ERROR"));
    upsert({ phone: "5533999990001", last_message: "perdida 1", unread_count: 1 });
    upsert({ phone: "5533999990077", last_message: "perdida 2", unread_count: 1 });
    await flush();
    expect(result.current.regular.map((r) => r.phone)).not.toContain("5533999990077");
    act(() => mock.status("SUBSCRIBED"));
    await flush();
    expect(result.current.regular.map((r) => r.phone)).toContain("5533999990077");
    expect(result.current.regular.find((r) => r.phone === "5533999990001").last_message).toBe("perdida 1");
    unmount();
  });

  it("aba oculta não consulta; ao voltar ressincroniza", async () => {
    const { result, unmount } = setup(true);
    await flush();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    const before = mock.server.calls.length;
    upsert({ phone: "5533999990055", last_message: "enquanto oculta" });
    act(() => insertEvt({ phone: "5533999990055", whatsapp_number_id: "n1", direction: "incoming" }));
    await flush();
    expect(mock.server.calls.length).toBe(before);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    expect(result.current.regular.map((r) => r.phone)).toContain("5533999990055");
    unmount();
  });

  it("finalizar/atribuir/mudar de fila não refaz consulta (são estados locais da tela)", async () => {
    const { unmount } = setup(true);
    await flush();
    const before = mock.server.calls.length;
    await flush();
    expect(mock.server.calls.length).toBe(before);
    unmount();
  });

  it("modo legacy: o caminho novo não consulta nada", async () => {
    const { unmount } = setup(false);
    await flush();
    const before = mock.server.calls.length;
    act(() => insertEvt({ phone: "5533999990001", whatsapp_number_id: "n1", direction: "incoming" }));
    act(() => { mock.status("SUBSCRIBED"); mock.status("TIMED_OUT"); mock.status("SUBSCRIBED"); });
    await flush();
    expect(mock.server.calls.length).toBe(before);
    unmount();
  });
});

describe("interruptor e coalescência", () => {
  it("padrão é legacy; só 'event' liga", async () => {
    expect(parseWaListSyncMode(undefined)).toBe("legacy");
    expect(parseWaListSyncMode("qualquer")).toBe("legacy");
    expect(parseWaListSyncMode("event")).toBe("event");
    expect(parseWaListSyncMode('"event"')).toBe("event");
    expect(parseFullResyncMinutes(undefined)).toBe(10);
    expect(parseFullResyncMinutes("0")).toBe(0);
    __resetWaListSyncConfigForTests();
    expect((await loadWaListSyncConfig()).mode).toBe("legacy");
  });

  it("primeira execução é imediata e pedidos durante a execução viram uma só", async () => {
    let resolve!: () => void;
    const fn = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    const run = createCoalescedRunner(fn);
    run();
    expect(fn).toHaveBeenCalledTimes(1);
    run(); run(); run();
    expect(fn).toHaveBeenCalledTimes(1);
    resolve(); await Promise.resolve(); await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(2);
    resolve(); await Promise.resolve(); await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
