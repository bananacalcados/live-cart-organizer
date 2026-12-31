import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { waitReplyBranches, waitReplyExpiresAt, continuationIndices } from "../_shared/automation-reply-branches.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { loadBlockedSuffixes, isBlocked } from "../_shared/blocked-guard.ts";
import { tagTrackedComponents } from "../_shared/tracked-links.ts";
import { checkTemplateGate, type GateResult } from "../_shared/template-gate.ts";
import { parseAudienceRules, rfmLoadMode, effectiveLastPurchaseMs, passesPurchaseWindow, PURCHASE_STATUSES, type RecentSales } from "./audience-rules.ts";



const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function normalizePhone(rawPhone: string): string {
  let phone = rawPhone.replace(/\D/g, '');
  if (phone.length >= 10 && phone.length <= 11) {
    phone = '55' + phone;
  }
  if (phone.startsWith('55') && phone.length === 12) {
    const ddd = phone.substring(2, 4);
    const number = phone.substring(4);
    phone = '55' + ddd + '9' + number;
  }
  return phone;
}

async function fetchAllRows(supabase: ReturnType<typeof createClient>, table: string, columns: string, filters?: Record<string, unknown>): Promise<any[]> {
  const allData: any[] = [];
  const pageSize = 1000;
  let from = 0;
  let hasMore = true;
  while (hasMore) {
    let query = supabase.from(table).select(columns).range(from, from + pageSize - 1);
    if (filters) {
      for (const [key, value] of Object.entries(filters)) {
        if (Array.isArray(value) && value.length > 0) {
          query = query.in(key, value);
        }
      }
    }
    // Leads marcados como excluídos de disparo (já cliente / 7+ disparos sem compra) não entram.
    if (table === 'lp_leads') query = query.is('dispatch_excluded_reason', null);
    // Ordem fixa: sem ela a paginação pode pular ou repetir clientes.
    if (table === 'crm_customers_v') query = query.order('id', { ascending: true });
    const { data, error } = await query;
    if (error || !data || data.length === 0) { hasMore = false; break; }
    allData.push(...data);
    if (data.length < pageSize) hasMore = false;
    else from += pageSize;
  }
  return allData;
}

function buildAudience(
  rfmData: any[],
  leadsData: any[],
  filters: { selectedStates: string[]; selectedCities: string[]; selectedRegions: string[]; selectedGenders: string[]; selectedDdds: string[] },
  seenPhones: Set<string>
): Array<{ phone: string; name: string; email?: string; city?: string; state?: string }> {
  const audience: Array<{ phone: string; name: string; email?: string; city?: string; state?: string }> = [];

  for (const row of rfmData) {
    if (!row.phone) continue;
    if (row.opt_out_mass_dispatch) continue;
    if (filters.selectedStates.length > 0 && !filters.selectedStates.includes(row.state)) continue;
    if (filters.selectedCities.length > 0 && !filters.selectedCities.includes(row.city)) continue;
    if (filters.selectedRegions.length > 0 && !filters.selectedRegions.includes(row.region_type)) continue;
    if (filters.selectedGenders.length > 0 && !filters.selectedGenders.includes(row.gender)) continue;
    if (filters.selectedDdds.length > 0 && !filters.selectedDdds.includes(row.ddd)) continue;
    const phone = normalizePhone(row.phone);
    if (phone.length < 12 || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || 'Cliente';
    audience.push({ phone, name: fullName, email: row.email, city: row.city, state: row.state });
  }

  for (const row of leadsData) {
    if (!row.phone) continue;
    const phone = normalizePhone(row.phone);
    if (phone.length < 12 || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    audience.push({ phone, name: row.name || 'Cliente', email: row.email });
  }

  return audience;
}

// Exportado para os testes do porteiro chamarem a função sem abrir servidor.
export const handler = withAccessLog("automation-dispatch-audience", async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
// Fase 4 auth: funcionário com módulo ou chamada interna (service_role + x-internal-call).
{ const denied = await requireStaffOrInternal(req, ["marketing","events"], false); if (denied) return denied; }

  const startTime = Date.now();
  const MAX_RUNTIME_MS = 50000;

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { flowId: flowIdRaw, dryRun, offset: offsetRaw = 0, batchSize: batchSizeRaw = 2000, jobId } = await req.json();
    let flowId = flowIdRaw;
    let offset = offsetRaw;
    let batchSize = batchSizeRaw;

    // If jobId is provided, load progress from DB (server-side resume)
    let job: any = null;
    if (jobId) {
      const { data: jobRow } = await supabase.from('automation_dispatch_jobs').select('*').eq('id', jobId).single();
      if (!jobRow) {
        return new Response(JSON.stringify({ error: 'Job not found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      job = jobRow;
      if (job.status === 'paused' || job.status === 'done' || job.status === 'error' || job.status === 'abandoned') {
        return new Response(JSON.stringify({ success: true, jobStopped: true, status: job.status }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      // Trava de segurança: nunca retomar job com mais de 6h (evita disparar campanha antiga)
      const startedAt = job.started_at ? new Date(job.started_at).getTime() : Date.now();
      if (Date.now() - startedAt > 6 * 60 * 60_000) {
        await supabase.from('automation_dispatch_jobs')
          .update({ status: 'abandoned', error_message: 'Job expirado (>6h) — retomada bloqueada' })
          .eq('id', jobId);
        return new Response(JSON.stringify({ success: true, jobStopped: true, status: 'abandoned' }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      flowId = job.flow_id;
      offset = job.current_offset;
      batchSize = job.batch_size;
      // mark heartbeat
      await supabase.from('automation_dispatch_jobs').update({ status: 'running', heartbeat_at: new Date().toISOString() }).eq('id', jobId);
    }

    if (!flowId) {
      return new Response(JSON.stringify({ error: 'flowId is required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fetch flow
    const { data: flow } = await supabase
      .from('automation_flows')
      .select('*')
      .eq('id', flowId)
      .single();

    if (!flow) {
      return new Response(JSON.stringify({ error: 'Flow not found' }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const triggerConfig = (flow.trigger_config || {}) as Record<string, unknown>;
    const audienceSource = (triggerConfig.audience_source as string) || 'rfm';
    const selectedRfmSegments = (triggerConfig.audience_rfm_segments as string[]) || [];
    const rfmSelectAll = triggerConfig.audience_rfm_all as boolean ?? false;
    const selectedCampaigns = (triggerConfig.audience_campaigns as string[]) || [];
    const selectedStates = (triggerConfig.audience_states as string[]) || [];
    const selectedCities = (triggerConfig.audience_cities as string[]) || [];
    const selectedRegions = (triggerConfig.audience_regions as string[]) || [];
    const selectedGenders = (triggerConfig.audience_genders as string[]) || [];
    const whatsappInstances = (triggerConfig.whatsapp_instances as string[]) || [];
    const presetKeys = (triggerConfig.audience_rfm_preset_keys as string[]) || [];
    const cooldownDays = Math.max(0, parseInt(String(triggerConfig.audience_cooldown_days ?? 0)) || 0);
    const rules = parseAudienceRules(triggerConfig);

    // Jobs encadeados: a audiência é montada UMA vez e guardada em
    // automation_dispatch_job_audience; os lotes seguintes só leem a fila.
    const useCache = !!(jobId && !dryRun);
    let fullAudience: any[] = [];
    let totalAudience = 0;
    let alreadySentCount = 0;
    if (!useCache || !job?.audience_cached_at) {
    // Fetch already-sent phones for this flow to avoid duplicates
    const alreadySentRows = await fetchAllRows(supabase, 'automation_dispatch_sent', 'phone', { flow_id: [flowId] });
    const seenPhones = new Set<string>(alreadySentRows.map((r: any) => r.phone));
    alreadySentCount = seenPhones.size;
    console.log(`[dispatch] Already sent to ${alreadySentCount} phones for this flow`);

    // Cooldown filter: exclude phones that received MASS DISPATCHES (broadcasts or other automations) in the last N days.
    // Only mass dispatches count — not 1:1 chat replies or transactional outgoing messages.
    if (cooldownDays > 0) {
      const sinceIso = new Date(Date.now() - cooldownDays * 24 * 60 * 60 * 1000).toISOString();
      const pageSize = 1000;
      let cooldownAdded = 0;
      let totalRows = 0;

      // 1) Broadcast dispatches → dispatch_recipients joined to dispatch_history by started_at >= sinceIso
      try {
        // Fetch dispatch_history ids in window
        const { data: recentDispatches } = await supabase
          .from('dispatch_history')
          .select('id')
          .gte('started_at', sinceIso);
        const dispatchIds = (recentDispatches || []).map((d: any) => d.id);
        if (dispatchIds.length > 0) {
          // Page through recipients in chunks of dispatch ids (IN clause) to keep query small
          const idChunks: string[][] = [];
          for (let i = 0; i < dispatchIds.length; i += 50) idChunks.push(dispatchIds.slice(i, i + 50));
          for (const chunk of idChunks) {
            let from = 0;
            while (true) {
              const { data: recs, error } = await supabase
                .from('dispatch_recipients')
                .select('phone')
                .in('dispatch_id', chunk)
                .range(from, from + pageSize - 1);
              if (error) { console.error('[dispatch] cooldown dispatch_recipients error', error); break; }
              if (!recs || recs.length === 0) break;
              totalRows += recs.length;
              for (const r of recs) {
                const p = normalizePhone((r as any).phone || '');
                if (p && !seenPhones.has(p)) { seenPhones.add(p); cooldownAdded++; }
              }
              if (recs.length < pageSize) break;
              from += pageSize;
              if (from > 500000) break;
            }
          }
        }
      } catch (e) { console.error('[dispatch] cooldown broadcast scan failed', e); }

      // 2) Other automation mass dispatches → automation_dispatch_sent in window
      try {
        let from = 0;
        while (true) {
          const { data: rows, error } = await supabase
            .from('automation_dispatch_sent')
            .select('phone')
            .gte('sent_at', sinceIso)
            .range(from, from + pageSize - 1);
          if (error) { console.error('[dispatch] cooldown automation_dispatch_sent error', error); break; }
          if (!rows || rows.length === 0) break;
          totalRows += rows.length;
          for (const r of rows) {
            const p = normalizePhone((r as any).phone || '');
            if (p && !seenPhones.has(p)) { seenPhones.add(p); cooldownAdded++; }
          }
          if (rows.length < pageSize) break;
          from += pageSize;
          if (from > 500000) break;
        }
      } catch (e) { console.error('[dispatch] cooldown automation scan failed', e); }

      console.log(`[dispatch] Cooldown ${cooldownDays}d scanned ${totalRows} mass-dispatch rows, excluded ${cooldownAdded} unique phones`);
    }

    let rfmData: any[] = [];
    let leadsData: any[] = [];

    // If preset keys are selected, load all RFM customers and filter by presets
    const presetFilters: any[] = [];
    if (presetKeys.length > 0 && (audienceSource === 'rfm' || audienceSource === 'both')) {
      const { data: presetRows } = await supabase
        .from('app_settings')
        .select('key, value')
        .in('key', presetKeys);
      if (presetRows) {
        for (const p of presetRows) {
          const f = (p.value as any)?.filters || p.value;
          if (f) presetFilters.push(f);
        }
      }
      console.log(`[dispatch] Using ${presetFilters.length} saved RFM preset filter(s)`);
      // Fetch all customers when using presets (filtering happens in-memory)
      rfmData = await fetchAllRows(supabase, 'crm_customers_v', 'phone, first_name, last_name, email, city, state, rfm_segment, region_type, gender, ddd, avg_ticket, total_orders, last_purchase_at, rfm_recency_score, opt_out_mass_dispatch, id, phone_suffix8');
    } else if (audienceSource === 'rfm' || audienceSource === 'both' || audienceSource === 'crm') {
      // Sem segmento marcado mas com outro filtro (tipo de cliente, DDD, última compra…)
      // vale "todos os segmentos"; os filtros de lista já vão na consulta.
      const mode = audienceSource === 'crm' ? 'all' : rfmLoadMode(rules);
      if (mode !== 'none') {
        rfmData = await fetchAllRows(supabase, 'crm_customers_v', 'id, phone, phone_suffix8, first_name, last_name, email, city, state, rfm_segment, region_type, gender, ddd, last_purchase_at, opt_out_mass_dispatch', {
          rfm_segment: mode === 'segments' ? selectedRfmSegments : [],
          region_type: selectedRegions,
          ddd: rules.ddds,
        });
      }
    }

    if (audienceSource === 'leads' || audienceSource === 'both') {
      if (selectedCampaigns.length > 0) {
        leadsData = await fetchAllRows(supabase, 'lp_leads', 'phone, name, email, campaign_tag', {
          campaign_tag: selectedCampaigns,
        });
      } else {
        leadsData = await fetchAllRows(supabase, 'lp_leads', 'phone, name, email, campaign_tag');
      }
    }

    // Apply preset filters if present
    if (presetFilters.length > 0) {
      rfmData = rfmData.filter(c => {
        return presetFilters.some(f => {
          if (f.rfmFilter && f.rfmFilter !== 'all' && c.rfm_segment !== f.rfmFilter) return false;
          if (f.recencyFilter && f.recencyFilter !== 'all' && (c.rfm_recency_score || 0) !== parseInt(f.recencyFilter)) return false;
          if (f.regionFilter && f.regionFilter !== 'all' && c.region_type !== f.regionFilter) return false;
          if (f.dddFilter && f.dddFilter !== 'all' && c.ddd !== f.dddFilter) return false;
          if (f.dateFrom && c.last_purchase_at && c.last_purchase_at < f.dateFrom) return false;
          if (f.dateTo && c.last_purchase_at && c.last_purchase_at > f.dateTo + 'T23:59:59') return false;
          if ((f.dateFrom || f.dateTo) && !c.last_purchase_at) return false;
          if (f.ticketMin && (c.avg_ticket || 0) < parseFloat(f.ticketMin)) return false;
          if (f.ticketMax && (c.avg_ticket || 0) > parseFloat(f.ticketMax)) return false;
          if (f.ordersMin && (c.total_orders || 0) < parseInt(f.ordersMin)) return false;
          if (f.ordersMax && (c.total_orders || 0) > parseInt(f.ordersMax)) return false;
          return true;
        });
      });
      console.log(`[dispatch] After preset filtering: ${rfmData.length} customers`);
    }

    // Última compra (vale também com filtro salvo): cruza o cadastro com as vendas
    // recentes do PDV/Live, porque a data do cadastro pode estar atrasada.
    const purchaseDays = Math.max(rules.boughtWithinDays, rules.notBoughtDays);
    if (purchaseDays > 0 && rfmData.length > 0) {
      const nowMs = Date.now();
      const sinceMs = nowMs - purchaseDays * 86_400_000;
      const recent: RecentSales = { byCustomer: new Map(), bySuffix: new Map() };
      // 7 dias de folga: venda criada antes e paga dentro da janela.
      const scanFrom = new Date(sinceMs - 7 * 86_400_000).toISOString();
      let from = 0;
      while (true) {
        const { data: sales, error } = await supabase
          .from('pos_sales')
          .select('id, customer_unified_id, phone_suffix8, paid_at, created_at')
          .eq('status_cancelamento', 'ativo')
          .gte('created_at', scanFrom)
          .in('status', PURCHASE_STATUSES)
          .order('created_at', { ascending: true }).order('id', { ascending: true })
          .range(from, from + 999);
        if (error) throw new Error(`última compra: ${error.message}`);
        if (!sales || sales.length === 0) break;
        for (const s of sales as any[]) {
          const t = Date.parse(s.paid_at || s.created_at);
          if (!Number.isFinite(t) || t < sinceMs) continue;
          if (s.customer_unified_id && t > (recent.byCustomer.get(s.customer_unified_id) ?? 0)) recent.byCustomer.set(s.customer_unified_id, t);
          if (s.phone_suffix8 && t > (recent.bySuffix.get(s.phone_suffix8) ?? 0)) recent.bySuffix.set(s.phone_suffix8, t);
        }
        if (sales.length < 1000) break;
        from += 1000;
      }
      const before = rfmData.length;
      rfmData = rfmData.filter((c) => passesPurchaseWindow(effectiveLastPurchaseMs(c, recent), rules, nowMs));
      console.log(`[dispatch] Última compra (${rules.boughtWithinDays}d dentro / ${rules.notBoughtDays}d fora): ${before} → ${rfmData.length}`);
    }

    const filters = { selectedDdds: presetFilters.length > 0 ? [] : rules.ddds, selectedStates: presetFilters.length > 0 ? [] : selectedStates, selectedCities: presetFilters.length > 0 ? [] : selectedCities, selectedRegions: presetFilters.length > 0 ? [] : selectedRegions, selectedGenders: presetFilters.length > 0 ? [] : selectedGenders };
    const builtAudience = buildAudience(rfmData, leadsData, filters, seenPhones);
    // Bloqueio cross-instância: nunca dispara automação para contato bloqueado
    // em qualquer instância.
    const blockedSuffixes = await loadBlockedSuffixes(supabase, 'marketing');
    fullAudience = blockedSuffixes.size > 0
      ? builtAudience.filter((a) => !isBlocked(blockedSuffixes, a.phone))
      : builtAudience;
    totalAudience = fullAudience.length;

    console.log(`[dispatch] New audience (after dedup): ${totalAudience}, offset: ${offset}, batchSize: ${batchSize}`);

    if (useCache) {
      // Guarda a fila do job uma única vez (lotes de 1000, ordem preservada).
      for (let i = 0; i < fullAudience.length; i += 1000) {
        const rows = fullAudience.slice(i, i + 1000).map((r: any, k: number) => ({
          job_id: jobId, pos: i + k, phone: r.phone, recipient: r,
        }));
        const { error: insErr } = await supabase
          .from('automation_dispatch_job_audience')
          .upsert(rows, { onConflict: 'job_id,pos', ignoreDuplicates: true });
        if (insErr) throw new Error(`cache audiência: ${insErr.message}`);
      }
      await supabase.from('automation_dispatch_jobs')
        .update({ audience_cached_at: new Date().toISOString() }).eq('id', jobId);
      console.log(`[dispatch] Audience cached for job ${jobId}: ${fullAudience.length} rows`);
    }
    }

    // Dry run: return counts
    if (dryRun) {
      return new Response(JSON.stringify({ success: true, audienceCount: totalAudience, alreadySent: alreadySentCount }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Lote atual. Em jobs: lê os próximos pendentes da fila guardada
    // (sem remontar a audiência). Fora de job: fatia pelo offset.
    let batch: any[] = [];
    let cachedPositions: number[] = [];
    if (useCache) {
      const CACHE_BATCH = 800;
      const [{ data: pend, error: pErr }, { count: pendCount }] = await Promise.all([
        supabase.from('automation_dispatch_job_audience')
          .select('pos, recipient')
          .eq('job_id', jobId).eq('status', 'pending')
          .order('pos').limit(CACHE_BATCH),
        supabase.from('automation_dispatch_job_audience')
          .select('pos', { count: 'exact', head: true })
          .eq('job_id', jobId).eq('status', 'pending'),
      ]);
      if (pErr) throw new Error(`fila audiência: ${pErr.message}`);
      batch = (pend || []).map((r: any) => r.recipient);
      cachedPositions = (pend || []).map((r: any) => r.pos);
      totalAudience = pendCount ?? batch.length;
    } else {
      batch = fullAudience.slice(offset, offset + batchSize);
    }


    if (batch.length === 0) {
      return new Response(JSON.stringify({
        success: true, sent: 0, failed: 0, skipped: 0,
        totalAudience, nextOffset: null, done: true,
      }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fetch flow steps
    const { data: steps } = await supabase
      .from('automation_steps')
      .select('*')
      .eq('flow_id', flowId)
      .order('step_order');

    if (!steps || steps.length === 0) {
      return new Response(JSON.stringify({ error: 'No steps in flow' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const defaultNumberId = whatsappInstances.length > 0 ? whatsappInstances[0] : null;
    let sent = 0;
    let failed = 0;
    let skipped = 0;

    const CONCURRENCY = 40;
    let attempted = 0;
    const CHUNK_DELAY_MS = 150;

    // Pre-fetch Meta credentials ONCE (avoid per-recipient sub-edge-function calls that hit rate limits)
    const credCache = new Map<string, { numberId: string | null; phoneNumberId: string; accessToken: string; businessAccountId: string } | null>();
    async function getCreds(numberId: string | null) {
      const key = numberId || '__default__';
      if (credCache.has(key)) return credCache.get(key)!;
      let creds: { numberId: string | null; phoneNumberId: string; accessToken: string; businessAccountId: string } | null = null;
      if (numberId) {
        const { data } = await supabase
          .from('whatsapp_numbers')
          .select('id, phone_number_id, access_token, business_account_id')
          .eq('id', numberId)
          .eq('is_active', true)
          .maybeSingle();
        if (data) creds = { numberId: (data as any).id, phoneNumberId: (data as any).phone_number_id, accessToken: (data as any).access_token, businessAccountId: (data as any).business_account_id };
      }
      if (!creds) {
        const { data } = await supabase
          .from('whatsapp_numbers')
          .select('id, phone_number_id, access_token, business_account_id')
          .eq('is_default', true)
          .eq('is_active', true)
          .maybeSingle();
        if (data) creds = { numberId: (data as any).id, phoneNumberId: (data as any).phone_number_id, accessToken: (data as any).access_token, businessAccountId: (data as any).business_account_id };
      }
      credCache.set(key, creds);
      return creds;
    }

    // Cached template definition fetch (for carousel quick-reply payloads + chat rendering).
    const tplDefCache = new Map<string, any>();
    async function getTemplateDef(accessToken: string, businessAccountId: string, name: string, language?: string): Promise<any | null> {
      if (!accessToken || !businessAccountId) return null;
      const ck = `${businessAccountId}:${name}`;
      let list = tplDefCache.get(ck);
      if (!list) {
        try {
          const url = `https://graph.facebook.com/v21.0/${businessAccountId}/message_templates?name=${encodeURIComponent(name)}&limit=10`;
          const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
          const json = await res.json();
          if (!res.ok) return null;
          list = json.data || [];
          tplDefCache.set(ck, list);
        } catch { return null; }
      }
      if (!list || list.length === 0) return null;
      const byName = list.filter((t: any) => t.name === name);
      return byName.find((t: any) => t.language === language) || byName[0] || null;
    }

    // Build the resolved carousel chat payload (image + body + buttons per card)
    // from the template def + the resolved send components.
    function buildCarouselChatPayload(def: any, sentComponents: any[]): any | null {
      const carouselDef = (def?.components || []).find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
      if (!carouselDef || !Array.isArray(carouselDef.cards)) return null;
      const sentCarousel = sentComponents.find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
      const sentCards: any[] = sentCarousel?.cards || [];
      const ptxt = (p: any) => (typeof p?.text === 'string' ? p.text : '');
      const subst = (text: string, params: any[]) => (text || '').replace(/\{\{(\d+)\}\}/g, (_m: string, n: string) => ptxt(params?.[parseInt(n, 10) - 1]) || `{{${n}}}`);
      const bodyDef = (def?.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BODY');
      const sentBody = sentComponents.find((c: any) => (c.type || '').toUpperCase() === 'BODY');
      const bubbleBody = bodyDef?.text ? subst(bodyDef.text, sentBody?.parameters || []) : '';
      const cards = carouselDef.cards.map((cardDef: any, i: number) => {
        const sc = sentCards.find((c: any) => c.card_index === i) || sentCards[i] || {};
        const comps: any[] = sc.components || [];
        const hp = (comps.find((c: any) => (c.type || '').toUpperCase() === 'HEADER')?.parameters || [])[0] || {};
        const cardBodyDef = (cardDef.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BODY');
        const cardBodyParams = comps.find((c: any) => (c.type || '').toUpperCase() === 'BODY')?.parameters || [];
        const body = cardBodyDef?.text ? subst(cardBodyDef.text, cardBodyParams) : '';
        const btnsDef = (cardDef.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
        const buttons = btnsDef.map((b: any, idx: number) => {
          const type = (b.type || '').toUpperCase();
          let url = b.url || undefined;
          if (type === 'URL' && url && url.includes('{{')) {
            const sb = comps.find((c: any) => (c.type || '').toUpperCase() === 'BUTTON' && (c.sub_type || '').toLowerCase() === 'url' && String(c.index) === String(idx));
            url = url.replace(/\{\{\d+\}\}/, ptxt(sb?.parameters?.[0]) || '');
          }
          return { type, text: b.text || '', url, phone_number: b.phone_number };
        });
        return { image_url: hp.image?.link || null, video_url: hp.video?.link || null, body, buttons };
      });
      return { type: 'carousel', body: bubbleBody, cards };
    }

    // Inject bcq quick-reply payloads into carousel send components using the def.
    function injectCarouselQuickReplies(def: any, components: any[]): void {
      const carouselDef = (def?.components || []).find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
      if (!carouselDef || !Array.isArray(carouselDef.cards)) return;
      const sentCarousel = components.find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
      if (!sentCarousel) return;
      for (const card of (sentCarousel.cards || [])) {
        const cardIdx = card.card_index ?? 0;
        const btnsDef = (carouselDef.cards[cardIdx]?.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
        btnsDef.forEach((b: any, idx: number) => {
          if ((b.type || '').toUpperCase() !== 'QUICK_REPLY') return;
          const already = (card.components || []).some((c: any) => (c.type || '').toUpperCase() === 'BUTTON' && (c.sub_type || '').toLowerCase() === 'quick_reply' && String(c.index) === String(idx));
          if (!already) {
            card.components.push({ type: 'BUTTON', sub_type: 'quick_reply', index: idx.toString(), parameters: [{ type: 'payload', payload: `bcq:auto:${cardIdx}` }] });
          }
        });
      }
    }
    // Warm default credentials
    await getCreds(defaultNumberId);

    // Porteiro de categoria: antes de tocar em qualquer pessoa (e de novo a cada rodada), confere na Meta a categoria
    // ATUAL de todo modelo deste fluxo. Marketing sem autorização do fluxo, troca pendente ou modelo não aprovado pausa
    // o disparo com o motivo; consulta que falha não envia nada e a rodada fica para depois. Ninguém é marcado.
    const stepGates = new Map<string, GateResult>();
    for (const s of steps) {
      if (s.action_type !== 'send_template') continue;
      const cfg = (s.action_config || {}) as Record<string, unknown>;
      const tplName = cfg.templateName as string;
      if (!tplName) continue;
      const gateCreds = await getCreds((cfg.whatsappNumberId as string) || defaultNumberId);
      const g = await checkTemplateGate({
        supabase, whatsappNumberId: gateCreds?.numberId ?? null,
        cred: { accessToken: gateCreds?.accessToken || '', businessAccountId: gateCreds?.businessAccountId },
        templateName: tplName, language: (cfg.language as string) || 'pt_BR', kind: 'automacao',
        origin: { kind: 'flow', id: flowId, label: (flow as any)?.name || null },
      });
      stepGates.set(s.id, g);
      if (!g.allowed) {
        console.warn(`[dispatch] porteiro barrou ${tplName}: ${g.reason}`);
        if (jobId && !g.retryable) {
          await supabase.from('automation_dispatch_jobs')
            .update({ status: 'paused', error_message: g.message.slice(0, 500), heartbeat_at: new Date().toISOString() })
            .eq('id', jobId).eq('status', 'running');
        }
        return new Response(JSON.stringify({ success: false, blocked: true, code: 'TEMPLATE_GATE', error: g.message, reason: g.reason,
          category: g.category, retryable: g.retryable, paused: !!jobId && !g.retryable, sent: 0, jobId: jobId || null }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    // Steps that are branch-targets must only be reached via explicit branch (button click), never sequentially.
    const branchTargetIds = new Set<string>();
    for (const s of steps) {
      const cfg = (s.action_config || {}) as any;
      const branches = cfg.buttonBranches || {};
      for (const v of Object.values(branches)) {
        if (typeof v === 'string') branchTargetIds.add(v);
      }
    }

    // WIRE-IN motor de cotas (single-shot). Chamado por destinatário antes de
    // qualquer envio. Em shadow_mode=true, prossegue mesmo se ineligível (só
    // loga); em shadow=false, ineligível PULA o disparo.
    const flowTipoComunicacao =
      (flow as any).tipo_comunicacao || (triggerConfig.tipo_comunicacao as string) || "oferta";
    let motorSkipped = 0;
    let motorAllowed = 0;
    let motorShadowAllowed = 0;

    // Checagem de cota em lote: a conta do mês é pesada e era refeita por
    // destinatário (40 ao mesmo tempo), o que segurava o disparo e o banco.
    const GUARD_BLOCK = 200;
    const guardByPhone = new Map<string, unknown>();
    async function loadGuards(recipients: typeof batch): Promise<void> {
      try {
        const { data, error } = await supabase.rpc('guard_automation_dispatch_batch', {
          p_flow_id: flowId,
          p_phones: recipients.map((r: any) => r.phone),
          p_tipo_comunicacao: flowTipoComunicacao,
          p_provider: 'uazapi',
          p_template_category: 'default',
        } as any);
        if (error) throw new Error(error.message);
        for (const [phone, g] of Object.entries((data || {}) as Record<string, unknown>)) guardByPhone.set(phone, g);
      } catch (e) {
        console.warn('[dispatch] guard em lote falhou, prosseguindo em fallback', (e as Error).message);
      }
    }
    // Gravações de apoio (marca de enviado, mensagem no chat): aguardadas ao
    // fim de cada bloco para não se perderem quando a função encerra.
    const sideWrites: Promise<unknown>[] = [];

    async function processRecipient(recipient: typeof batch[0]): Promise<void> {
      const firstName = recipient.name.split(' ')[0];

      // Snapshot congelado do custo/categoria/provedor deste destinatário.
      // Preenchido pelo guard e usado nos upserts em automation_dispatch_sent
      // para permitir análise agregada (shadow_report_period + agente de custo)
      // sem parser especial só para esta fila.
      let snapshotCategory: string | null = null;
      let snapshotUnitCost: number | null = null;
      let snapshotProvider: string | null = null;
      let snapshotShadow: boolean | null = null;

      // Guard antes do primeiro envio: resultado já veio da checagem em lote
      // (uma consulta por bloco de 200). Sem resultado = falha da checagem,
      // segue em fallback como antes.
      {
        const g = guardByPhone.get(recipient.phone) as any;
        if (g) {
          snapshotCategory = g.template_category ?? null;
          snapshotUnitCost = g.unit_cost_brl != null ? Number(g.unit_cost_brl) : null;
          snapshotProvider = g.provider ?? 'uazapi';
          snapshotShadow = g.shadow_mode ?? null;
        }
        if (g && g.eligible === false) {
          if (g.shadow_mode === false) {
            motorSkipped++;
            console.log(`[dispatch] motor bloqueou ${recipient.phone} motivo=${g.reason} class=${g.classificacao}`);
            return;
          } else {
            motorShadowAllowed++;
          }
        } else if (g && g.eligible) {
          motorAllowed++;
        }
      }

      const sentSnapshot = {
        template_category_at_send: snapshotCategory,
        unit_cost_at_send: snapshotUnitCost,
        provider_at_send: snapshotProvider,
        // Coluna é NOT NULL: sem resultado da checagem, deixa o padrão do banco
        // (mandar null fazia o registro de "já enviado" falhar em silêncio).
        ...(snapshotShadow === null ? {} : { shadow_mode: snapshotShadow }),
      };

      function replaceVars(text: string): string {
        return text
          .replace(/__first_name__/g, firstName)
          .replace(/__full_name__/g, recipient.name)
          .replace(/__phone__/g, recipient.phone)
          .replace(/__email__/g, recipient.email || '')
          .replace(/__city__/g, recipient.city || '')
          .replace(/__state__/g, recipient.state || '')
          .replace(/\{\{nome\}\}/g, recipient.name)
          .replace(/\{\{telefone\}\}/g, recipient.phone)
          .replace(/\{\{email\}\}/g, recipient.email || '')
          .replace(/\{\{cidade\}\}/g, recipient.city || '');
      }

      const route = continuationIndices(steps, 0) || steps.map((_: unknown, index: number) => index);
      for (const i of route) {
        const step = steps[i];
        const config = step.action_config as Record<string, unknown> || {};
        const sendNumberId = (config.whatsappNumberId as string) || defaultNumberId;

        // Skip steps that are reachable only via branches (must wait for client click)
        if (i > 0 && !continuationIndices(steps, 0) && branchTargetIds.has(step.id)) {
          console.log(`[dispatch] Stopping at step ${i} (${step.id}) — branch target only`);
          break;
        }

        if (step.action_type === 'delay') continue;
        if (step.action_type === 'wait_for_reply') {
          const timeoutHours = (config.timeoutHours as number) || 24;
          const expiresAt = waitReplyExpiresAt(config);
          await supabase.from('automation_pending_replies').insert({
            phone: recipient.phone,
            flow_id: flowId,
            pending_step_index: i,
            step_id: step.id,
            button_branches: waitReplyBranches(config, steps[i + 1]?.id),
            whatsapp_number_id: sendNumberId || null,
            recipient_data: { name: recipient.name, firstName, email: recipient.email, city: recipient.city, state: recipient.state },
            expires_at: expiresAt,
          });
          console.log(`[dispatch] Created pending reply (wait_for_reply) at step ${i} for ${recipient.phone}, expires: ${expiresAt}`);
          break;
        }

        if (step.action_type === 'send_template') {
          const templateName = config.templateName as string;
          if (!templateName) { skipped++; break; }

          const components: unknown[] = [];

          // Track the header media so the chat record shows the image/video/file
          // that was actually sent with the template (not just text).
          let chatMediaType = 'text';
          let chatMediaUrl: string | null = null;

          if (config.headerMediaUrl) {
            const isVideo = /\.(mp4|mov|avi|webm)/i.test(config.headerMediaUrl as string);
            const isDocument = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx)/i.test(config.headerMediaUrl as string);
            let headerType = 'image';
            if (isVideo) headerType = 'video';
            if (isDocument) headerType = 'document';
            components.push({
              type: 'HEADER',
              parameters: [{ type: headerType, [headerType]: { link: config.headerMediaUrl } }],
            });
            chatMediaType = headerType;
            chatMediaUrl = config.headerMediaUrl as string;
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

          const carouselCards = config.carouselCards as Record<string, any> | undefined;
          if (carouselCards && Object.keys(carouselCards).length > 0) {
            const cards: any[] = [];
            Object.keys(carouselCards).sort().forEach(cardIdx => {
              const cc = carouselCards[cardIdx];
              const cardComponents: any[] = [];
              if (cc.headerUrl) {
                const isVideo = cc.headerUrl.match(/\.(mp4|mov|avi)/i);
                const mediaType = isVideo ? 'video' : 'image';
                cardComponents.push({ type: 'HEADER', parameters: [{ type: mediaType, [mediaType]: { link: cc.headerUrl } }] });
              }
              if (cc.bodyVars && Object.keys(cc.bodyVars).length > 0) {
                const params = Object.keys(cc.bodyVars).sort((a, b) => parseInt(a) - parseInt(b)).map(k => ({ type: 'text', text: replaceVars(cc.bodyVars[k]) }));
                cardComponents.push({ type: 'BODY', parameters: params });
              }
              if (cc.buttonVars && Object.keys(cc.buttonVars).length > 0) {
                Object.keys(cc.buttonVars).forEach(btnIdx => {
                  cardComponents.push({ type: 'BUTTON', sub_type: 'url', index: parseInt(btnIdx), parameters: [{ type: 'text', text: cc.buttonVars[btnIdx] }] });
                });
              }
              cards.push({ card_index: parseInt(cardIdx), components: cardComponents });
            });
            if (cards.length > 0) components.push({ type: 'CAROUSEL', cards });
          }

          // Build rendered message for chat display
          let renderedMessage = (config.renderedMessage as string) || '';
          if (!renderedMessage && templateVars) {
            const varValues = Object.keys(templateVars)
              .sort((a, b) => parseInt(a) - parseInt(b))
              .map(k => replaceVars(templateVars[k]));
            renderedMessage = `[Template: ${templateName}]\n${varValues.join(' | ')}`;
          }

          try {
            const creds = await getCreds(sendNumberId);
            if (!creds || !creds.accessToken || !creds.phoneNumberId) {
              failed++;
              break;
            }
            let formattedPhone = recipient.phone.replace(/\D/g, '');
            if (!formattedPhone.startsWith('55')) formattedPhone = '55' + formattedPhone;
            {
              const tagged = await tagTrackedComponents(supabase, formattedPhone, components, { source: 'automation', ref: flowId, whatsappNumberId: sendNumberId || null });
              components.splice(0, components.length, ...tagged);
            }

            // Carousel: fetch def to inject per-card quick-reply payloads (card
            // identification) and build the full chat carousel structure.
            let carouselChatPayload: any | null = null;
            const hasCarousel = components.some((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
            if (hasCarousel && creds.businessAccountId) {
              const def = await getTemplateDef(creds.accessToken, creds.businessAccountId, templateName, (config.language as string) || 'pt_BR');
              if (def) {
                injectCarouselQuickReplies(def, components);
                carouselChatPayload = buildCarouselChatPayload(def, components);
              }
            }

            const templateBody: Record<string, unknown> = {
              messaging_product: 'whatsapp',
              to: formattedPhone,
              type: 'template',
              template: {
                name: templateName,
                language: { code: (config.language as string) || 'pt_BR' },
              },
            };
            if (components.length > 0) {
              (templateBody.template as Record<string, unknown>).components = components;
            }

            const sendRes = await fetch(`https://graph.facebook.com/v21.0/${creds.phoneNumberId}/messages`, {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${creds.accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(templateBody),
            });
            const sendData = await sendRes.json().catch(() => ({}));

            if (sendRes.ok) {
              sent++;
              const messageId = (sendData as any)?.messages?.[0]?.id || null;
              // Fire-and-forget: persist sent marker + chat message + auto-close
              // Categoria e custo gravados = os conferidos na Meta nesta rodada (o banco calcula o custo pela categoria).
              const gateCat = stepGates.get(step.id)?.category || null;
              const sentRow = gateCat ? { ...sentSnapshot, template_category_at_send: gateCat, provider_at_send: 'meta_cloud', unit_cost_at_send: null } : sentSnapshot;
              sideWrites.push(Promise.resolve(supabase.from('automation_dispatch_sent').upsert({ flow_id: flowId, phone: recipient.phone, ...sentRow }, { onConflict: 'flow_id,phone' })).then((r: any) => { if (r?.error) console.error('[dispatch] marca de enviado falhou', recipient.phone, r.error.message); }));
              supabase.from('whatsapp_messages').insert({
                phone: formattedPhone,
                message: carouselChatPayload?.body || renderedMessage || `[Template: ${templateName}]`,
                direction: 'outgoing',
                message_id: messageId,
                status: 'sent',
                media_type: chatMediaType,
                media_url: chatMediaUrl,
                template_payload: carouselChatPayload || null,
                whatsapp_number_id: sendNumberId || null,
                is_mass_dispatch: true,
                source: 'broadcast',
              }).then(() => {});
              supabase.from('chat_finished_conversations').upsert({
                phone: formattedPhone,
                whatsapp_number_id: sendNumberId || null,
                finished_at: new Date().toISOString(),
                finish_reason: 'disparo_msg',
              } as any, { onConflict: 'phone,instance_key' }).then(() => {});

              if (config.quickReplyButtons && (config.quickReplyButtons as string[]).length > 0 && config.buttonBranches) {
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
                  phone: recipient.phone,
                  flow_id: flowId,
                  pending_step_index: i + 1,
                  step_id: step.id,
                  button_branches: textBranches,
                  whatsapp_number_id: sendNumberId || null,
                  recipient_data: { name: recipient.name, firstName, email: recipient.email, city: recipient.city, state: recipient.state },
                });
              }
            } else {
              failed++;
              if (failed <= 3) {
                console.error(`[dispatch] Meta API failed for ${recipient.phone}:`, (sendData as any)?.error?.message || sendData);
              }
            }
          } catch (e) {
            failed++;
            if (failed <= 3) console.error('[dispatch] send error', e);
          }

          break;
        }

        if (step.action_type === 'send_text') {
          const rawBlocks: any[] = Array.isArray(config.blocks) && (config.blocks as any[]).length > 0
            ? (config.blocks as any[])
            : [
                ...((config.message as string) ? [{ type: 'text', message: config.message }] : []),
                ...(config.mediaUrl ? [{ type: (config.mediaType as string) || 'document', mediaUrl: config.mediaUrl, mediaType: config.mediaType }] : []),
              ];
          if (rawBlocks.length === 0) { skipped++; break; }

          try {
            let anyOk = false;
            for (let bi = 0; bi < rawBlocks.length; bi++) {
              const blk = rawBlocks[bi];
              const blkType = blk.type || (blk.mediaUrl ? (blk.mediaType || 'document') : 'text');
              const sendRes = await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  phone: recipient.phone,
                  message: replaceVars(blk.message || ''),
                  mediaUrl: blk.mediaUrl,
                  mediaType: blk.mediaType || (blkType !== 'text' ? blkType : undefined),
                  type: blk.mediaUrl ? blkType : 'text',
                  whatsappNumberId: (config.whatsappNumberId as string) || defaultNumberId,
                }),
              });
              if (sendRes.ok) anyOk = true;
              if (bi < rawBlocks.length - 1) await new Promise(r => setTimeout(r, 800));
            }
            if (anyOk) {
              sent++;
              await supabase.from('automation_dispatch_sent').upsert({ flow_id: flowId, phone: recipient.phone, ...sentSnapshot }, { onConflict: 'flow_id,phone' });
            } else failed++;
          } catch {
            failed++;
          }

          break;
        }

        if (step.action_type === 'add_tag') continue;
        break;
      }
    }

    // Process batch with concurrency pool + delay between chunks to avoid Meta rate limits
    for (let i = 0; i < batch.length; i += CONCURRENCY) {
      if (Date.now() - startTime > MAX_RUNTIME_MS) {
        console.log(`[dispatch] Time limit hit at chunk starting ${offset + i}`);
        break;
      }
      if (i % GUARD_BLOCK === 0) await loadGuards(batch.slice(i, i + GUARD_BLOCK));
      const chunk = batch.slice(i, i + CONCURRENCY);
      await Promise.all(chunk.map(r => processRecipient(r)));
      if (sideWrites.length) await Promise.allSettled(sideWrites.splice(0));
      attempted += chunk.length;
      console.log(`[dispatch] Chunk done: ${i + chunk.length}/${batch.length}, sent=${sent}, failed=${failed}`);
      // Throttle: wait 2s between chunks to respect Meta API rate limits
      if (i + CONCURRENCY < batch.length) {
        await new Promise(resolve => setTimeout(resolve, CHUNK_DELAY_MS));
      }
    }

    // Marca na fila do job quem já foi processado (enviado, falha ou pulado).
    if (useCache && attempted > 0) {
      const donePos = cachedPositions.slice(0, attempted);
      for (let i = 0; i < donePos.length; i += 500) {
        await supabase.from('automation_dispatch_job_audience')
          .update({ status: 'done' })
          .eq('job_id', jobId).in('pos', donePos.slice(i, i + 500));
      }
      totalAudience = Math.max(totalAudience, attempted);
    }
    const processed = sent + failed + skipped;
    const remaining = Math.max(0, totalAudience - processed);
    const nextOffset = jobId ? 0 : offset + processed;
    // Em jobs: terminou quando não sobrou ninguém elegível OU quando o lote
    // não conseguiu enviar nada (evita loop infinito em falhas persistentes).
    const done = jobId ? (remaining === 0 || sent === 0) : (offset + processed >= totalAudience);


    // Log only on last batch or periodically
    if (done || offset === 0) {
      await supabase.from('automation_executions').insert({
        flow_id: flowId,
        status: 'success',
        result: {
          type: 'mass_dispatch_batch',
          totalAudience,
          batchOffset: offset,
          sent,
          failed,
          skipped,
          motor: {
            allowed: motorAllowed,
            shadow_allowed: motorShadowAllowed,
            blocked_enforced: motorSkipped,
            tipo_comunicacao: flowTipoComunicacao,
          },
          durationMs: Date.now() - startTime,
          done,
        },
      });
    }

    console.log(`[dispatch] Batch done: offset=${offset}, sent=${sent}, failed=${failed}, next=${nextOffset}, done=${done}, ${Date.now() - startTime}ms`);

    // Update job progress and self-chain next batch (fire-and-forget) so it survives tab close
    if (jobId) {
      const newSent = (job?.sent || 0) + sent;
      const newFailed = (job?.failed || 0) + failed;
      const newSkipped = (job?.skipped || 0) + skipped;
      const updates: any = {
        current_offset: nextOffset,
        sent: newSent,
        failed: newFailed,
        skipped: newSkipped,
        // Total não pode encolher: a audiência recalculada já exclui os enviados.
        total_audience: Math.max(job?.total_audience || 0, newSent + newFailed + newSkipped + remaining),

        heartbeat_at: new Date().toISOString(),
      };
      if (done) {
        updates.status = 'done';
        updates.completed_at = new Date().toISOString();
      }
      await supabase.from('automation_dispatch_jobs').update(updates).eq('id', jobId);

      if (!done) {
        // Re-check status before self-chaining (could be paused mid-batch)
        const { data: latest } = await supabase.from('automation_dispatch_jobs').select('status').eq('id', jobId).single();
        if (latest?.status === 'running') {
          // Self-chain next batch with retry on rate-limit. The cron-automation-timeouts
          // is also a safety net that resumes stale jobs after 90s without heartbeat.
          const chainOnce = async (attempt: number): Promise<void> => {
            try {
              const r = await fetch(`${supabaseUrl}/functions/v1/automation-dispatch-audience`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ jobId }),
              });
              console.log(`[dispatch] self-chain attempt ${attempt} status`, r.status);
              if (r.status === 429 && attempt < 3) {
                await new Promise(res => setTimeout(res, 13000));
                return chainOnce(attempt + 1);
              }
            } catch (err: any) {
              const msg = String(err?.message || err);
              if (/rate.?limit|429/i.test(msg) && attempt < 3) {
                await new Promise(res => setTimeout(res, 13000));
                return chainOnce(attempt + 1);
              }
              console.error('[dispatch] self-chain failed', err);
            }
          };
          const chainPromise = chainOnce(1);
          // @ts-ignore — EdgeRuntime is provided by Supabase Edge Functions runtime
          if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) {
            // @ts-ignore
            EdgeRuntime.waitUntil(chainPromise);
          } else {
            await Promise.race([chainPromise, new Promise(r => setTimeout(r, 1500))]);
          }
        }
      }
    }

    return new Response(JSON.stringify({
      success: true,
      totalAudience,
      sent,
      failed,
      skipped,
      nextOffset: done ? null : nextOffset,
      done,
      jobId: jobId || null,
    }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[dispatch] Error:', error);
    return new Response(JSON.stringify({ error: String(error) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
if (!Deno.env.get("EDGE_TEST_NO_SERVE")) serve(handler);
