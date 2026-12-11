import { assertEquals, assertStrictEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { routeStatusesForBatch, _resetModeCacheForTests, parseDispatchStatusMode } from "./status-batch.ts";

type Call = { table?: string; rpc?: string; op: string; arg?: unknown };
function fakeClient(opts: { mode?: unknown; settingsError?: boolean; msgs?: { message_id: string; is_mass_dispatch: boolean }[]; recs?: string[]; insertError?: boolean }) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const q: Record<string, unknown> = {};
      const b = {
        select(cols: string) { q.cols = cols; return b; },
        eq(_c: string, v: unknown) { q.eq = v; return b; },
        in(_c: string, v: unknown[]) { q.in = v; calls.push({ table, op: 'select_in', arg: v });
          if (table === 'whatsapp_messages') return Promise.resolve({ data: (opts.msgs || []).filter((m) => v.includes(m.message_id)), error: null });
          return Promise.resolve({ data: (opts.recs || []).filter((r) => v.includes(r)).map((r) => ({ message_wamid: r })), error: null });
        },
        maybeSingle() { calls.push({ table, op: 'settings' });
          if (opts.settingsError) return Promise.resolve({ data: null, error: { message: 'boom' } });
          return Promise.resolve({ data: opts.mode === undefined ? null : { value: opts.mode }, error: null });
        },
        insert(rows: unknown) { calls.push({ table, op: 'insert', arg: rows });
          return Promise.resolve({ error: opts.insertError ? { message: 'x' } : null }); },
      };
      return b;
    },
    rpc(name: string, args: unknown) { calls.push({ rpc: name, op: 'rpc', arg: args }); return Promise.resolve({ error: null }); },
  };
  return { client, calls };
}
const st = (id: string, status: string) => ({ id, status, timestamp: '1765500000' });
const MASS = [{ message_id: 'mass1', is_mass_dispatch: true }, { message_id: 'mass2', is_mass_dispatch: true }, { message_id: 'att1', is_mass_dispatch: false }];

Deno.test('direct (sem linha): devolve a MESMA lista, 1 leitura de chave e depois cache', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ msgs: MASS });
  const arr = [st('att1', 'read'), st('mass1', 'delivered'), st('mass1', 'failed')];
  assertStrictEquals(await routeStatusesForBatch(client, arr), arr);
  assertStrictEquals(await routeStatusesForBatch(client, arr), arr);
  assertEquals(calls.map((c) => c.op), ['settings']);
});

Deno.test('falha ao ler a chave => direct, sem outras consultas', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ settingsError: true, msgs: MASS });
  const arr = [st('mass1', 'read')];
  assertStrictEquals(await routeStatusesForBatch(client, arr), arr);
  assertEquals(calls.length, 1);
});

Deno.test('chave "direct" explícita e valores estranhos => direct', () => {
  assertEquals(parseDispatchStatusMode('direct'), 'direct');
  assertEquals(parseDispatchStatusMode({ mode: 'batch' }), 'batch');
  assertEquals(parseDispatchStatusMode('BATCH'), 'direct');
  assertEquals(parseDispatchStatusMode(null), 'direct');
});

Deno.test('payload de mensagem recebida / clique em botão não tem statuses: nada é consultado', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ mode: 'batch' });
  assertEquals(await routeStatusesForBatch(client, undefined as unknown as unknown[]), undefined);
  assertEquals(calls.length, 0);
});

Deno.test('batch: atendimento segue direto; disparo vai para a fila com 1 consulta + 1 INSERT', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ mode: 'batch', msgs: MASS });
  const a = st('att1', 'read'), m1 = st('mass1', 'delivered'), m2 = st('mass2', 'read'), m1b = st('mass1', 'read');
  const out = await routeStatusesForBatch(client, [a, m1, m2, m1b]);
  assertEquals(out, [a]);
  assertEquals(calls.map((c) => c.op), ['settings', 'select_in', 'insert']);
  assertEquals((calls[2].arg as { wamid: string; status: string }[]).map((r) => r.wamid + ':' + r.status), ['mass1:delivered', 'mass2:read', 'mass1:read']);
});

Deno.test('batch: status antes da mensagem existir entra na fila só se o wamid é de destinatário de disparo', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ mode: 'batch', msgs: [], recs: ['early1'] });
  const e = st('early1', 'sent'), u = st('unknown', 'sent');
  assertEquals(await routeStatusesForBatch(client, [e, u]), [u]);
  assertEquals(calls.map((c) => c.op), ['settings', 'select_in', 'select_in', 'insert']);
});

Deno.test('batch: failed vai direto, junto com os demais status do mesmo wamid, e descarrega a fila antes', async () => {
  _resetModeCacheForTests();
  const { client, calls } = fakeClient({ mode: 'batch', msgs: MASS });
  const d = st('mass1', 'delivered'), f = st('mass1', 'failed'), o = st('mass2', 'read');
  assertEquals(await routeStatusesForBatch(client, [d, f, o]), [d, f]);
  const rpc = calls.find((c) => c.op === 'rpc');
  assertEquals((rpc!.arg as { p_wamids: string[] }).p_wamids, ['mass1']);
  assertEquals(calls.map((c) => c.op), ['settings', 'select_in', 'insert', 'rpc']);
});

Deno.test('batch: erro ao enfileirar => tudo pelo caminho direto (nunca perde)', async () => {
  _resetModeCacheForTests();
  const { client } = fakeClient({ mode: 'batch', msgs: MASS, insertError: true });
  const arr = [st('mass1', 'read'), st('att1', 'read')];
  assertStrictEquals(await routeStatusesForBatch(client, arr), arr);
});
