import { assertEquals } from 'jsr:@std/assert@1';
import { classifyReverse, isStale } from './reverse-tracking.ts';
const ev = (type: string, description: string, at: string, status = '01') => ({ type, description, at, location: '', status });
Deno.test('sem eventos = ainda não postou', () => assertEquals(classifyReverse([]).status, 'nao_postado'));
Deno.test('postado', () => { const r = classifyReverse([ev('PO', 'Objeto postado', '2026-12-02T12:00:00Z')]); assertEquals([r.status, r.postedAt], ['postado', '2026-12-02T12:00:00Z']); });
Deno.test('em trânsito', () => assertEquals(classifyReverse([ev('PO', 'Objeto postado', '2026-12-02T12:00:00Z'), ev('RO', 'Objeto em transferência', '2026-12-03T12:00:00Z')]).status, 'em_transito'));
Deno.test('entregue na loja', () => { const r = classifyReverse([ev('PO', 'Objeto postado', '2026-12-02T12:00:00Z'), ev('BDE', 'Objeto entregue ao destinatário', '2026-12-04T15:00:00Z')]); assertEquals([r.status, r.deliveredAt], ['entregue', '2026-12-04T15:00:00Z']); });
Deno.test('cache 30 min', () => { const now = Date.parse('2026-12-03T10:00:00Z'); assertEquals([isStale('2026-12-03T09:40:00Z', now), isStale('2026-12-03T09:20:00Z', now), isStale(null, now)], [false, true, true]); });
