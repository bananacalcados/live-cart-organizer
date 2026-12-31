import { withAccessLog } from "../_shared/withAccessLog.ts";
// automation-queue-worker
// Consome public.automation_message_queue: instâncias não oficiais de forma
// SEQUENCIAL, com espaçamento + jitter e teto de mensagens/minuto; a instância
// oficial (Meta) em paralelo por conversa, com teto próprio. Rodado por pg_cron a cada minuto.
//
// Nenhuma automação fala direto com a Cloud API: o continue-flow enfileira e
// este worker envia no ritmo controlado.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isAuthorizedCron, unauthorizedResponse } from "../_shared/cron-guard.ts";
import { sendAutomationJob, isTerminalSendError } from "../_shared/automation-send.ts";
import { loadBlockedSuffixes, isBlocked } from "../_shared/blocked-guard.ts";
import { guardBlocks, readGuard } from "../_shared/automation-context.ts";
import { isOfficialProvider, splitLanes, runPool } from "../_shared/automation-queue-lanes.ts";


const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const MAX_ATTEMPTS = 3;
const LEASE_SECONDS = 120;
const RUN_BUDGET_MS = 50_000;

// Teto global folgado (não travar respostas de live). Ajustável em app_settings.
const DEFAULT_PER_MINUTE = 60;
// Instância oficial (Meta): respostas a quem clicou saem em paralelo.
const DEFAULT_OFFICIAL_PER_MINUTE = 300;
const OFFICIAL_CONCURRENCY = 10;
const DEFAULT_JITTER_MIN_MS = 250;
const DEFAULT_JITTER_MAX_MS = 900;

// Etapa 2 — ritmo por contato
const DEFAULT_MIN_GAP_SECONDS = 45;        // intervalo mínimo entre msgs p/ o mesmo contato
const DEFAULT_ACTIVE_GAP_SECONDS = 10;     // cliente respondeu recentemente → conversa ativa
const DEFAULT_ACTIVE_WINDOW_MIN = 30;      // janela que define "conversa ativa"
const DEFAULT_DAILY_CAP = 8;
const DEFAULT_WEEKLY_CAP = 20;
const DEFAULT_QUIET_START = 22;            // 22h
const DEFAULT_QUIET_END = 8;               // 08h
const MAX_RESCHEDULES = 40;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readSetting(supabase: any, key: string, fallback: number): Promise<number> {
  try {
    const { data } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
    const n = Number(data?.value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  } catch (_e) {
    return fallback;
  }
}

/** Hora atual em São Paulo (0-23). */
function spHour(d = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      hour: "2-digit",
      hour12: false,
    }).format(d),
  ) % 24;
}

function isQuietHour(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** Próximo instante fora da janela de silêncio (início do horário permitido em SP). */
function nextAllowedAfterQuiet(end: number): Date {
  const now = new Date();
  for (let i = 0; i <= 48; i++) {
    const cand = new Date(now.getTime() + i * 30 * 60 * 1000);
    if (spHour(cand) === end) return cand;
  }
  return new Date(now.getTime() + 60 * 60 * 1000);
}

/** Reagenda um job sem consumir tentativa. */
async function reschedule(
  supabase: any,
  job: any,
  when: Date,
  reason: string,
) {
  await supabase
    .from("automation_message_queue")
    .update({
      status: "pending",
      locked_by: null,
      locked_until: null,
      scheduled_at: when.toISOString(),
      attempts: Math.max(0, (job.attempts || 1) - 1),
      reschedule_count: (job.reschedule_count || 0) + 1,
      last_error: reason,
    })
    .eq("id", job.id);
}


Deno.serve(withAccessLog("automation-queue-worker", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  if (!(await isAuthorizedCron(req))) return unauthorizedResponse(corsHeaders);

  const supabase = createClient(supabaseUrl, serviceKey);
  const workerId = `w-${crypto.randomUUID().slice(0, 8)}`;
  const startedAt = Date.now();

  try {
    // Pausa de emergência global (usada nas próximas etapas / operação manual)
    const { data: paused } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "automation_queue_paused")
      .maybeSingle();
    if (paused?.value === "true" || paused?.value === true) {
      return new Response(JSON.stringify({ success: true, paused: true, sent: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Envio que ficou "em andamento" com as tentativas esgotadas (execução
    // interrompida no meio) nunca mais seria retomado: vira falha visível em vez
    // de ficar parado em silêncio, e libera os blocos seguintes do contato.
    await supabase
      .from("automation_message_queue")
      .update({ status: "failed", last_error: "worker_interrompido", locked_by: null, locked_until: null })
      .eq("status", "sending")
      .gte("attempts", MAX_ATTEMPTS)
      .lt("locked_until", new Date().toISOString());

    const perMinute = await readSetting(supabase, "automation_queue_per_minute", DEFAULT_PER_MINUTE);
    const jitterMin = await readSetting(supabase, "automation_queue_jitter_min_ms", DEFAULT_JITTER_MIN_MS);
    const jitterMax = await readSetting(supabase, "automation_queue_jitter_max_ms", DEFAULT_JITTER_MAX_MS);
    const minGap = await readSetting(supabase, "automation_contact_min_gap_seconds", DEFAULT_MIN_GAP_SECONDS);
    const activeGap = await readSetting(supabase, "automation_contact_active_gap_seconds", DEFAULT_ACTIVE_GAP_SECONDS);
    const activeWindowMin = await readSetting(supabase, "automation_contact_active_window_minutes", DEFAULT_ACTIVE_WINDOW_MIN);
    const dailyCap = await readSetting(supabase, "automation_contact_daily_cap", DEFAULT_DAILY_CAP);
    const weeklyCap = await readSetting(supabase, "automation_contact_weekly_cap", DEFAULT_WEEKLY_CAP);
    const quietStart = await readSetting(supabase, "automation_quiet_hours_start", DEFAULT_QUIET_START);
    const quietEnd = await readSetting(supabase, "automation_quiet_hours_end", DEFAULT_QUIET_END);
    const baseGapMs = Math.floor(60_000 / Math.max(1, perMinute));
    const officialPerMinute = await readSetting(supabase, "automation_queue_official_per_minute", DEFAULT_OFFICIAL_PER_MINUTE);

    // Supressão cross-instância: bloqueados + descadastrados ("PARAR")
    const suppressed = await loadBlockedSuffixes(supabase, 'marketing');



    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let deferred = 0;
    let capped = 0;


    let processed = 0;
    const PROCESS_LIMIT = Math.max(perMinute * 5, officialPerMinute * 2, 100);

    // Um job: silêncio, ritmo do contato, condição e envio. O claim só entrega o
    // bloco mais antigo de cada contato, então jobs do mesmo lote são de
    // conversas diferentes e podem andar em paralelo sem inverter a ordem.
    const laneCount = { official: 0, unofficial: 0 };
    const processJob = async (job: any, lane: "official" | "unofficial"): Promise<void> => {
      processed++;

      if (Date.now() - startedAt > RUN_BUDGET_MS) {
        // devolve para a fila sem consumir tentativa extra
        await supabase
          .from("automation_message_queue")
          .update({ status: "pending", locked_by: null, locked_until: null, attempts: Math.max(0, (job.attempts || 1) - 1) })
          .eq("id", job.id);
        return;
      }

      // Contato bloqueado (qualquer instância) ou descadastrado ("PARAR") → skip
      if (isBlocked(suppressed, job.phone)) {
        await supabase
          .from("automation_message_queue")
          .update({ status: "skipped", skip_reason: "blocked_or_opt_out", last_error: "blocked_or_opt_out", locked_by: null, locked_until: null })
          .eq("id", job.id);
        skipped++;
        return;
      }


      // --- Etapa 2a: janela de silêncio (22h–08h SP) → reagenda, não descarta
      if (isQuietHour(spHour(), quietStart, quietEnd)) {
        await reschedule(supabase, job, nextAllowedAfterQuiet(quietEnd), "quiet_hours");
        deferred++;
        return;
      }

      // --- Etapa 2b: conversa ativa reduz o intervalo mínimo exigido
      let gapSeconds = minGap;
      try {
        const since = new Date(Date.now() - activeWindowMin * 60 * 1000).toISOString();
        const { data: inbound } = await supabase
          .from("whatsapp_messages")
          .select("id")
          .eq("phone", job.phone)
          .eq("direction", "incoming")
          .gte("created_at", since)
          .limit(1);
        if (inbound && inbound.length > 0) gapSeconds = activeGap;
      } catch (_e) {
        // sem histórico acessível → mantém o intervalo padrão (mais conservador)
      }

      // --- Etapa 2c: gate atômico de ritmo + teto por contato
      const { data: gateRows, error: gateErr } = await supabase.rpc("automation_pacing_gate", {
        p_phone: job.phone,
        p_min_gap_seconds: gapSeconds,
        p_daily_cap: dailyCap,
        p_weekly_cap: weeklyCap,
      });
      if (gateErr) {
        console.error("[automation-queue-worker] pacing gate error:", gateErr);
        await reschedule(supabase, job, new Date(Date.now() + 60_000), "pacing_gate_error");
        deferred++;
        return;
      }
      const gate = Array.isArray(gateRows) ? gateRows[0] : gateRows;
      const decision = gate?.decision ?? "allow";

      if (decision === "cap_daily" || decision === "cap_weekly") {
        await supabase
          .from("automation_message_queue")
          .update({
            status: "skipped",
            skip_reason: decision,
            last_error: `contact_cap:${decision} (dia=${gate?.sent_today ?? "?"}, 7d=${gate?.sent_7d ?? "?"})`,
            locked_by: null,
            locked_until: null,
          })
          .eq("id", job.id);
        capped++;
        return;
      }

      if (decision === "wait") {
        if ((job.reschedule_count || 0) >= MAX_RESCHEDULES) {
          await supabase
            .from("automation_message_queue")
            .update({
              status: "skipped",
              skip_reason: "max_reschedules",
              last_error: "reagendado demais aguardando intervalo do contato",
              locked_by: null,
              locked_until: null,
            })
            .eq("id", job.id);
          skipped++;
          return;
        }
        const waitSec = Math.max(5, Number(gate?.retry_after_seconds ?? gapSeconds));
        const jitterSec = Math.floor(Math.random() * 15);
        await reschedule(supabase, job, new Date(Date.now() + (waitSec + jitterSec) * 1000), "contact_min_gap");
        deferred++;
        return;
      }

      // Nó "Comprou?": condição reavaliada agora, na hora do envio.
      const guard = readGuard(job.recipient_data);
      if (await guardBlocks(supabase, job.phone, guard)) {
        await supabase
          .from("automation_message_queue")
          .update({
            status: "skipped",
            skip_reason: "condition_purchase",
            locked_by: null,
            locked_until: null,
          })
          .eq("id", job.id);
        skipped++;
        return;
      }


      try {
        await sendAutomationJob(
          { supabaseUrl, serviceKey, supabase },
          job.phone,
          job.whatsapp_number_id,
          job.payload,
          job.flow_id,
        );
        await supabase
          .from("automation_message_queue")
          .update({ status: "sent", sent_at: new Date().toISOString(), locked_by: null, locked_until: null, last_error: null })
          .eq("id", job.id);
        sent++; laneCount[lane]++;

        if (job.flow_id) {
          await supabase.from("automation_executions").insert({
            flow_id: job.flow_id,
            step_id: job.step_id,
            status: "success",
            result: { phone: job.phone, action: `queue_${job.payload?.kind}`, queued: true },
          });
        }
      } catch (err) {
        const msg = String(err);
        // Porteiro não conseguiu consultar a Meta: não é falha da mensagem, tenta de novo sem gastar tentativa.
        const gateRetry = msg.includes('"TEMPLATE_GATE"') && msg.includes('"retryable":true');
        const terminal = !gateRetry && (isTerminalSendError(msg) || (job.attempts || 1) >= MAX_ATTEMPTS);
        // devolve a cota reservada no gate, já que a mensagem não saiu
        try {
          await supabase.rpc("automation_pacing_release", { p_phone: job.phone });
        } catch (_e) { /* noop */ }
        await supabase
          .from("automation_message_queue")
          .update({
            status: terminal ? "failed" : "pending",
            last_error: msg.slice(0, 500),
            locked_by: null,
            locked_until: null,
            ...(gateRetry ? { attempts: Math.max(0, (job.attempts || 1) - 1) } : {}),
            // backoff simples quando ainda há retry
            scheduled_at: terminal
              ? job.scheduled_at
              : new Date(Date.now() + 3 * 60 * 1000 * (job.attempts || 1)).toISOString(),
          })
          .eq("id", job.id);
        failed++; laneCount[lane]++;
        console.error(`[automation-queue-worker] job ${job.id} failed (terminal=${terminal}):`, msg);
      }
    };

    const providerById = new Map<string, string>();
    const laneOf = async (job: any): Promise<boolean> => {
      const id = job.whatsapp_number_id as string | null;
      if (!id) return true;
      if (!providerById.has(id)) {
        const { data } = await supabase.from("whatsapp_numbers").select("provider").eq("id", id).maybeSingle();
        providerById.set(id, String(data?.provider || "meta"));
      }
      return isOfficialProvider(providerById.get(id));
    };

    while (Date.now() - startedAt < RUN_BUDGET_MS && laneCount.unofficial < perMinute && laneCount.official < officialPerMinute && processed < PROCESS_LIMIT) {
      const batchSize = 40;

      const { data: jobs, error: claimErr } = await supabase.rpc("claim_automation_queue_jobs", {
        p_worker_id: workerId,
        p_batch_size: batchSize,
        p_lease_seconds: LEASE_SECONDS,
        p_max_attempts: MAX_ATTEMPTS,
      });

      if (claimErr) {
        console.error("[automation-queue-worker] claim error:", claimErr);
        break;
      }
      if (!jobs || jobs.length === 0) {
        // Nada vencido agora. Se houver bloco que vence ainda dentro desta
        // execução (ex.: próximo bloco aguardando o intervalo de 10s do
        // contato), espera um pouco em vez de deixar para o próximo minuto.
        const horizon = new Date(startedAt + RUN_BUDGET_MS - 3000).toISOString();
        const { data: soon } = await supabase
          .from("automation_message_queue")
          .select("id")
          .eq("status", "pending")
          .lte("scheduled_at", horizon)
          .limit(1);
        if (!soon || soon.length === 0) break;
        await sleep(3000);
        continue;
      }

      const officialFlags = new Map<string, boolean>();
      for (const job of jobs as any[]) officialFlags.set(job.id, await laneOf(job));
      const lanes = splitLanes(jobs as any[], (j) => officialFlags.get(j.id) === true);

      await Promise.all([
        // Instância oficial: até OFFICIAL_CONCURRENCY conversas ao mesmo tempo.
        runPool(lanes.official, OFFICIAL_CONCURRENCY, async (job) => {
          await processJob(job, "official");
          await sleep(100 + Math.random() * 200);
        }),
        // Não oficiais: uma a uma, com intervalo + jitter (anti-ban), como sempre.
        (async () => {
          for (const job of lanes.unofficial) {
            await processJob(job, "unofficial");
            const jitter = jitterMin + Math.random() * Math.max(0, jitterMax - jitterMin);
            await sleep(baseGapMs + jitter);
          }
        })(),
      ]);
    }

    const { data: pending } = await supabase.rpc("automation_queue_pending_count");

    return new Response(
      JSON.stringify({ success: true, worker: workerId, sent, failed, skipped, deferred, capped, pending: pending ?? null }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );

  } catch (err) {
    console.error("[automation-queue-worker] fatal:", err);
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}));
