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
