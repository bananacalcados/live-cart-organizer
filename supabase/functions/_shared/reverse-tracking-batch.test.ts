import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { runReverseBatch } from './reverse-tracking.ts';

const posted = [{ at: '2026-12-10T10:00:00Z', description: 'Objeto postado', type: 'PO', status: '01' }];
const delivered = [...posted, { at: '2026-12-11T10:00:00Z', description: 'Objeto em transferência', type: 'RO', status: '01' }, { at: '2026-12-12T10:00:00Z', description: 'Objeto entregue ao destinatário', type: 'BDE', status: '01' }];

Deno.test('rotina diária consulta um código por vez, com pausa, e grava só o que os Correios responderam', async () => {
  const saved: string[] = []; const pauses: number[] = [];
  const r = await runReverseBatch(['A', 'B', 'C'], async (c) => (c === 'B' ? delivered : c === 'C' ? [] : posted) as any,
    async (code, c) => { saved.push(`${code}:${c.status}`); }, { sleep: async (ms) => { pauses.push(ms); } });
  assertEquals(saved, ['A:postado', 'B:entregue', 'C:nao_postado']);
  assertEquals(pauses, [400, 400]);
  assertEquals(r, { checked: 3, delivered: 1, failed: 0, stopped: 'done' });
});

Deno.test('falha de um código não grava nada nele e não derruba os outros', async () => {
  const saved: string[] = [];
  const r = await runReverseBatch(['A', 'B', 'C'], async (c) => { if (c === 'B') throw new Error('fora do ar'); return posted as any; },
    async (code) => { saved.push(code); }, { sleep: async () => {} });
  assertEquals(saved, ['A', 'C']);
  assertEquals(r, { checked: 2, delivered: 0, failed: 1, stopped: 'done' });
});

Deno.test('três falhas seguidas encerram a rodada sem insistir nos Correios', async () => {
  let calls = 0;
  const r = await runReverseBatch(['A', 'B', 'C', 'D', 'E'], async () => { calls++; throw new Error('429'); }, async () => {}, { sleep: async () => {} });
  assertEquals(calls, 3);
  assertEquals(r.stopped, 'errors');
});

Deno.test('acabou o tempo da rodada: para e o resto fica para a próxima', async () => {
  let t = 0; const saved: string[] = [];
  const r = await runReverseBatch(['A', 'B', 'C'], async () => { t += 60_000; return posted as any; }, async (c) => { saved.push(c); }, { now: () => t, sleep: async () => {}, budgetMs: 100_000 });
  assertEquals(saved, ['A', 'B']);
  assertEquals(r.stopped, 'time');
});
