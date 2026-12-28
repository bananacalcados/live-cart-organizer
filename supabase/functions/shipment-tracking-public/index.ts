import { withAccessLog } from "../_shared/withAccessLog.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import {
  DEFAULT_STAGE_CONFIG,
  INCIDENT_LABEL,
  IncidentType,
  POST_SHIPPED_STEPS,
  PICKUP_LABEL,
  PublicEvent,
  STAGE_DETAIL,
  STAGE_LABEL,
  STAGE_ORDER,
  StageConfig,
  StageKey,
  addDays,
  autoStage,
  clampStageConfig,
  naturalTime,
  sanitize,
  stageTimes,
} from '../_shared/shipment-stages.ts';
import { publicRealTrackingEvents } from '../_shared/shipment-origin-event.ts';
import {
  fetchFrenetEvents,
  guessServiceCode,
  isDeliveredEvent,
  mergeRealEvents,
} from '../_shared/frenet-tracking.ts';
import { fetchCorreiosEvents } from '../_shared/correios-tracking.ts';
import { publicDeliveryEstimate } from '../_shared/delivery-estimate-public.ts';
import { publicPackages, type PackageRow, type PublicPackages } from '../_shared/shipment-packages-public.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
};

const normalizePlace = (value: unknown) =>
  String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const isGovernadorValadares = (city: unknown, state: unknown) => {
  const normalizedCity = normalizePlace(city).replace(/[^a-z0-9]+/g, ' ').trim();
  const normalizedState = normalizePlace(state);
  const cityMatches = normalizedCity === 'governador valadares' ||
    normalizedCity === 'gov valadares' ||
    normalizedCity === 'valadares';
  return cityMatches && (!normalizedState || normalizedState === 'mg' || normalizedState === 'minas gerais');
};

type SimStop = { city: string; state: string };

const seedFrom = (code: string) => {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return h;
};

const withNaturalTime = (base: Date, code: string, index: number) => {
  const seed = seedFrom(code + ':' + index);
  const d = new Date(base);
  d.setUTCHours(11 + (seed % 11), (seed >> 4) % 60, (seed >> 9) % 60, 0);
  return d;
};

/** Modelo antigo: simulação manual por rota de cidades. */
function legacyTimeline(sim: any, code: string): PublicEvent[] {
  const stops: SimStop[] = Array.isArray(sim.stops) ? (sim.stops as SimStop[]) : [];
  const interval = Math.max(1, Number(sim.step_interval_days) || 2);
  const posted = new Date(sim.posted_at as string);
  const offsetMs = (Number(sim.manual_offset_days) || 0) * 86400000;
  const at = (i: number) =>
    withNaturalTime(new Date(posted.getTime() + i * interval * 86400000 - offsetMs), code, i).toISOString();

  const path: SimStop[] = [
    { city: sim.origin_city, state: sim.origin_state },
    ...stops,
    { city: sim.destination_city, state: sim.destination_state },
  ].filter((p) => p.city);

  const events: PublicEvent[] = [];
  events.push({
    title: 'Pedido enviado',
    city: path[0]?.city,
    state: path[0]?.state,
    at: withNaturalTime(new Date(posted.getTime() - offsetMs), code, 0).toISOString(),
  });
  let index = 0;
  for (let i = 1; i < path.length; i++) {
    index = i;
    events.push({
      title: 'Pedido em trânsito',
      detail: `de ${path[i - 1].city}/${path[i - 1].state} para ${path[i].city}/${path[i].state}`,
      city: path[i - 1].city,
      state: path[i - 1].state,
      at: at(i),
    });
  }
  index += 1;
  events.push({
    title: 'Saiu para entrega',
    city: path[path.length - 1]?.city,
    state: path[path.length - 1]?.state,
    at: at(index),
  });
  return events;
}

Deno.serve(withAccessLog("shipment-tracking-public", async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const url = new URL(req.url);
    let code = url.searchParams.get('code') ?? '';
    if (!code && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      code = String(body?.code ?? '');
    }
    // Link colado no fim de uma frase chega com ponto/vírgula grudado: tira o que não faz parte do código.
    code = code.trim().toUpperCase().replace(/[^A-Z0-9-]+/g, '');
    if (!/^[A-Z0-9-]{5,30}$/.test(code)) {
      return new Response(JSON.stringify({ error: 'Código inválido' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data: sim, error } = await supabase
      .from('shipment_simulations')
      .select('*')
      .eq('tracking_code', code)
      .maybeSingle();

    if (error) throw error;
    if (!sim) {
      return new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const now = new Date();
    let events: PublicEvent[] = [];
    let statusLabel = '';

    // Para acompanhamentos de pedido, completa os dados públicos diretamente
    // da venda quando registros antigos ainda não trouxerem nome ou destino.
    if (sim.kind === 'order' && sim.sale_id &&
      (!sim.customer_name || !sim.destination_city || !sim.destination_state)) {
      const { data: sale } = await supabase
        .from('pos_sales')
        .select('customer_name, customer_city, customer_state, shipping_address')
        .eq('id', sim.sale_id)
        .maybeSingle();
      if (sale) {
        const address = sale.shipping_address && typeof sale.shipping_address === 'object'
          ? sale.shipping_address as Record<string, unknown>
          : {};
        sim.customer_name = sim.customer_name || sale.customer_name;
        sim.destination_city = sim.destination_city || sale.customer_city || address.city || address.cidade;
        sim.destination_state = sim.destination_state || sale.customer_state || address.state || address.uf || address.province;
      }
    }

    const localDelivery = sim.kind === 'order' &&
      isGovernadorValadares(sim.destination_city, sim.destination_state);

    // Pedidos anteriores à estimativa automática são cotados uma única vez,
    // em segundo plano. A resposta atual não espera a transportadora.
    if (
      sim.kind === 'order' && !localDelivery && sim.fulfillment !== 'pickup' &&
      !sim.real_tracking_code && !sim.delivered_at && sim.delivery_estimate == null
    ) {
      const { error: estimateError } = await supabase.rpc('request_shipment_delivery_estimate', {
        p_shipment_id: sim.id,
      });
      if (!estimateError) sim.delivery_estimate = { kind: 'quoting' };
    }

    // Consulta sob demanda: etiquetas do contrato próprio usam o Rastro/SRO;
    // as demais continuam na Frenet. O vínculo exato pedido + código evita trocar a origem.
    if (
      sim.kind === 'order' &&
      !localDelivery &&
      sim.real_tracking_code &&
      !sim.delivered_at
    ) {
      try {
        const trackingCode = String(sim.real_tracking_code).trim().toUpperCase();
        let nativeShipment: { servico_codigo: string } | null = null;
        if (sim.sale_id && /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(trackingCode)) {
          const { data, error: nativeError } = await supabase
            .from('correios_shipments')
            .select('servico_codigo')
            .eq('codigo_objeto', trackingCode)
            .contains('sale_ids', [sim.sale_id])
            .not('status', 'in', '(cancelada,erro)')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (nativeError) throw nativeError;
          nativeShipment = data;
        }

        const fetched = nativeShipment
          ? await fetchCorreiosEvents(supabase, trackingCode)
          : await fetchFrenetEvents(
            trackingCode,
            (sim.real_service_code as string | null) || guessServiceCode(sim.real_carrier as string | null),
            { carrier: sim.real_carrier as string | null },
          );
        const patch: Record<string, unknown> = {};
        if (fetched) {
          const merged = mergeRealEvents(
            Array.isArray(sim.real_events) ? (sim.real_events as any[]) : [],
            fetched.events,
          );
          const delivered = [...merged].reverse().find((e) => isDeliveredEvent(e.description, sim.real_carrier as string | null, e));
          patch.real_events = merged;
          patch.real_service_code = nativeShipment?.servico_codigo || ('serviceCode' in fetched ? fetched.serviceCode : null);
          patch.last_real_sync = now.toISOString();
          if (delivered) {
            patch.delivered_at = delivered.at;
            patch.stage = 'entregue';
            patch.status = 'delivered';
            patch.delivered_source = 'carrier';
            patch.delivery_estimate = null;
          }
          sim.real_events = merged;
          if (delivered) {
            sim.delivered_at = delivered.at;
            sim.stage = 'entregue';
          }
        }
        if (Object.keys(patch).length) {
          await supabase.from('shipment_simulations').update(patch).eq('id', sim.id);
        }
      } catch (e) {
        console.error('Sincronização do rastreio falhou', (e as Error).message);
      }
    }

    if (localDelivery) {
      const localAt = String(sim.stage_started_at || sim.posted_at || now.toISOString());
      events = [{ title: 'Entrega em Valadares, MG', at: localAt }];
      statusLabel = 'Entrega em Valadares, MG';
    } else if (sim.kind === 'order') {
      const { data: cfgRow } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', 'shipment_stage_config')
        .maybeSingle();
      const base: StageConfig = { ...DEFAULT_STAGE_CONFIG, ...(cfgRow?.value as any || {}) };
      const cfg: StageConfig = clampStageConfig({ ...base, ...((sim.stage_days as any) || {}) });

      const fulfillment = String(sim.fulfillment || 'carrier');
      const labels = fulfillment === 'pickup' ? PICKUP_LABEL : STAGE_LABEL;
      const started = new Date(sim.stage_started_at as string);
      const times = stageTimes(started, cfg);
      const history = (sim.stage_history as Record<string, string>) || {};
      const persisted = String(sim.stage || 'em_separacao') as StageKey;
      // Retirada na loja nunca vira "pronto para retirada" sozinha.
      const autoRaw = autoStage(started, cfg, now);
      const auto: StageKey = fulfillment === 'pickup' && autoRaw === 'enviado' ? 'embalado' : autoRaw;
      const reached: StageKey =
        STAGE_ORDER.indexOf(persisted) >= STAGE_ORDER.indexOf(auto) ? persisted : auto;

      const stageAt = (k: StageKey, fallback: Date, i: number) =>
        history[k] ? new Date(history[k]).toISOString() : naturalTime(fallback, code, i);

      // Se o envio real aconteceu antes do cronograma automático, as etapas
      // anteriores não podem aparecer DEPOIS do "enviado".
      // Data efetiva do "enviado": a mais cedo entre o envio real e o 3º dia útil.
      const realShippedMs = history.enviado ? new Date(history.enviado).getTime() : null;
      const autoShippedMs = fulfillment === 'pickup'
        ? null
        : new Date(naturalTime(times.enviado, code, 3)).getTime();
      const shippedMs = realShippedMs != null && autoShippedMs != null
        ? Math.min(realShippedMs, autoShippedMs)
        : (realShippedMs ?? (autoShippedMs != null && autoShippedMs <= now.getTime() ? autoShippedMs : null));
      const autoStages: StageKey[] = ['em_separacao', 'separado', 'embalado'];
      autoStages.forEach((k, i) => {
        if (STAGE_ORDER.indexOf(reached) >= STAGE_ORDER.indexOf(k)) {
          let at = stageAt(k, (times as any)[k], i);
          if (!history[k] && shippedMs && new Date(at).getTime() > shippedMs) {
            at = new Date(shippedMs - (3 - i) * 60 * 60 * 1000).toISOString();
          }
          events.push({ title: labels[k], detail: STAGE_DETAIL[k], at });
        }
      });

      if (STAGE_ORDER.indexOf(reached) >= STAGE_ORDER.indexOf('enviado')) {
        events.push({
          title: labels.enviado,
          detail: fulfillment === 'pickup'
            ? 'Seu pedido está pronto para retirada na loja.'
            : STAGE_DETAIL.enviado,
          at: shippedMs != null ? new Date(shippedMs).toISOString() : stageAt('enviado', now, 3),
        });
      }

      // Enquanto o código real não é registrado na Conferência, damos sensação de
      // movimento com duas linhas genéricas contadas a partir do "enviado".
      if (
        STAGE_ORDER.indexOf(reached) >= STAGE_ORDER.indexOf('enviado') &&
        fulfillment !== 'pickup' &&
        !sim.real_tracking_code &&
        !sim.delivered_at
      ) {
        const shippedAt = new Date(events[events.length - 1]?.at || now);
        POST_SHIPPED_STEPS.forEach((step, i) => {
          const when = addDays(shippedAt, step.days, cfg.business_days);
          if (when.getTime() > now.getTime()) return;
          events.push({
            title: step.title,
            detail: step.detail,
            at: naturalTime(when, code, 10 + i),
          });
        });
      }

      // Eventos reais da transportadora, já traduzidos e sem citar a empresa.
      const real = Array.isArray(sim.real_events) ? (sim.real_events as any[]) : [];
      const sentAt = events.length ? new Date(events[events.length - 1].at).getTime() : 0;
      // NÃO REMOVER: mostrar só a primeira saída real da origem, sem cidade/estado;
      // demais eventos de origem seguem ocultos e a trava de coerência é preservada.
      events.push(...publicRealTrackingEvents(real, String(sim.origin_city || ''), fulfillment, sentAt, now));

      // Aviso manual da equipe (extravio, atraso, conferência de endereço...).
      // Entra na data em que foi marcado; se depois disso chegou movimentação
      // real, ela fica por cima e o aviso permanece no histórico.
      // Pode haver vários avisos; o formato antigo (aviso único) segue aceito.
      const listed = Array.isArray(sim.incidents) ? (sim.incidents as any[]) : [];
      const manual = listed.length
        ? listed
        : sim.incident_type ? [{ type: sim.incident_type, at: sim.incident_at }] : [];
      for (const item of manual) {
        const incident = INCIDENT_LABEL[String(item?.type || '') as IncidentType];
        if (!incident) continue;
        const when = new Date((item?.at as string) || now);
        const t = Number.isNaN(when.getTime()) ? now.getTime() : when.getTime();
        events.push({
          title: incident.title,
          detail: incident.detail,
          at: new Date(Math.min(t, now.getTime())).toISOString(),
        });
      }

      // Nunca mostramos entrega por conta própria: só quando o evento real diz.
      events = events.filter((e) => new Date(e.at).getTime() <= now.getTime() + 60000);
      events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
      statusLabel = events[events.length - 1]?.title ?? labels.em_separacao;
    } else {
      const all = legacyTimeline(sim, code);
      const passed = all.filter((e) => new Date(e.at).getTime() <= now.getTime());
      events = passed.length ? passed : [all[0]];
      statusLabel = events[events.length - 1]?.title ?? 'Pedido enviado';
    }

    // Pedido enviado em mais de um pacote: a cliente acompanha cada pacote, nunca só o último.
    // Só consulta depois que algo saiu; envio único não tem pacotes e segue como sempre.
    let packageInfo: PublicPackages | null = null;
    if (sim.kind === 'order' && sim.sale_id && !localDelivery && (sim.real_tracking_code || sim.stage === 'enviado' || sim.stage === 'entregue')) {
      try {
        const { data: merged } = await supabase.from('shipment_simulations').select('sale_id').eq('merged_into_id', sim.id).not('sale_id', 'is', null).limit(100);
        const saleIds = [...new Set([sim.sale_id as string, ...((merged || []) as { sale_id: string }[]).map((m) => m.sale_id)])];
        const { data: pkgRows } = await supabase.from('pos_sale_packages')
          .select('sale_id,seq,tracking_code,tracking_carrier,shipped_at,items,real_events,real_service_code,delivered_at,last_real_sync')
          .in('sale_id', saleIds).order('seq').limit(200);
        const rows = (pkgRows || []) as (PackageRow & { tracking_carrier: string | null; real_service_code: string | null; last_real_sync: string | null })[];
        if (rows.length) {
          const currentCode = String(sim.real_tracking_code || '').trim().toUpperCase();
          // Pacote anterior ao que o acompanhamento segue agora: atualiza as movimentações dele no máximo a cada 30 minutos.
          const seen = new Set<string>();
          for (const row of rows) {
            const pkgCode = String(row.tracking_code || '').trim().toUpperCase();
            if (!pkgCode || pkgCode === currentCode || row.delivered_at || seen.has(pkgCode)) continue;
            seen.add(pkgCode);
            if (row.last_real_sync && now.getTime() - new Date(row.last_real_sync).getTime() < 30 * 60 * 1000) continue;
            try {
              let native: { servico_codigo: string } | null = null;
              if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(pkgCode)) {
                const { data } = await supabase.from('correios_shipments').select('servico_codigo').eq('codigo_objeto', pkgCode).overlaps('sale_ids', saleIds)
                  .not('status', 'in', '(cancelada,erro)').order('created_at', { ascending: false }).limit(1).maybeSingle();
                native = data;
              }
              const fetched = native ? await fetchCorreiosEvents(supabase, pkgCode)
                : await fetchFrenetEvents(pkgCode, row.real_service_code || guessServiceCode(row.tracking_carrier), { carrier: row.tracking_carrier });
              const patch: Record<string, unknown> = { last_real_sync: now.toISOString() };
              if (fetched) {
                const mergedEvents = mergeRealEvents(Array.isArray(row.real_events) ? (row.real_events as any[]) : [], fetched.events);
                const delivered = [...mergedEvents].reverse().find((e) => isDeliveredEvent(e.description, row.tracking_carrier, e));
                patch.real_events = mergedEvents;
                patch.real_service_code = native?.servico_codigo || ('serviceCode' in fetched ? fetched.serviceCode : null);
                if (delivered) patch.delivered_at = delivered.at;
                for (const same of rows) if (String(same.tracking_code || '').trim().toUpperCase() === pkgCode) { same.real_events = mergedEvents; if (delivered) same.delivered_at = delivered.at; }
              }
              await supabase.from('pos_sale_packages').update(patch).in('sale_id', saleIds).eq('tracking_code', row.tracking_code);
            } catch (e) {
              console.error('Rastreio do pacote anterior falhou', (e as Error).message);
            }
          }
          const [{ data: openItems }, { data: sales }] = await Promise.all([
            supabase.from('pos_sale_items').select('sale_id,product_name,variant_name,size,quantity,expedition_completed_qty').in('sale_id', saleIds).limit(500),
            supabase.from('pos_sales').select('id,status,status_cancelamento,expedition_deleted_at').in('id', saleIds).limit(100),
          ]);
          const live = new Set(((sales || []) as any[]).filter((s) => s.status !== 'cancelled' && s.status_cancelamento !== 'cancelado' && !s.expedition_deleted_at).map((s) => s.id));
          const remaining = ((openItems || []) as any[]).filter((i) => live.has(i.sale_id))
            .map((i) => ({ name: i.product_name, variant: i.variant_name, size: i.size, qty: (Number(i.quantity) || 0) - (Number(i.expedition_completed_qty) || 0) }))
            .filter((i) => i.qty > 0);
          const fulfillment = String(sim.fulfillment || 'carrier');
          packageInfo = publicPackages(rows, {
            currentCode, currentDeliveredAt: (sim.delivered_at as string | null) ?? null,
            currentRealEvents: Array.isArray(sim.real_events) ? (sim.real_events as unknown[]) : [],
            toPublic: (real, sentAt) => publicRealTrackingEvents(real as any[], String(sim.origin_city || ''), fulfillment, sentAt, now)
              .filter((e) => new Date(e.at).getTime() <= now.getTime() + 60000),
            remaining,
          });
        }
      } catch (e) {
        console.error('Pacotes do envio indisponíveis', (e as Error).message);
      }
    }

    const rawEstimate = sim.delivery_estimate as any;
    const deliveryEstimate = publicDeliveryEstimate(rawEstimate, sim.delivered_at);
    const visible = [...events].reverse();

    return new Response(
      JSON.stringify({
        tracking_code: code,
        status: statusLabel,
        customer_name: (sim.customer_name as string | null) ?? null,
        destination_city: (sim.destination_city as string | null) ?? null,
        destination_state: (sim.destination_state as string | null) ?? null,
        local_delivery: localDelivery,
        delivery_estimate: deliveryEstimate,
        delivery_estimate_pending: !sim.delivered_at && rawEstimate?.kind === 'quoting',
        order_reference: (sim.order_reference as string | null) ?? null,
        posted_at: events[0]?.at ?? null,
        events: visible,
        packages: packageInfo?.packages ?? null,
        remaining_items: packageInfo?.remaining ?? null,
        remaining_label: packageInfo?.remaining_label ?? null,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}));
