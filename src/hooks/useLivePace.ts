import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  DEFAULT_PACE_CONFIG, activeMismatch, commentMentionsOtherCode, commentOrdersModel, countPaceOrders, normalizePaceConfig, orderHasModel, paceModelName, paceStatus,
  type PaceConfig, type PaceMismatch, type PaceModel, type PaceModelColor, type PaceStatus,
} from "@/lib/livePace";

interface PaceSession { id: string; master_id: string; started_at: string; codes: string[] }
interface PaceComment { comment_text: string; created_at: string; username?: string | null }
interface PaceOrder { id: string; products: any[]; created_at: string; handle?: string | null }
interface PaceSignal { at: number; who: string }

export interface LivePace {
  config: PaceConfig;
  session: PaceSession | null;
  model: PaceModel | null;
  modelName: string;
  currentColor: PaceModelColor | null;
  /** Aviso de troca. Fica sem nível enquanto houver aviso de marcação errada (o modelo marcado não é o que está vendendo). */
  status: PaceStatus | null;
  /** Estão pedindo outro modelo, ou não há nada marcado. */
  mismatch: PaceMismatch | null;
  /** Marca o código pedido como no ar, pela mesma marcação manual do painel de produtos. Devolve o erro, se houver. */
  markOnAir: (code: string) => Promise<string | null>;
  /** Muda quando o aviso marca um produto: o painel de produtos recarrega a lista. */
  reloadKey: number;
  /** O painel de produtos avisa aqui quando a cor no ar muda (uma leitura leve por marcação). */
  onCurrentChange: (code: string | null) => void;
}

const db = supabase as any;
const whoKey = (v: unknown) => String(v ?? "").trim().replace(/^@+/, "").toLowerCase();
/** Espera o servidor terminar de ler o comentário antes de conferir a marcação. */
const FOREIGN_DELAY_MS = 3_000;
/** No máximo uma conferência de marcação a cada 15 s, por mais pedidos que cheguem. */
const FOREIGN_MIN_GAP_MS = 15_000;

/**
 * Relógio por modelo no painel da apresentadora. Sem consulta repetida por tempo: uma leitura a cada marcação de cor,
 * uma (espaçada) quando chega pedido de produto que não é o marcado e, entre elas, só o relógio local somado
 * aos comentários e pedidos que o painel já recebe em tempo real.
 */
export function useLivePace(eventId: string | undefined, comments: readonly PaceComment[], orders: readonly PaceOrder[]): LivePace {
  const [config, setConfig] = useState<PaceConfig>(DEFAULT_PACE_CONFIG);
  const [session, setSession] = useState<PaceSession | null>(null);
  const [model, setModel] = useState<PaceModel | null>(null);
  const [currentCode, setCurrentCode] = useState<string | null>(null);
  const [serverSignals, setServerSignals] = useState<PaceSignal[]>([]);
  const [serverMismatch, setServerMismatch] = useState<PaceMismatch | null>(null);
  /** Horário do servidor na última leitura: daí para frente os sinais vêm do que a tela recebe. */
  const [syncedAt, setSyncedAt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [tick, setTick] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const seq = useRef(0);
  const lastCode = useRef<string | null | undefined>(undefined);
  const logged = useRef(new Set<string>());
  const foreignTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastForeignSync = useRef(0);

  const sync = useCallback(async () => {
    if (!eventId) return;
    const mine = ++seq.current;
    const { data, error } = await db.rpc("live_pace_sync", { p_event_id: eventId });
    if (mine !== seq.current || error || !data) return;
    const serverNow = Date.parse(data.now);
    setOffset(Number.isFinite(serverNow) ? serverNow - Date.now() : 0);
    setSyncedAt(Number.isFinite(serverNow) ? serverNow : Date.now());
    setConfig(normalizePaceConfig(data.config));
    setSession((prev) => (data.session && prev && prev.id === data.session.id && prev.codes.length === data.session.codes.length ? prev : data.session || null));
    setModel((prev) => (data.model && prev && JSON.stringify(prev) === JSON.stringify(data.model) ? prev : data.model || null));
    setCurrentCode(data.current_code || null);
    setServerSignals(((data.signals || []) as { at: string; who?: string }[])
      .map((s) => ({ at: Date.parse(s.at), who: whoKey(s.who) })).filter((s) => Number.isFinite(s.at)));
    setServerMismatch((data.mismatch as PaceMismatch | null) || null);
  }, [eventId]);

  const onCurrentChange = useCallback((code: string | null) => {
    if (lastCode.current === code) return;
    lastCode.current = code;
    void sync();
  }, [sync]);

  const mismatch = useMemo(() => activeMismatch(serverMismatch, Date.now() + offset, session?.master_id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [serverMismatch, session, offset, tick]);

  // Relógio local (não toca no banco); parado com a aba oculta.
  const ticking = !!session || !!serverMismatch;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => { if (!document.hidden) setTick((t) => t + 1); }, 10_000);
    return () => clearInterval(timer);
  }, [ticking]);

  const codes = useMemo(() => (model?.codes || []).map((c) => c.code), [model]);
  const startedAt = session ? Date.parse(session.started_at) : 0;
  const sized = model?.sized !== false;

  const signals = useMemo(() => {
    if (!session || !model) return [] as PaceSignal[];
    const out = [...serverSignals];
    // Do fim para o começo: só o que chegou depois da última leitura.
    for (let i = comments.length - 1; i >= 0; i--) {
      const at = Date.parse(comments[i].created_at);
      if (!(at > syncedAt)) break;
      if (commentOrdersModel(comments[i].comment_text, codes, sized)) out.push({ at, who: whoKey(comments[i].username) });
    }
    for (const order of orders) {
      const at = Date.parse(order.created_at);
      if (at > syncedAt && orderHasModel(order.products, model)) out.push({ at, who: whoKey(order.handle) });
    }
    return out;
  }, [session, model, serverSignals, comments, orders, codes, sized, syncedAt]);

  // Pedido de produto que NÃO é o marcado (ou sem nada marcado): confere a marcação no servidor.
  // Disparado pelo pedido que chegou, nunca por tempo; espaçado para não consultar a cada comentário.
  const foreignAt = useMemo(() => {
    if (!syncedAt) return 0;
    let latest = 0;
    for (let i = comments.length - 1; i >= 0; i--) {
      const at = Date.parse(comments[i].created_at);
      if (!(at > syncedAt)) break;
      if (commentMentionsOtherCode(comments[i].comment_text, codes)) { latest = Math.max(latest, at); break; }
    }
    for (const order of orders) {
      const at = Date.parse(order.created_at);
      if (at > syncedAt && at > latest && !(model && orderHasModel(order.products, model))) latest = at;
    }
    return latest;
  }, [comments, orders, codes, model, syncedAt]);

  useEffect(() => {
    if (!foreignAt || foreignTimer.current) return;
    const wait = Math.max(FOREIGN_DELAY_MS, lastForeignSync.current + FOREIGN_MIN_GAP_MS - Date.now());
    foreignTimer.current = setTimeout(() => {
      foreignTimer.current = null;
      lastForeignSync.current = Date.now();
      void sync();
    }, wait);
  }, [foreignAt, sync]);
  useEffect(() => () => { if (foreignTimer.current) clearTimeout(foreignTimer.current); }, []);

  const modelName = paceModelName(model?.name);
  const status = useMemo(() => {
    if (!session || !model || !startedAt) return null;
    const base = paceStatus({ startedAt, signals: signals.map((s) => s.at), now: Date.now() + offset, config, modelName, orders: countPaceOrders(signals) });
    // Marcação errada: o "sem pedido" do modelo marcado não vale, porque não é ele que está no ar.
    return mismatch && config.enabled ? { ...base, level: "none" as const, message: null } : base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, model, startedAt, signals, offset, config, modelName, mismatch, tick]);

  // Guarda cada aviso mostrado (uma vez), para calibrar os tempos depois. Falha aqui nunca aparece para ela.
  useEffect(() => {
    if (!session || !status || status.level === "none") return;
    const key = `${session.id}:${status.level}:${status.kind}:${status.ref}`;
    if (logged.current.has(key)) return;
    logged.current.add(key);
    void db.rpc("live_pace_alert", { p_session_id: session.id, p_level: status.level, p_kind: status.kind, p_minutes: Math.round(status.minutes * 10) / 10, p_ref: status.ref })
      .then(() => undefined, () => undefined);
    if (config.sound && status.level === "vermelho") softBeep();
  }, [session, status, config.sound]);

  useEffect(() => {
    if (!eventId || !mismatch || !config.enabled) return;
    const key = `marcacao:${session?.id || "sem"}:${mismatch.code}`;
    if (logged.current.has(key)) return;
    logged.current.add(key);
    void db.rpc("live_pace_mismatch_alert", { p_event_id: eventId, p_code: mismatch.code, p_count: mismatch.count }).then(() => undefined, () => undefined);
  }, [eventId, mismatch, session, config.enabled]);

  const markOnAir = useCallback(async (code: string): Promise<string | null> => {
    if (!eventId) return "Live não encontrada";
    const prepared = await db.from("live_presenter_products").upsert({ event_id: eventId, code }, { onConflict: "event_id,code", ignoreDuplicates: true });
    if (prepared.error) return prepared.error.message;
    const { data: auth } = await supabase.auth.getUser();
    const u = auth?.user;
    const shownBy = (u?.user_metadata?.full_name || u?.user_metadata?.name || u?.email || "Equipe") as string;
    const { error } = await db.rpc("set_live_shown_product", { p_event_id: eventId, p_code: code, p_shown_by: shownBy, p_source: "manual" });
    if (error) return error.message;
    setServerMismatch(null);
    setReloadKey((k) => k + 1);
    await sync();
    return null;
  }, [eventId, sync]);

  const currentColor = useMemo(() => model?.codes.find((c) => c.code === currentCode) || null, [model, currentCode]);
  return { config, session, model, modelName, currentColor, status, mismatch: config.enabled ? mismatch : null, markOnAir, reloadKey, onCurrentChange };
}

/** Som curto e baixo; só toca se o admin ligar (os apitos do painel ficam desligados porque vazavam na live pelo OBS). */
function softBeep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.005, ctx.currentTime + 0.25);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch { /* sem áudio disponível */ }
}
