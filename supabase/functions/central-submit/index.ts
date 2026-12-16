import { logClient, withAccessLog } from '../_shared/withAccessLog.ts';
import { centralHandler, settingsFlag } from '../_shared/central-handler.ts';
import { runCentralAutoReverse, runCentralGroupReverse, CENTRAL_PENDING_TEXT } from '../_shared/central-auto-reverse.ts';
import { internalCallHeaders } from '../_shared/requireAuth.ts';
import { isAuthorizedCron } from '../_shared/cron-guard.ts';
const db=logClient();
if (!db) throw new Error('Central indisponível');
const invoke = async (name: string, body: Record<string, unknown>) => {
  const res = await db.functions.invoke(name, { body, headers: await internalCallHeaders() });
  let detail: string | null = null;
  if (res.error) {
    try { detail = await (res.error as any).context?.text?.() || null; } catch { /* resumo abaixo */ }
    detail = (detail || res.error.message || 'Falha no serviço de reversa').slice(0, 1000);
  }
  return { data: res.data, error: detail };
};
// A Central continua fechada; a automação só roda para links admitidos pela trava existente.
const publicHandler = centralHandler('submit',db as any,settingsFlag(db as any),undefined,async (id, type, groupKey) => {
  try { return groupKey ? await runCentralGroupReverse(db as any, groupKey, invoke, type) : await runCentralAutoReverse(db as any, id, invoke, type); }
  catch { return { status: 'escalado', reason: CENTRAL_PENDING_TEXT }; }
});
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
// Reprocesso interno (só segredo do cron): refaz a etapa automática de UMA solicitação já existente.
// Passa pelas mesmas conferências de prazo, nota e idempotência (central-<id>); nunca cria solicitação nem aceita dados de fora.
async function internalRetry(req: Request) {
  const body = await req.json().catch(() => null);
  const id = typeof body?.retry_request_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(body.retry_request_id) ? body.retry_request_id : null;
  if (!id) return json({ error: 'retry_request_id inválido' }, 400);
  const { data: row, error } = await (db as any).from('exchange_requests').select('id,request_type,group_key,status,reverse_shipping_code').eq('id', id).maybeSingle();
  if (error || !row) return json({ error: 'Solicitação não encontrada' }, 404);
  if (!['escalado', 'aprovado'].includes(row.status) || row.reverse_shipping_code) return json({ error: 'Solicitação não está aguardando reversa', status: row.status }, 409);
  try {
    const out = row.group_key ? await runCentralGroupReverse(db as any, row.group_key, invoke, row.request_type) : await runCentralAutoReverse(db as any, id, invoke, row.request_type);
    return json({ ok: true, result: out });
  } catch (e) { return json({ ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 500) }, 500); }
}
Deno.serve(withAccessLog('central-submit', async (req) => {
  if (req.method === 'POST' && req.headers.get('x-cron-secret') && !req.headers.get('Authorization') && await isAuthorizedCron(req)) return internalRetry(req);
  return publicHandler(req);
}));
