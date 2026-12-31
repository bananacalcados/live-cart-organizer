import { withAccessLog } from "../_shared/withAccessLog.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isAuthorizedCron, unauthorizedResponse } from "../_shared/cron-guard.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(withAccessLog("cron-automation-timeouts", async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  if (!(await isAuthorizedCron(req))) return unauthorizedResponse(corsHeaders);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // ──── RECOVERY: resume stale automation dispatch jobs (no heartbeat in >90s)
    // IMPORTANTE: só retoma jobs RECENTES (últimas 6h). Jobs antigos travados em
    // "running" são abandonados — retomá-los dispara campanhas velhas sem pedido.
    try {
      const staleThreshold = new Date(Date.now() - 90_000).toISOString();
      const maxAgeThreshold = new Date(Date.now() - 6 * 60 * 60_000).toISOString();

      // 1) Abandona jobs antigos (mais de 6h) presos em running
      const { data: abandoned } = await supabase
        .from('automation_dispatch_jobs')
        .update({ status: 'abandoned', error_message: 'Job expirado (>6h sem conclusão) — não retomado automaticamente' })
        .eq('status', 'running')
        .lt('started_at', maxAgeThreshold)
        .select('id');
      if (abandoned?.length) console.log('[recovery] abandoned stale old jobs', abandoned.map(a => a.id));

      // 2) Retoma apenas jobs recentes
      const { data: staleJobs } = await supabase
        .from('automation_dispatch_jobs')
        .select('id')
        .eq('status', 'running')
        .lt('heartbeat_at', staleThreshold)
        .gte('started_at', maxAgeThreshold)
        .limit(10);
      for (const j of (staleJobs || [])) {
        console.log(`[recovery] Resuming stale automation dispatch job ${j.id}`);
        fetch(`${supabaseUrl}/functions/v1/automation-dispatch-audience`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobId: j.id }),
        }).catch(err => console.error('[recovery] failed to kick job', j.id, err));
      }
    } catch (e) { console.error('[recovery] error scanning stale jobs', e); }


    // Find all expired pending replies that are still active
    const { data: expired } = await supabase
      .from('automation_pending_replies')
      .select('*')
      .eq('is_active', true)
      .lte('expires_at', new Date().toISOString())
      .limit(100);

    if (!expired || expired.length === 0) {
      return new Response(JSON.stringify({ processed: 0 }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    console.log(`[cron-automation-timeouts] Found ${expired.length} expired pending replies`);

    let processed = 0;
    for (const pending of expired) {
      try {
        // Mark as consumed
        const { data: claimed, error: claimError } = await supabase.from('automation_pending_replies')
          .update({ is_active: false })
          .eq('id', pending.id).eq('is_active', true)
          .lte('expires_at', new Date().toISOString()).select('id').maybeSingle();
        if (claimError) throw claimError;
        if (!claimed) continue;

        const branches = (pending.button_branches || {}) as Record<string, string>;
        const timeoutAction = branches.__timeout__ ? 'continue' : (branches.__timeout_action__ || 'cancel');
        const timeoutMessage = branches.__timeout_message__ || '';
        const timeoutTemplate = branches.__timeout_template__ || '';
        const timeoutTag = branches.__timeout_tag__ || '';
        const phone = pending.phone;
        const numberId = pending.whatsapp_number_id;

        console.log(`[timeout] ${phone} — action: ${timeoutAction}`);

        if (timeoutAction === 'cancel') {
          // Just cancel, do nothing
          processed++;
          continue;
        }

        if (timeoutAction === 'send_text' && timeoutMessage) {
          // Resolve variáveis ({{nome}} etc.) com os dados da cliente — antes
          // o texto saía cru, com "{{nome}}" literal.
          const rd = (pending.recipient_data || {}) as Record<string, string>;
          let fullName = String(rd.name || '').trim();
          if (!fullName) {
            try {
              const { data: cc } = await supabase.from('chat_contacts')
                .select('custom_name, display_name')
                .like('phone', `%${phone.slice(-8)}`)
                .limit(1).maybeSingle();
              fullName = String(cc?.custom_name || cc?.display_name || '').trim();
            } catch (_e) { /* ignora */ }
          }
          const cap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;
          const first = cap(String(rd.firstName || fullName.split(/\s+/)[0] || '').trim()) || 'Cliente';
          const full = fullName || 'Cliente';
          const text = timeoutMessage
            .replace(/__first_name__/g, first)
            .replace(/__full_name__/g, full)
            .replace(/__phone__/g, phone)
            .replace(/__email__/g, rd.email || '')
            .replace(/__city__/g, rd.city || '')
            .replace(/__state__/g, rd.state || '')
            .replace(/\{\{\s*(nome|primeiro_nome|first_name)\s*\}\}/gi, first)
            .replace(/\{\{\s*(nome_completo|full_name)\s*\}\}/gi, full)
            .replace(/\{\{\s*telefone\s*\}\}/gi, phone);
          await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone, message: text, whatsappNumberId: numberId }),
          });
        }

        if (timeoutAction === 'send_template' && timeoutTemplate) {
          await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send-template`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              phone,
              templateName: timeoutTemplate,
              language: 'pt_BR',
              sendKind: 'automacao',
              sendOrigin: { kind: 'flow', id: pending.flow_id },
              whatsappNumberId: numberId,
            }),
          });
          console.log(`[timeout] ${phone} — sent template ${timeoutTemplate}`);
        }

        if (timeoutAction === 'add_tag' && timeoutTag) {
          // Add tag: read id+tags from crm_customers_v, then write to customers_unified
          const last8 = phone.slice(-8);
          const { data: customers } = await supabase
            .from('crm_customers_v')
            .select('id, phone, tags')
            .limit(500);

          if (customers) {
            const match = customers.find((c: any) => c.phone?.slice(-8) === last8);
            if (match) {
              const currentTags = (match.tags as string[]) || [];
              if (!currentTags.includes(timeoutTag)) {
                await (supabase.from('customers_unified') as any)
                  .update({ tags: [...currentTags, timeoutTag] })
                  .eq('id', match.id);
                console.log(`[timeout] Tagged ${phone} with "${timeoutTag}"`);
              }
            }
          }
        }

        // After timeout action, continue flow from next step if action isn't cancel
        if (timeoutAction !== 'cancel') {
          // Check if there's a __timeout__ branch target from button branches
          const timeoutBranchTarget = branches.__timeout__;
          if (timeoutBranchTarget) {
            const { data: flowSteps } = await supabase
              .from('automation_steps')
              .select('id, step_order')
              .eq('flow_id', pending.flow_id)
              .order('step_order');

            if (flowSteps) {
              const targetIdx = flowSteps.findIndex(s => s.id === timeoutBranchTarget);
              if (targetIdx >= 0) {
                fetch(`${supabaseUrl}/functions/v1/automation-continue-flow`, {
                  method: 'POST',
                  headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    flowId: pending.flow_id,
                    phone,
                    startFromStep: targetIdx,
                    recipientData: pending.recipient_data,
                    whatsappNumberId: numberId,
                  }),
                }).catch(err => console.error('continue-flow error:', err));
              }
            }
          }
        }

        processed++;
      } catch (err) {
        console.error(`[timeout] Error processing ${pending.phone}:`, err);
      }
    }

    return new Response(JSON.stringify({ processed, total: expired.length }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[cron-automation-timeouts] Error:', error);
    return new Response(JSON.stringify({ error: String(error) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}));
