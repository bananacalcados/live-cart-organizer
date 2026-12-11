import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useWaMessageBroadcast, type WaMessageInsertPayload } from "@/hooks/useWaMessageBroadcast";
import { getWaChannelStatus, onWaChannelStatus, type WaChannelStatus } from "@/lib/chat/waChannelStatus";

/**
 * Atualização da lista de conversas POR EVENTO (Etapas 2 e 4 do plano
 * docs/desempenho/WHATSAPP-LISTA-2026-12-11.md).
 *
 * Interruptor em app_settings:
 *  - `wa_list_sync_mode`: "legacy" (padrão, comportamento antigo) | "event".
 *  - `wa_list_full_resync_minutes`: cinto de segurança da carga completa
 *    (padrão 10; 0 desliga). Só vale no modo "event".
 *
 * No modo "event" a lista não tem relógio de recarga: só busca quando chega
 * aviso de mensagem nova (na hora, coalescido por tela) e quando um evento de
 * segurança indica que um aviso pode ter sido perdido (canal reconectou, aba
 * voltou, internet voltou, computador acordou).
 */

export const WA_LIST_SYNC_MODE_KEY = "wa_list_sync_mode";
export const WA_LIST_FULL_RESYNC_KEY = "wa_list_full_resync_minutes";
export const DEFAULT_FULL_RESYNC_MINUTES = 10;

export type WaListSyncMode = "legacy" | "event";
export type WaListSyncConfig = { mode: WaListSyncMode; fullResyncMinutes: number };
export const LEGACY_CONFIG: WaListSyncConfig = { mode: "legacy", fullResyncMinutes: DEFAULT_FULL_RESYNC_MINUTES };

const unwrap = (v: unknown): unknown => {
  if (typeof v === "string") {
    const t = v.trim();
    if (t.startsWith('"') || t.startsWith("{") || /^\d+$/.test(t)) {
      try { return JSON.parse(t); } catch { return t; }
    }
    return t;
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return o.mode ?? o.value ?? o.minutes ?? v;
  }
  return v;
};

/** Qualquer coisa diferente de "event" (inclusive ausência/erro) = legacy. */
export function parseWaListSyncMode(v: unknown): WaListSyncMode {
  const u = unwrap(v);
  return typeof u === "string" && u.trim().toLowerCase() === "event" ? "event" : "legacy";
}

export function parseFullResyncMinutes(v: unknown): number {
  const u = unwrap(v);
  const n = typeof u === "number" ? u : typeof u === "string" ? Number(u) : NaN;
  if (!Number.isFinite(n) || n < 0) return DEFAULT_FULL_RESYNC_MINUTES;
  return Math.min(n, 24 * 60);
}

let configPromise: Promise<WaListSyncConfig> | null = null;

/** Lê o interruptor UMA vez por aba (1 consulta leve). Erro → legacy. */
export function loadWaListSyncConfig(): Promise<WaListSyncConfig> {
  if (!configPromise) {
    configPromise = (async () => {
      try {
        const { data, error } = await (supabase as any)
          .from("app_settings")
          .select("key, value")
          .in("key", [WA_LIST_SYNC_MODE_KEY, WA_LIST_FULL_RESYNC_KEY]);
        if (error) return LEGACY_CONFIG;
        const byKey = new Map<string, unknown>((data || []).map((r: any) => [r.key, r.value]));
        return {
          mode: parseWaListSyncMode(byKey.get(WA_LIST_SYNC_MODE_KEY)),
          fullResyncMinutes: byKey.has(WA_LIST_FULL_RESYNC_KEY)
            ? parseFullResyncMinutes(byKey.get(WA_LIST_FULL_RESYNC_KEY))
            : DEFAULT_FULL_RESYNC_MINUTES,
        };
      } catch {
        return LEGACY_CONFIG;
      }
    })();
  }
  return configPromise;
}

export function __resetWaListSyncConfigForTests(cfg?: WaListSyncConfig) {
  configPromise = cfg ? Promise.resolve(cfg) : null;
}

/** null enquanto carrega (as telas seguem no modo antigo até saber). */
export function useWaListSyncConfig(): WaListSyncConfig | null {
  const [cfg, setCfg] = useState<WaListSyncConfig | null>(null);
  useEffect(() => {
    let alive = true;
    void loadWaListSyncConfig().then((c) => { if (alive) setCfg(c); });
    return () => { alive = false; };
  }, []);
  return cfg;
}

export const fullResyncMsOf = (cfg: WaListSyncConfig | null) =>
  (cfg ? cfg.fullResyncMinutes : DEFAULT_FULL_RESYNC_MINUTES) * 60_000;

// ── Coalescência ────────────────────────────────────────────────────────────

/**
 * Roda `fn` NA HORA no primeiro pedido; pedidos que chegam enquanto ela está em
 * andamento viram UMA execução extra ao final (nada se perde, nada em
 * paralelo). `minGapMs` (opcional) espaça a execução extra — só para telas cuja
 * consulta é pesada. Sem espera fixa antes da primeira execução.
 */
export function createCoalescedRunner(fn: () => Promise<unknown> | unknown, minGapMs = 0) {
  let running = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastStart = 0;
  let disposed = false;
  const exec = async () => {
    running = true;
    lastStart = Date.now();
    try { await fn(); } catch (e) { console.error("[waListSync] erro ao atualizar lista", e); }
    finally {
      running = false;
      if (pending && !disposed) {
        pending = false;
        const wait = Math.max(0, minGapMs - (Date.now() - lastStart));
        if (wait === 0) void exec();
        else timer = setTimeout(() => { timer = null; if (!disposed) void exec(); }, wait);
      }
    }
  };
  const run = () => {
    if (disposed) return;
    if (running || timer) { pending = pending || running; return; }
    const wait = Math.max(0, minGapMs - (Date.now() - lastStart));
    if (lastStart && wait > 0) {
      timer = setTimeout(() => { timer = null; if (!disposed) void exec(); }, wait);
      return;
    }
    void exec();
  };
  run.dispose = () => { disposed = true; if (timer) clearTimeout(timer); timer = null; };
  return run as (() => void) & { dispose: () => void };
}

// ── Eventos de segurança (um conjunto de ouvintes por aba) ──────────────────

export type WaListResyncReason = "reconnect" | "visible" | "online" | "wake";
const resyncListeners = new Set<(r: WaListResyncReason) => void>();
let uninstall: (() => void) | null = null;
const WAKE_CHECK_MS = 30_000;
const WAKE_GAP_MS = 75_000;

function emitResync(reason: WaListResyncReason) {
  resyncListeners.forEach((fn) => { try { fn(reason); } catch (e) { console.error(e); } });
}

function installResyncTriggers() {
  if (uninstall || typeof window === "undefined") return;
  const onVis = () => { if (document.visibilityState === "visible") emitResync("visible"); };
  const onOnline = () => emitResync("online");
  // Detector de "computador acordou": só compara o relógio local, SEM rede.
  let last = Date.now();
  const wake = setInterval(() => {
    const now = Date.now();
    if (now - last > WAKE_GAP_MS) emitResync("wake");
    last = now;
  }, WAKE_CHECK_MS);
  const offStatus = onWaChannelStatus((_s, rejoined) => { if (rejoined) emitResync("reconnect"); });
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("online", onOnline);
  uninstall = () => {
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("online", onOnline);
    clearInterval(wake);
    offStatus();
  };
}

export function onWaListResync(fn: (r: WaListResyncReason) => void) {
  resyncListeners.add(fn);
  installResyncTriggers();
  return () => {
    resyncListeners.delete(fn);
    if (resyncListeners.size === 0 && uninstall) { uninstall(); uninstall = null; }
  };
}

// ── Hook usado pelas telas ──────────────────────────────────────────────────

/**
 * Liga a tela ao modo por evento. `refresh` deve ser a incremental da tela
 * (barata). Mensagem nova → `refresh` na hora (coalescido). Aba oculta: não
 * busca; a volta da aba dispara a ressincronização. Quando `active` é false
 * (modo legacy) não faz nada.
 */
export function useWaListEventSync(opts: {
  active: boolean;
  refresh: () => Promise<unknown> | unknown;
  filter?: (p: WaMessageInsertPayload) => boolean;
  onResync?: (reason: WaListResyncReason) => Promise<unknown> | unknown;
  minGapMs?: number;
}) {
  const { active, minGapMs = 0 } = opts;
  const refreshRef = useRef(opts.refresh);
  refreshRef.current = opts.refresh;
  const resyncRef = useRef(opts.onResync);
  resyncRef.current = opts.onResync;
  const activeRef = useRef(active);
  activeRef.current = active;
  const runnerRef = useRef<ReturnType<typeof createCoalescedRunner> | null>(null);

  useEffect(() => {
    if (!active) return;
    const runner = createCoalescedRunner(() => refreshRef.current(), minGapMs);
    runnerRef.current = runner;
    const off = onWaListResync((reason) => {
      const r = resyncRef.current;
      if (r) void Promise.resolve(r(reason)).catch((e) => console.error(e));
      else runner();
    });
    return () => { off(); runner.dispose(); if (runnerRef.current === runner) runnerRef.current = null; };
  }, [active, minGapMs]);

  useWaMessageBroadcast(() => {
    runnerRef.current?.();
  }, {
    filter: (p) => {
      if (!activeRef.current) return false;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
      const f = opts.filter;
      return f ? f(p) : true;
    },
  });
}

/** true quando o canal está fora do ar há mais de `graceMs` (aviso "Reconectando…"). */
export function useWaChannelReconnecting(active: boolean, graceMs = 2000): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!active) { setDown(false); return; }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const apply = (s: WaChannelStatus) => {
      const bad = s !== "SUBSCRIBED" && s !== "idle";
      if (!bad) { if (timer) { clearTimeout(timer); timer = null; } setDown(false); return; }
      if (!timer) timer = setTimeout(() => { timer = null; setDown(getWaChannelStatus() !== "SUBSCRIBED" && getWaChannelStatus() !== "idle"); }, graceMs);
    };
    apply(getWaChannelStatus());
    const off = onWaChannelStatus((s) => apply(s));
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [active, graceMs]);
  return down;
}
