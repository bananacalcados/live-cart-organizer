import { isAuthorizedCron } from "../_shared/cron-guard.ts";
import { withAccessLog } from "../_shared/withAccessLog.ts";
// dispatch-orchestrator
// Runs every minute via pg_cron (job: dispatch-orchestrator-every-minute).
// Looks at active dispatches with pending work and spawns N workers per dispatch
// (fire-and-forget). Workers self-coordinate via lease lock — extra workers just
// find nothing to claim, no duplication.
//
// Also: promotes scheduled→sending and finalizes empty dispatches.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function isInternalRequest(req: Request, serviceKey: string) {
  const authHeader = req.headers.get('Authorization') || '';
  const apiKey = req.headers.get('apikey') || '';
  // Accept the service role key (internal calls from other functions) OR the
  // anon key (pg_cron jobs can only carry the anon key). This matches how the
  // project's other internal crons authenticate. The function itself does no
  // sensitive data work — it only spawns idempotent, lease-guarded workers for
  // dispatches that already have pending recipients.
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  return (
    authHeader === `Bearer ${serviceKey}` ||
    apiKey === serviceKey ||
    (!!anonKey && (authHeader === `Bearer ${anonKey}` || apiKey === anonKey))
  );
}

const MAX_WORKERS_PER_DISPATCH = 4; // reduzido (10/10): 8 workers derrubavam o banco compartilhado
const JOBS_PER_WORKER = 600; // 1 worker now covers ~600 pending jobs in 50s (BATCH=45)

// deno-lint-ignore no-explicit-any
async function applyStatusQueue(supabase: any): Promise<unknown> {
  try {
    const { data, error } = await supabase.rpc('wa_status_queue_apply', { p_limit: 5000 });
    if (error) { console.error('wa_status_queue_apply error:', error.message); return null; }
    if (data && Number(data.picked) > 0) console.log('wa_status_queue_apply', JSON.stringify(data));
    return data;
  } catch (e) { console.error('wa_status_queue_apply fatal:', e); return null; }
}

serve(withAccessLog("dispatch-orchestrator", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  const startedAt = Date.now();

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    if (!isInternalRequest(req, serviceKey) && !(await isAuthorizedCron(req))) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // 1. Promote any scheduled dispatches that became due
    const { data: due } = await supabase
      .from('dispatch_history')
      .select('id')
      .eq('status', 'scheduled')
      .lte('scheduled_at', new Date().toISOString())
      .limit(10);

    for (const d of due || []) {
      await supabase.from('dispatch_history')
        .update({ status: 'sending', started_at: new Date().toISOString(), processing_batch: false })
        .eq('id', d.id).eq('status', 'scheduled');
    }

    // 2. Find dispatches with pending work
    const { data: pending, error: pendErr } = await supabase.rpc('get_dispatches_with_pending', { p_limit: 20 });
    if (pendErr) {
      console.error('get_dispatches_with_pending error:', pendErr);
      return new Response(JSON.stringify({ error: pendErr.message }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const spawned: { dispatchId: string; workers: number; pending: number }[] = [];

    for (const row of pending || []) {
      const dispatchId = (row as any).dispatch_id;
      const pendingCount = Number((row as any).pending_count) || 0;
      const desired = Math.min(
        MAX_WORKERS_PER_DISPATCH,
        Math.max(1, Math.ceil(pendingCount / JOBS_PER_WORKER)),
      );

      for (let i = 0; i < desired; i++) {
        // Fire and forget — DO NOT await
        fetch(`${supabaseUrl}/functions/v1/dispatch-worker`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${serviceKey}`,
            'apikey': serviceKey,
          },
          body: JSON.stringify({ dispatchId }),
        }).catch(err => console.error(`worker spawn failed for ${dispatchId}:`, err));
      }

      spawned.push({ dispatchId, workers: desired, pending: pendingCount });
    }

    // 3. Finalize any dispatch that has no remaining work
    const { data: finalized } = await supabase.rpc('finalize_completed_dispatches');

    // 4. Retornos de disparo em lote (Item 1, 2026-12-11). Fila vazia = 1 leitura barata. Se havia trabalho,
    //    um segundo passe ~30 s depois, em segundo plano, sem novo cron. Erro aqui nunca afeta os disparos.
    const statusQueue = await applyStatusQueue(supabase);
    if (statusQueue && Number((statusQueue as any).picked) > 0) {
      const second = (async () => {
        await new Promise((r) => setTimeout(r, Math.max(0, 30_000 - (Date.now() - startedAt))));
        await applyStatusQueue(supabase);
      })();
      // deno-lint-ignore no-explicit-any
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(second);
    }

    return new Response(JSON.stringify({
      success: true,
      promoted: (due || []).length,
      spawned,
      finalized: finalized || 0,
      status_queue: statusQueue,
    }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (err) {
    console.error('orchestrator fatal:', err);
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}));
