// Atualiza sob demanda (ficha do chat) o cache do rastreio das postagens reversas.
// Só exibição: nunca altera trocas_devolucoes. Cache de 30 min por linha.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { withAccessLog } from '../_shared/withAccessLog.ts';
import { requireAuth } from '../_shared/requireAuth.ts';
import { fetchCorreiosEvents } from '../_shared/correios-tracking.ts';
import { classifyReverse, isStale } from '../_shared/reverse-tracking.ts';

const reply = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const CODE = /^[A-Z]{2}\d{9}[A-Z]{2}$/;

Deno.serve(withAccessLog('reverse-tracking-refresh', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);
  const denied = await requireAuth(req, ['pos']); if (denied) return denied;
  const parsed = z.object({ codes: z.array(z.string().trim().toUpperCase().regex(CODE)).max(10) }).strict().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: 'Requisição inválida', details: parsed.error.flatten() }, 400);
  const codes = [...new Set(parsed.data.codes)];
  if (!codes.length) return reply({ results: [] });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: rows, error } = await db.from('correios_reverse_shipments').select('id,codigo_objeto,tracking_checked_at,tracking_status').in('codigo_objeto', codes);
  if (error) return reply({ error: 'Não consegui ler as postagens' }, 500);
  const results: unknown[] = [];
  for (const row of rows || []) {
    if (!isStale(row.tracking_checked_at)) { results.push({ code: row.codigo_objeto, cached: true }); continue; }
    try {
      const r = await fetchCorreiosEvents(db, row.codigo_objeto);
      const c = classifyReverse(r?.events || []);
      await db.from('correios_reverse_shipments').update({ tracking_status: c.status, tracking_posted_at: c.postedAt, tracking_delivered_at: c.deliveredAt, tracking_last_event: c.last, tracking_checked_at: new Date().toISOString() }).eq('id', row.id);
      results.push({ code: row.codigo_objeto, status: c.status, events: r?.events.length ?? 0 });
    } catch (e) {
      results.push({ code: row.codigo_objeto, error: (e as Error).message.slice(0, 160) });
    }
  }
  return reply({ results });
}));
