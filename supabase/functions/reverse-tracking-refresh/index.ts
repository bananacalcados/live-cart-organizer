// Atualiza o cache do rastreio das postagens reversas: sob demanda (ficha do chat, cache de 30 min)
// e pela rotina diária (mode=daily, chamada agendada), que cobre toda reversa de troca/devolução aberta.
// Só exibição: nunca altera trocas_devolucoes, estoque, reposição nem estorno.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { withAccessLog } from '../_shared/withAccessLog.ts';
import { requireAuth } from '../_shared/requireAuth.ts';
import { fetchCorreiosEvents } from '../_shared/correios-tracking.ts';
import { classifyReverse, isStale, runReverseBatch, DAILY_BATCH } from '../_shared/reverse-tracking.ts';
import { authenticateCronRequest } from '../_shared/cron-auth.ts';

const reply = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const CODE = /^[A-Z]{2}\d{9}[A-Z]{2}$/;

Deno.serve(withAccessLog('reverse-tracking-refresh', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);
  const body = await req.json().catch(() => null);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const saveByCode = async (code: string, c: ReturnType<typeof classifyReverse>) => {
    const saved = await db.from('correios_reverse_shipments')
      .update({ tracking_status: c.status, tracking_posted_at: c.postedAt, tracking_delivered_at: c.deliveredAt, tracking_last_event: c.last, tracking_checked_at: new Date().toISOString() }).eq('codigo_objeto', code);
    // Rastreio mostrou postagem: a etiqueta deixa de constar como "pronta" (só muda linha ainda em rotulo_emitido).
    if (!saved.error && c.postedAt) {
      const moved = await db.from('correios_reverse_shipments').update({ status: 'postada', updated_at: new Date().toISOString() }).eq('codigo_objeto', code).eq('status', 'rotulo_emitido');
      if (moved.error) console.error('reverse-status-postada', code, moved.error.message);
    }
    return saved;
  };

  if (body && typeof body === 'object' && (body as { mode?: unknown }).mode === 'daily') {
    const unauthorized = authenticateCronRequest(req); if (unauthorized) return unauthorized;
    const { data: due, error: dueError } = await db.rpc('reverse_tracking_due', { p_limit: DAILY_BATCH });
    if (dueError) return reply({ error: 'Não consegui ler as reversas a consultar' }, 500);
    const dueCodes = ((due || []) as { codigo: string }[]).map((d) => d.codigo);
    if (!dueCodes.length) return reply({ mode: 'daily', due: 0 });
    const result = await runReverseBatch(dueCodes,
      async (code) => (await fetchCorreiosEvents(db, code))?.events || [],
      async (code, c) => { const { error } = await saveByCode(code, c); if (error) throw error; });
    console.log(JSON.stringify({ at: 'reverse-tracking-daily', due: dueCodes.length, ...result }));
    return reply({ mode: 'daily', due: dueCodes.length, ...result });
  }

  const denied = await requireAuth(req, ['pos']); if (denied) return denied;
  const parsed = z.object({ codes: z.array(z.string().trim().toUpperCase().regex(CODE)).max(10) }).strict().safeParse(body);
  if (!parsed.success) return reply({ error: 'Requisição inválida', details: parsed.error.flatten() }, 400);
  const codes = [...new Set(parsed.data.codes)];
  if (!codes.length) return reply({ results: [] });
  const { data: rows, error } = await db.from('correios_reverse_shipments').select('id,codigo_objeto,tracking_checked_at,tracking_status').in('codigo_objeto', codes);
  if (error) return reply({ error: 'Não consegui ler as postagens' }, 500);
  const results: unknown[] = [];
  for (const row of rows || []) {
    if (!isStale(row.tracking_checked_at)) { results.push({ code: row.codigo_objeto, cached: true }); continue; }
    try {
      const r = await fetchCorreiosEvents(db, row.codigo_objeto);
      const c = classifyReverse(r?.events || []);
      await saveByCode(row.codigo_objeto, c);
      results.push({ code: row.codigo_objeto, status: c.status, events: r?.events.length ?? 0 });
    } catch (e) {
      results.push({ code: row.codigo_objeto, error: (e as Error).message.slice(0, 160) });
    }
  }
  return reply({ results });
}));
