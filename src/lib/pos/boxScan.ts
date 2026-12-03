import { supabase } from "@/integrations/supabase/client";

/**
 * Leitor de código de barras "digita" muito rápido e termina com Enter.
 * Uma pessoa digitando não consegue manter esse ritmo. Não é 100% à prova de fraude
 * (um teclado programado imita o leitor), mas separa leitura de digitação na prática.
 */
export const SCANNER_MAX_AVG_GAP_MS = 80;
export const SCANNER_MAX_GAP_MS = 300;
export const SCANNER_MIN_LENGTH = 4;
const IGNORED_KEYS = new Set(["Enter", "Shift", "Control", "Alt", "Meta", "CapsLock", "Tab", "Backspace", "Delete"]);

/** Leitor: sequência rápida (média ≤ 80 ms, nenhuma pausa > 300 ms). Códigos curtos tipo "T220-41" valem. */
export function isScannerBurst(timestamps: number[], length: number): boolean {
  if (length < SCANNER_MIN_LENGTH || timestamps.length < SCANNER_MIN_LENGTH) return false;
  const recent = timestamps.slice(-length);
  let total = 0;
  for (let i = 1; i < recent.length; i += 1) {
    const gap = recent[i] - recent[i - 1];
    if (gap > SCANNER_MAX_GAP_MS) return false;
    total += gap;
  }
  return total / Math.max(1, recent.length - 1) <= SCANNER_MAX_AVG_GAP_MS;
}

export interface ScanTiming { keys: number; length: number; avg_ms: number | null; max_ms: number | null }

/** Ritmo das teclas da última tentativa (para registrar recusas). */
export function scanTiming(timestamps: number[], length: number): ScanTiming {
  const recent = timestamps.slice(-Math.max(1, length));
  let total = 0; let max = 0;
  for (let i = 1; i < recent.length; i += 1) { const g = recent[i] - recent[i - 1]; total += g; if (g > max) max = g; }
  const n = recent.length - 1;
  return { keys: timestamps.length, length, avg_ms: n > 0 ? Math.round(total / n) : null, max_ms: n > 0 ? Math.round(max) : null };
}

/** Controla um campo de leitura: registra o ritmo das teclas e bloqueia colar. */
export function createScannerGuard(now: () => number = () => performance.now()) {
  let stamps: number[] = [];
  return {
    keyDown(key: string | undefined) {
      if (key === "Backspace" || key === "Delete") { stamps = []; return; }
      // Alguns leitores mandam key "Unidentified": conta como caractere.
      if (!key || !IGNORED_KEYS.has(key)) stamps.push(now());
    },
    /** true quando o texto atual veio do leitor. Sempre zera para a próxima leitura. */
    take(code: string) {
      const ok = isScannerBurst(stamps, (code || "").length);
      stamps = [];
      return ok;
    },
    /** Igual a take, mas devolve também o ritmo medido. */
    check(code: string): { ok: boolean; timing: ScanTiming } {
      const len = (code || "").length;
      const timing = scanTiming(stamps, len);
      const ok = isScannerBurst(stamps, len);
      stamps = [];
      return { ok, timing };
    },
    reset() { stamps = []; },
  };
}

/** Mensagem em português para qualquer falha; nunca deixa erro técnico cru na tela. */
export function friendlyScanError(e: unknown, fallback = "Não consegui registrar a leitura. Bipe de novo."): string {
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : (e as any)?.message;
  if (!msg) return fallback;
  if (/cannot read|undefined|null|is not a function|failed to fetch|networkerror|load failed/i.test(msg)) return `${fallback} (${msg})`;
  return msg;
}

export type BoxScanStatus = "ok" | "divergencia" | "desconhecido" | "repetido";
export interface BoxScanResult { status: BoxScanStatus; sale_item_id?: string; product_name?: string; read_name?: string | null; expected?: string | null; valid?: number; needed?: number; equivalent?: boolean }
export interface BoxScanPending { stock_missing: boolean; items: { id: string; product_name: string; valid: number; needed: number; has_real_code: boolean }[] }

// bind: sem ele o supabase perde o "this" e dá "Cannot read properties of undefined (reading 'rest')".
const rpc = supabase.rpc.bind(supabase) as any;

export async function registerBoxScan(saleIds: string[], code: string, inputKind: "leitor" | "camera", operatorName?: string | null): Promise<BoxScanResult> {
  const { data, error } = await rpc("expedition_register_scan", { p_sale_ids: saleIds, p_code: code, p_input_kind: inputKind, p_operator_name: operatorName || null });
  if (error) throw new Error(error.message || "Falha ao registrar a leitura");
  if (!data || typeof (data as any).status !== "string") throw new Error("O servidor não confirmou a leitura. Bipe de novo.");
  return data as BoxScanResult;
}

/** Guarda a tentativa recusada como digitação (não conta como leitura). Nunca quebra a tela. */
export async function logRejectedScan(saleIds: string[], code: string, timing: ScanTiming, operatorName?: string | null) {
  try {
    if (!saleIds.length) return;
    await rpc("expedition_log_rejected_scan", { p_sale_ids: saleIds, p_code: code, p_timing: timing, p_operator_name: operatorName || null });
  } catch { /* registro é só diagnóstico */ }
}

export async function loadBoxScanPending(saleIds: string[]): Promise<BoxScanPending> {
  const { data, error } = await rpc("expedition_scan_pending", { p_sale_ids: saleIds });
  if (error) throw new Error(error.message);
  return (data || { stock_missing: false, items: [] }) as BoxScanPending;
}

export async function releaseBoxScan(itemId: string, password: string, reason: string, operatorName?: string | null) {
  const { data, error } = await rpc("expedition_release_unit", { p_sale_item_id: itemId, p_password: password, p_reason: reason, p_operator_name: operatorName || null });
  if (error) throw new Error(error.message);
  const status = (data as any)?.status;
  if (status === "senha_incorreta") throw new Error((data as any)?.remaining ? `Senha incorreta (${(data as any).remaining} tentativa(s) restante(s))` : "Senha incorreta");
  if (status === "bloqueado") throw new Error("Muitas tentativas erradas. Aguarde 5 minutos.");
  return data as { status: string };
}

export async function markStockMissing(saleId: string, itemId: string, note: string, operatorName?: string | null) {
  const { error } = await rpc("expedition_mark_stock_missing", { p_sale_id: saleId, p_sale_item_id: itemId, p_note: note || null, p_operator_name: operatorName || null });
  if (error) throw new Error(error.message);
}

export async function clearStockMissing(saleId: string, note: string, operatorName?: string | null) {
  const { error } = await rpc("expedition_clear_stock_missing", { p_sale_id: saleId, p_note: note, p_operator_name: operatorName || null });
  if (error) throw new Error(error.message);
}

/** Alarme sonoro de produto errado (sem arquivo externo). */
export function playWrongProductAlarm() {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.35, 0.7].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = "square"; o.frequency.value = 880;
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      g.gain.setValueAtTime(0, ctx.currentTime + t + 0.25);
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.27);
    });
    setTimeout(() => ctx.close?.(), 1500);
  } catch { /* som é opcional */ }
  try { navigator.vibrate?.([300, 100, 300]); } catch { /* ignore */ }
}
