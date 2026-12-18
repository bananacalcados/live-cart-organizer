// Situação da postagem reversa (cliente → loja) a partir dos eventos do Rastro/SRO. Só exibição.
import type { RealEvent } from './frenet-tracking.ts';
import { isDeliveredEvent } from './frenet-tracking.ts';

export type ReverseStatus = 'nao_postado' | 'postado' | 'em_transito' | 'entregue';
export const REVERSE_CACHE_MS = 30 * 60 * 1000;

const POSTED = /^(PO|AP)$/; // PO = postado; AP = coletado/postado após autorização
export function classifyReverse(events: RealEvent[]): { status: ReverseStatus; postedAt: string | null; deliveredAt: string | null; last: string | null } {
  if (!events.length) return { status: 'nao_postado', postedAt: null, deliveredAt: null, last: null };
  const sorted = [...events].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const posted = sorted.find(e => POSTED.test(e.type || '') || /postad/i.test(e.description));
  const delivered = [...sorted].reverse().find(e => isDeliveredEvent(e.description, 'correios', { type: e.type, status: e.status }));
  const last = sorted[sorted.length - 1];
  const moving = sorted.some(e => !/^(PAR|FC)$/.test(e.type || '') && e !== sorted[0]) || !!posted;
  const status: ReverseStatus = delivered ? 'entregue' : posted && sorted.length > 1 ? 'em_transito' : posted ? 'postado' : moving ? 'em_transito' : 'nao_postado';
  return { status, postedAt: (posted || (status !== 'nao_postado' ? sorted[0] : null))?.at ?? null, deliveredAt: delivered?.at ?? null, last: last ? `${last.description}${last.location ? ` · ${last.location}` : ''}`.slice(0, 200) : null };
}
export const isStale = (checkedAt: string | null | undefined, now = Date.now()) => !checkedAt || now - new Date(checkedAt).getTime() >= REVERSE_CACHE_MS;

/** Rotina diária: lote pequeno, uma consulta por vez com pausa, para não fazer rajada nos Correios. */
export const DAILY_BATCH = 40;
export const DAILY_PAUSE_MS = 400;
export const DAILY_BUDGET_MS = 100_000;
export interface ReverseBatchResult { checked: number; delivered: number; failed: number; stopped: 'done' | 'time' | 'errors' }
/**
 * Consulta os códigos em sequência. Falha de um código não grava nada nele (volta na próxima rodada);
 * três falhas seguidas ou o fim do tempo encerram a rodada sem insistir.
 */
export async function runReverseBatch(
  codes: string[],
  fetchEvents: (code: string) => Promise<RealEvent[]>,
  save: (code: string, c: ReturnType<typeof classifyReverse>) => Promise<void>,
  opts: { pauseMs?: number; budgetMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ReverseBatchResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();
  const out: ReverseBatchResult = { checked: 0, delivered: 0, failed: 0, stopped: 'done' };
  let streak = 0;
  for (let i = 0; i < codes.length; i++) {
    if (now() - start >= (opts.budgetMs ?? DAILY_BUDGET_MS)) { out.stopped = 'time'; break; }
    if (i > 0) await sleep(opts.pauseMs ?? DAILY_PAUSE_MS);
    try {
      const c = classifyReverse(await fetchEvents(codes[i]));
      await save(codes[i], c);
      out.checked++; streak = 0;
      if (c.status === 'entregue') out.delivered++;
    } catch {
      out.failed++; streak++;
      if (streak >= 3) { out.stopped = 'errors'; break; }
    }
  }
  return out;
}
