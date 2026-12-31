import { withAccessLog } from "../_shared/withAccessLog.ts";
import { waitReplyBranches, waitReplyExpiresAt, continuationIndices } from "../_shared/automation-reply-branches.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendAutomationJob, type AutomationJobPayload } from "../_shared/automation-send.ts";
import { isOptedOut } from "../_shared/opt-out.ts";
import {
  anchoredRunAtMs,
  buildPurchaseGuard,
  cashbackVars,
  fetchActiveCashback,
  isPurchaseAnchored,
  lastPurchaseAt,
  type PurchaseGuard,
} from "../_shared/automation-context.ts";


const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(withAccessLog("automation-continue-flow", async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { flowId, phone, startFromStep, recipientData, whatsappNumberId } = await req.json();

    if (!flowId || !phone) {
      return new Response(JSON.stringify({ error: 'flowId and phone required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    console.log(`[continue-flow] Continuing flow ${flowId} for ${phone} from step ${startFromStep}`);

    // Etapa 3 — respeita descadastro ("PARAR"): nada é enviado nem enfileirado.
    if (await isOptedOut(supabase, phone)) {
      console.log(`[continue-flow] ${phone} está descadastrado (opt-out) — nada enviado`);
      return new Response(JSON.stringify({ success: true, skipped: true, reason: 'opted_out' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }



    const { data: steps } = await supabase
      .from('automation_steps')
      .select('*')
      .eq('flow_id', flowId)
      .order('step_order');

    if (!steps || steps.length === 0) {
      return new Response(JSON.stringify({ error: 'No steps' }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Collect all step IDs that are referenced as a branch target from ANY step.
    // These steps must ONLY be reached via an explicit branch — never via sequential flow.
    const branchTargetIds = new Set<string>();
    for (const s of steps) {
      const cfg = (s.action_config || {}) as any;
      const branches = cfg.buttonBranches || {};
      for (const v of Object.values(branches)) {
        if (typeof v === 'string') branchTargetIds.add(v);
      }
    }

    const rd = (recipientData || {}) as Record<string, string>;
    const firstName = rd.firstName || rd.name?.split(' ')[0] || 'Cliente';

    // Cashback continua válido quando o fluxo é retomado (clique em botão),
    // então as variáveis são recalculadas aqui — inclusive {{dias_para_expirar}}.
    const cbVars = cashbackVars(await fetchActiveCashback(supabase, phone));
    // Âncora "após a compra": data da última compra concluída do contato.
    const purchaseAnchor = await lastPurchaseAt(supabase, phone);

    function replaceVars(text: string): string {
      let out = text
        .replace(/__first_name__/g, firstName)
        .replace(/__full_name__/g, rd.name || 'Cliente')
        .replace(/__phone__/g, phone)
        .replace(/__email__/g, rd.email || '')
        .replace(/__city__/g, rd.city || '')
        .replace(/__state__/g, rd.state || '')
        .replace(/\{\{\s*(nome|primeiro_nome|first_name)\s*\}\}/gi, firstName)
        .replace(/\{\{\s*(nome_completo|full_name)\s*\}\}/gi, rd.name || 'Cliente')
        .replace(/\{\{\s*telefone\s*\}\}/gi, phone);
      for (const [k, v] of Object.entries(cbVars)) out = out.split(k).join(v);
      return out;
    }

    // ---------------------------------------------------------------------
    // ETAPA 1: nada é enviado em rajada aqui. Materializamos os blocos numa
    // fila (automation_message_queue) e apenas o PRIMEIRO bloco vai inline,
    // porque o cliente acabou de clicar e precisa de resposta imediata.
    // ---------------------------------------------------------------------
    const BLOCK_GAP_MS = 800;   // espaçamento entre blocos do mesmo step
    const STEP_GAP_MS = 500;    // espaçamento entre steps
    let cursorMs = 0;           // offset acumulado a partir de agora
    let firstSent = false;
    const queueRows: Record<string, unknown>[] = [];
    let activeGuard: PurchaseGuard | null = null;
    const rdWithGuard = () => ({
      ...(recipientData || {}),
      ...(activeGuard ? { __guard__: activeGuard } : {}),
    });

    async function emit(
      stepId: string,
      stepIndex: number,
      numberId: string | null | undefined,
      payload: AutomationJobPayload,
    ) {
      if (!firstSent && cursorMs === 0) {
        firstSent = true;
        try {
          await sendAutomationJob({ supabaseUrl, serviceKey: supabaseKey, supabase }, phone, numberId, payload, flowId);
          await supabase.from('automation_executions').insert({
            flow_id: flowId, step_id: stepId, status: 'success',
            result: { phone, action: `inline_${payload.kind}`, continued: true },
          });
        } catch (err) {
          console.error('[continue-flow] inline send failed, enfileirando:', String(err));
          queueRows.push({
            phone, flow_id: flowId, step_id: stepId, step_index: stepIndex,
            payload, whatsapp_number_id: numberId || null,
            recipient_data: rdWithGuard(),
            scheduled_at: new Date(Date.now() + 30_000).toISOString(),
          });
        }
        return;
      }
      queueRows.push({
        phone, flow_id: flowId, step_id: stepId, step_index: stepIndex,
        payload, whatsapp_number_id: numberId || null,
        recipient_data: rdWithGuard(),
        scheduled_at: new Date(Date.now() + cursorMs).toISOString(),
      });
    }

    const explicitRoute = continuationIndices(steps, Number(startFromStep));
    const route = explicitRoute || Array.from({ length: Math.max(0, steps.length - Number(startFromStep)) }, (_, offset) => Number(startFromStep) + offset);
    for (const i of route) {
      const step = steps[i];
      const config = step.action_config as Record<string, unknown> || {};

      // Stop if we reached a step that is a branch target of ANOTHER step (not the current entry point).
      // It must only be reached via its branch, never via sequential flow.
      if (!explicitRoute && i !== startFromStep && branchTargetIds.has(step.id)) {
        console.log(`[continue-flow] Stopping at step ${i} (${step.id}) — it's a branch target of another step`);
        break;
      }

      // Nó "Comprou?": a condição é reavaliada pelo worker na hora do envio.
      if (step.action_type === 'condition_purchase') {
        activeGuard = buildPurchaseGuard(config, purchaseAnchor || new Date().toISOString());
        continue;
      }

      // Delay configurado no step: agora vira offset de agendamento (sem bloquear a função)
      if (step.delay_seconds > 0) {
        if (isPurchaseAnchored(config)) {
          // "X dias após a compra": prazo absoluto — clicar num botão não reinicia.
          const runAt = anchoredRunAtMs(purchaseAnchor, step.delay_seconds);
          if (runAt !== null) cursorMs = Math.max(cursorMs, runAt - Date.now());
          else cursorMs += step.delay_seconds * 1000;
        } else {
          cursorMs += step.delay_seconds * 1000;
        }
      }


      // If we hit another wait_for_reply, create a new pending reply and stop
      if (step.action_type === 'wait_for_reply') {
        const timeoutHours = (config.timeoutHours as number) || 24;
        const expiresAt = waitReplyExpiresAt(config);
        await supabase.from('automation_pending_replies').insert({
          phone,
          flow_id: flowId,
          pending_step_index: i + 1, // points to the step AFTER wait_for_reply
          step_id: step.id,
          button_branches: waitReplyBranches(config, steps[i + 1]?.id),
          whatsapp_number_id: whatsappNumberId,
          recipient_data: recipientData || {},
          expires_at: expiresAt,
        });
        console.log(`[continue-flow] Created pending reply at step ${i} for ${phone}, expires: ${expiresAt}`);
        break;
      }

      if (step.action_type === 'delay') {
        continue; // delay já contabilizado no cursor
      }

      const sendNumberId = (config.whatsappNumberId as string) || whatsappNumberId;

      if (step.action_type === 'send_template') {
        const templateName = config.templateName as string;
        if (!templateName) continue;

        const components: unknown[] = [];

        if (config.headerMediaUrl) {
          const isVideo = /\.(mp4|mov|avi|webm)/i.test(config.headerMediaUrl as string);
          const headerType = isVideo ? 'video' : 'image';
          components.push({
            type: 'HEADER',
            parameters: [{ type: headerType, [headerType]: { link: config.headerMediaUrl } }],
          });
        }

        const templateVars = config.templateVars as Record<string, string> | undefined;
        if (templateVars && Object.keys(templateVars).length > 0) {
          const bodyParams = Object.keys(templateVars)
            .sort((a, b) => parseInt(a) - parseInt(b))
            .map(k => ({ type: 'text', text: replaceVars(templateVars[k]) }));
          components.push({ type: 'BODY', parameters: bodyParams });
        }

        const buttonVars = config.buttonVars as Record<string, string> | undefined;
        if (buttonVars && Object.keys(buttonVars).length > 0) {
          Object.keys(buttonVars).forEach(idx => {
            components.push({
              type: 'BUTTON', sub_type: 'url', index: parseInt(idx),
              parameters: [{ type: 'text', text: buttonVars[idx] }],
            });
          });
        }

        await emit(step.id, i, sendNumberId, {
          kind: 'template',
          templateName,
          language: (config.language as string) || 'pt_BR',
          components,
        });

        // If template has buttonBranches, create pending reply and stop
        if (config.quickReplyButtons?.length > 0 && config.buttonBranches) {
          const textBranches: Record<string, string> = {};
          const qrButtons = config.quickReplyButtons as string[];
          const branches = config.buttonBranches as Record<string, string>;
          for (const [handleId, targetStepId] of Object.entries(branches)) {
            if (handleId === 'btn-timeout') {
              textBranches['__timeout__'] = targetStepId;
            } else {
              const idx = parseInt(handleId.replace('btn-', ''));
              if (qrButtons[idx]) {
                textBranches[qrButtons[idx].toLowerCase()] = targetStepId;
              }
            }
          }
          await supabase.from('automation_pending_replies').insert({
            phone, flow_id: flowId, pending_step_index: i + 1,
            step_id: step.id, button_branches: textBranches,
            whatsapp_number_id: sendNumberId || null,
            recipient_data: recipientData || {},
          });
          console.log(`[continue-flow] Created pending reply for button branches at step ${i}, next=${i + 1}`);
          break;
        }
      }

      if (step.action_type === 'send_text') {
        // Build block list (backwards-compatible: legacy single message + mediaUrl as 1 or 2 blocks)
        const rawBlocks: any[] = Array.isArray(config.blocks) && (config.blocks as any[]).length > 0
          ? (config.blocks as any[])
          : [
              ...((config.message as string) ? [{ type: 'text', message: config.message }] : []),
              ...(config.mediaUrl ? [{ type: (config.mediaType as string) || 'document', mediaUrl: config.mediaUrl, mediaType: config.mediaType }] : []),
            ];
        const interactiveButtons = (config.interactiveButtons as string[]) || [];
        const hasButtons = interactiveButtons.length > 0;

        if (rawBlocks.length === 0 && !hasButtons) continue;

        // If buttons present, last text block becomes interactive body
        let lastTextIdxForInteractive = -1;
        if (hasButtons) {
          for (let bi = rawBlocks.length - 1; bi >= 0; bi--) {
            if (rawBlocks[bi].type === 'text' || rawBlocks[bi].message) { lastTextIdxForInteractive = bi; break; }
          }
        }

        for (let bi = 0; bi < rawBlocks.length; bi++) {
          const blk = rawBlocks[bi];
          const isLastInteractive = hasButtons && bi === lastTextIdxForInteractive;
          if (isLastInteractive) {
            await emit(step.id, i, sendNumberId, {
              kind: 'interactive',
              body: replaceVars(blk.message || '') || '👇',
              buttons: interactiveButtons,
            });
          } else {
            const blkType = blk.type || (blk.mediaUrl ? (blk.mediaType || 'document') : 'text');
            await emit(step.id, i, sendNumberId, {
              kind: 'text',
              message: replaceVars(blk.message || ''),
              mediaUrl: blk.mediaUrl,
              mediaType: blk.mediaType || (blkType !== 'text' ? blkType : undefined),
              type: blk.mediaUrl ? blkType : 'text',
            });
          }
          if (bi < rawBlocks.length - 1) cursorMs += BLOCK_GAP_MS;
        }

        // If buttons present and branches configured, register pending reply and stop
        if (hasButtons && config.buttonBranches && Object.keys(config.buttonBranches as object).length > 0) {
          const textBranches: Record<string, string> = {};
          const branches = config.buttonBranches as Record<string, string>;
          for (const [handleId, targetStepId] of Object.entries(branches)) {
            const idx = parseInt(handleId.replace('btn-', ''));
            if (!isNaN(idx) && interactiveButtons[idx]) {
              textBranches[interactiveButtons[idx].toLowerCase()] = targetStepId;
            }
          }
          await supabase.from('automation_pending_replies').insert({
            phone, flow_id: flowId, pending_step_index: i + 1,
            step_id: step.id, button_branches: textBranches,
            whatsapp_number_id: sendNumberId || null,
            recipient_data: recipientData || {},
          });
          console.log(`[continue-flow] send_text+buttons created pending reply at step ${i}, next=${i + 1}`);
          break;
        }
      }

      if (step.action_type === 'add_tag') {
        console.log(`[continue-flow] Tag: ${JSON.stringify(config.tags)}`);
      }

      // Handle AI response step: create AI session (the webhook will auto-respond on subsequent messages)
      if (step.action_type === 'ai_response') {
        const prompt = (config.prompt as string) || '';
        const maxInteractions = (config.maxInteractions as number) || 5;
        const aiNumberId = (config.whatsappNumberId as string) || whatsappNumberId;

        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await supabase.from('automation_ai_sessions').upsert({
          phone,
          prompt,
          is_active: true,
          max_messages: maxInteractions,
          messages_sent: 0,
          expires_at: expiresAt,
          whatsapp_number_id: aiNumberId,
          flow_id: flowId,
        }, { onConflict: 'phone' });

        // Generate first AI response immediately (since the customer just replied, we're in the 24h window)
        const aiRes = await fetch(`${supabaseUrl}/functions/v1/automation-ai-respond`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt, phone, enableRouting: true, enableTracking: true, whatsappNumberId: aiNumberId, flowId }),
        });
        const aiData = await aiRes.json();

        if (aiRes.ok && aiData.reply) {
          await emit(step.id, i, aiNumberId, { kind: 'text', message: `${aiData.reply}` });
        }

        await supabase.from('automation_executions').insert({
          flow_id: flowId, step_id: step.id, status: 'success',
          result: { phone, action: 'ai_response', replied: !!aiData?.reply, continued: true },
        });

        console.log(`[continue-flow] AI session created for ${phone}, replied=${!!aiData?.reply}`);
        // After AI response, the session handles further messages via the router
        break;
      }

      cursorMs += STEP_GAP_MS;
    }

    // Persist queue (idempotente: índice único por phone+flow+step+scheduled_at)
    let queued = 0;
    if (queueRows.length > 0) {
      const { data: inserted, error: qErr } = await supabase
        .from('automation_message_queue')
        .upsert(queueRows, { onConflict: 'phone,flow_id,step_id,scheduled_at', ignoreDuplicates: true })
        .select('id');
      if (qErr) console.error('[continue-flow] queue insert error:', qErr);
      queued = inserted?.length ?? 0;
    }

    console.log(`[continue-flow] inline=${firstSent ? 1 : 0} queued=${queued} for ${phone}`);

    return new Response(JSON.stringify({ success: true, inlineSent: firstSent, queued }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[continue-flow] Error:', error);
    return new Response(JSON.stringify({ error: String(error) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}));
