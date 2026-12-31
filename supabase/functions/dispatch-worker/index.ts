import { withAccessLog } from "../_shared/withAccessLog.ts";
// dispatch-worker
// Stateless durable worker: claims a small lease of dispatch_recipients,
// sends them via Meta Graph API, marks done. Designed to be spawned in parallel.
//
// Unlike the legacy dispatch-mass-send, this function does NOT chain itself.
// The orchestrator (cron) decides when to spawn more workers. Lease + SKIP LOCKED
// guarantees no duplicate sends even when many workers run concurrently.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { loadBlockedSuffixes, isBlocked, phoneKey } from "../_shared/blocked-guard.ts";
import { classifySendError, extractMetaErrorCode } from "../_shared/meta-send-error.ts";
import { tagTrackedComponents } from "../_shared/tracked-links.ts";
import { hasTrackableLink, tagDispatchComponents } from "../_shared/dispatch-tracking.ts";
import { checkTemplateUtility } from "../_shared/template-utility.ts";
import { checkTemplateGate, type GateResult } from "../_shared/template-gate.ts";
import { resolveMetaMediaId } from "../_shared/meta-media-cache.ts";
import { sendTextFallback } from "../_shared/meta-fallback.ts";

/**
 * Header de mídia: usa o media_id da Meta quando o upload deu certo (evita que a
 * Meta baixe a mesma URL a cada mensagem → erro 131053) e cai para `link` quando
 * o upload não foi possível.
 */
function mediaParam(kind: string, url: string, mediaIds: Map<string, string>) {
  const id = url ? mediaIds.get(url) : null;
  return id ? { type: kind, [kind]: { id } } : { type: kind, [kind]: { link: url } };
}



const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const BATCH = 45;
const CONCURRENCY = 45;
const MAX_RUNTIME_MS = 50_000; // safely under 60s edge timeout
const LEASE_SECONDS = 90;

interface VariableConfig { mode: string; staticValue: string; externalValue?: string; }

const COMPOSE_TOKENS: Array<[string, string]> = [
  ['{{primeiro_nome}}', '__first_name__'], ['{{nome_completo}}', '__full_name__'],
  ['{{telefone}}', '__phone__'], ['{{cidade}}', '__city__'], ['{{estado}}', '__state__'],
  ['{{segmento}}', '__segment__'], ['{{email}}', '__email__'], ['{{numero_calcado}}', '__shoe_size__'],
  ['{{cashback_valor}}', '__cashback_value__'], ['{{cashback_validade}}', '__cashback_expiry__'],
  ['{{cashback_minimo}}', '__cashback_min__'], ['{{cashback_codigo}}', '__cashback_code__'],
  ['{{cashback_dias}}', '__cashback_days__'],
];
const brl = (n: number) => `R$ ${(Number(n) || 0).toFixed(2).replace('.', ',')}`;

function resolveVariable(vc: VariableConfig, recipient: any): string {
  const cb = recipient?.cashback;
  switch (vc.mode) {
    // Campo externo: valor preenchido no momento do disparo (ex.: link da live).
    // É igual para todos os destinatários. Fallback vazio se não preenchido.
    case '__external__': return vc.externalValue ?? '';
    case '__first_name__': return recipient.first_name || (recipient.recipient_name || '').split(' ')[0] || 'Cliente';
    case '__full_name__': return recipient.recipient_name || 'Cliente';
    case '__phone__': return recipient.phone || '';
    case '__city__': return recipient.city || 'N/A';
    case '__state__': return recipient.state || 'N/A';
    case '__segment__': return recipient.segment || 'N/A';
    case '__email__': return recipient.email || 'N/A';
    // Número que a cliente calça (campanha por tamanho): vem do público dela; sem número o envio é barrado antes de chegar aqui.
    case '__shoe_size__': return recipient.shoe_size || '';
    case '__cashback_value__': return brl(cb?.total || 0);
    case '__cashback_expiry__': return cb?.expiresAt ? new Date(cb.expiresAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-';
    case '__cashback_min__': return brl(cb?.minPurchase || 0);
    case '__cashback_code__': return cb?.code || '-';
    case '__cashback_days__': {
      if (!cb?.expiresAt) return '0 dias';
      const d = Math.max(0, Math.ceil((new Date(cb.expiresAt).getTime() - Date.now()) / 86400000));
      return `${d} ${d === 1 ? 'dia' : 'dias'}`;
    }
    case '__composed__': {
      let text = vc.staticValue || '';
      for (const [tk, mode] of COMPOSE_TOKENS) {
        if (text.includes(tk)) text = text.split(tk).join(resolveVariable({ mode, staticValue: '' }, recipient));
      }
      return text.trim() || 'Cliente';
    }
    default: return vc.staticValue || 'Cliente';
  }
}

// Anexa o cashback ativo (soma, compra mínima, validade e código do mais recente) a cada destinatário.
async function attachCashback(supabase: any, rows: any[]) {
  const phones = Array.from(new Set(rows.map((r) => r.phone).filter(Boolean)));
  if (phones.length === 0) return;
  const { data, error } = await supabase.rpc('lookup_cashback_by_phones', { p_phones: phones });
  if (error) { console.error('cashback lookup', error.message); return; }
  const map = new Map<string, any>();
  for (const row of data || []) map.set(row.phone, row);
  for (const r of rows) {
    const row = map.get(r.phone);
    if (row) r.cashback = { total: Number(row.total_available) || 0, minPurchase: Number(row.min_purchase) || 0, expiresAt: row.expires_at, code: row.coupon_code };
  }
}

function usesShoeSize(cfg: Record<string, VariableConfig>): boolean {
  return Object.values(cfg || {}).some((v) => v?.mode === '__shoe_size__' || (v?.mode === '__composed__' && (v.staticValue || '').includes('{{numero_calcado}}')));
}

function usesCashback(cfg: Record<string, VariableConfig>): boolean {
  return Object.values(cfg || {}).some((v) => v?.mode?.startsWith('__cashback_') || (v?.mode === '__composed__' && (v.staticValue || '').includes('{{cashback_')));
}

// Distinct {{n}} numbers in a text, sorted ascending.
function extractVarNumbers(text?: string): number[] {
  if (!text) return [];
  const matches = text.match(/\{\{\s*(\d+)\s*\}\}/g) || [];
  const nums = matches.map((m) => parseInt(m.replace(/[^\d]/g, ''), 10));
  return Array.from(new Set(nums)).sort((a, b) => a - b);
}

// Builds the Meta "carousel" send component from the approved template's CAROUSEL
// definition + the per-card weekly content stored in variablesConfig:
//   card_{i}_image       → image link for that week
//   card_{i}_body_{n}    → text variable value for the card body
//   card_{i}_button_url_{j} → URL suffix for a card's URL button with {{n}}
function buildCarouselComponent(
  carouselComp: any,
  variablesConfig: Record<string, VariableConfig>,
  dispatchId?: string,
  mediaIds: Map<string, string> = new Map(),
): any {
  const tplCards = carouselComp?.cards || [];
  const cards = tplCards.map((tplCard: any, i: number) => {
    const cardComps: any[] = [];
    const imageUrl = variablesConfig[`card_${i}_image`]?.staticValue || '';
    cardComps.push({ type: 'header', parameters: [mediaParam('image', imageUrl, mediaIds)] });


    const cardBody = (tplCard.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BODY');
    const bodyVars = extractVarNumbers(cardBody?.text);
    if (bodyVars.length > 0) {
      cardComps.push({
        type: 'body',
        parameters: bodyVars.map((n) => ({ type: 'text', text: variablesConfig[`card_${i}_body_${n}`]?.staticValue || '' })),
      });
    }

    const cardBtns = (tplCard.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BUTTONS');
    (cardBtns?.buttons || []).forEach((b: any, idx: number) => {
      const btnType = (b.type || '').toUpperCase();
      if (btnType === 'URL' && (b.url || '').includes('{{')) {
        const suffix = variablesConfig[`card_${i}_button_url_${idx}`]?.staticValue || '';
        cardComps.push({ type: 'button', sub_type: 'url', index: idx.toString(), parameters: [{ type: 'text', text: suffix }] });
      } else if (btnType === 'QUICK_REPLY') {
        // Per-card payload so the webhook can identify exactly which card the customer tapped.
        // Format: bcq:<dispatchId>:<cardIndex>
        const payload = `bcq:${dispatchId || 'na'}:${i}`;
        cardComps.push({ type: 'button', sub_type: 'quick_reply', index: idx.toString(), parameters: [{ type: 'payload', payload }] });
      }
    });

    return { card_index: i, components: cardComps };
  });
  return { type: 'carousel', cards };
}

// Builds the resolved carousel structure (image + body + buttons per card) for
// storage in whatsapp_messages so the chat renders the full carousel.
function paramText(p: any): string {
  return typeof p?.text === 'string' ? p.text : '';
}
function buildCarouselPayloadForChat(
  templateComponents: any[],
  sentComponents: any[],
  variablesConfig: Record<string, VariableConfig> = {},
): any | null {

  const carouselDef = templateComponents.find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
  if (!carouselDef || !Array.isArray(carouselDef.cards)) return null;
  const sentCarousel = sentComponents.find((c: any) => (c.type || '').toLowerCase() === 'carousel');
  const sentCards: any[] = sentCarousel?.cards || [];

  const bodyDef = templateComponents.find((c: any) => (c.type || '').toUpperCase() === 'BODY');
  const sentBody = sentComponents.find((c: any) => (c.type || '').toLowerCase() === 'body');
  const subst = (text: string, params: any[]) =>
    (text || '').replace(/\{\{(\d+)\}\}/g, (_m: string, n: string) => paramText(params?.[parseInt(n, 10) - 1]) || `{{${n}}}`);
  const bubbleBody = bodyDef?.text ? subst(bodyDef.text, sentBody?.parameters || []) : '';

  const cards = carouselDef.cards.map((cardDef: any, i: number) => {
    const sentCard = sentCards.find((c: any) => c.card_index === i) || sentCards[i] || {};
    const comps: any[] = sentCard.components || [];
    const headerParams = comps.find((c: any) => (c.type || '').toLowerCase() === 'header')?.parameters || [];
    const hp = headerParams[0] || {};
    const cardBodyDef = (cardDef.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BODY');
    const cardBodyParams = comps.find((c: any) => (c.type || '').toLowerCase() === 'body')?.parameters || [];
    const body = cardBodyDef?.text ? subst(cardBodyDef.text, cardBodyParams) : '';
    const btnsDef = (cardDef.components || []).find((c: any) => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
    const buttons = btnsDef.map((b: any, idx: number) => {
      const type = (b.type || '').toUpperCase();
      let url = b.url || undefined;
      if (type === 'URL' && url && url.includes('{{')) {
        const sentBtn = comps.find((c: any) => (c.type || '').toLowerCase() === 'button' && (c.sub_type || '').toLowerCase() === 'url' && String(c.index) === String(idx));
        url = url.replace(/\{\{\d+\}\}/, paramText(sentBtn?.parameters?.[0]) || '');
      }
      return { type, text: b.text || '', url, phone_number: b.phone_number };
    });
    // Quando enviamos por media_id (sem link), o chat ainda precisa da URL original
    // para renderizar a imagem do card — pegamos de variablesConfig.
    const cardImageUrl = variablesConfig[`card_${i}_image`]?.staticValue || null;
    return { image_url: hp.image?.link || (hp.image?.id ? cardImageUrl : null), video_url: hp.video?.link || null, body, buttons };

  });

  return { type: 'carousel', body: bubbleBody, cards };
}

function buildComponentsForRecipient(
  templateComponents: any[],
  variablesConfig: Record<string, VariableConfig>,
  headerMediaUrl: string | null,
  recipient: any | null,
  hasDynamicVars: boolean,
  dispatchId?: string,
  mediaIds: Map<string, string> = new Map(),
) {

  const components: any[] = [];

  // ── Carousel templates take a dedicated path ──
  const carouselComp = templateComponents.find((c: any) => (c.type || '').toUpperCase() === 'CAROUSEL');
  if (carouselComp) {
    // Bubble body (above the cards) variables, if any.
    const bubble = templateComponents.find((c: any) => (c.type || '').toUpperCase() === 'BODY');
    const bubbleVars = extractVarNumbers(bubble?.text);
    if (bubbleVars.length > 0) {
      const resolveBubble = (n: number) => {
        const vc = variablesConfig[`body_${n}`];
        if (!vc) return '';
        if (vc.mode === '__external__') return vc.externalValue ?? '';
        if (vc.mode === '__static__' || !hasDynamicVars || !recipient) return vc.staticValue || 'Cliente';
        return resolveVariable(vc, recipient) || 'Cliente';
      };
      components.push({ type: 'body', parameters: bubbleVars.map((n) => ({ type: 'text', text: resolveBubble(n) })) });
    }
    components.push(buildCarouselComponent(carouselComp, variablesConfig, dispatchId, mediaIds));
    return components;
  }

  const bodyVars: { index: number; key: string }[] = [];

  const headerVars: { index: number; key: string }[] = [];
  const headerComp = templateComponents.find((c: any) => c.type === 'HEADER');
  const buttonsComp = templateComponents.find((c: any) => c.type === 'BUTTONS');

  for (const comp of templateComponents) {
    if (comp.text) {
      const matches = [...comp.text.matchAll(/\{\{(\d+)\}\}/g)];
      for (const m of matches) {
        const key = `${comp.type.toLowerCase()}_${m[1]}`;
        if (comp.type === 'BODY') bodyVars.push({ index: parseInt(m[1]), key });
        if (comp.type === 'HEADER') headerVars.push({ index: parseInt(m[1]), key });
      }
    }
  }

  const resolve = (key: string) => {
    const vc = variablesConfig[key];
    if (!vc) return '';
    if (vc.mode === '__external__') return vc.externalValue ?? '';
    if (vc.mode === '__static__') return vc.staticValue || 'Cliente';
    if (!recipient || !hasDynamicVars) return vc.staticValue || 'Cliente';
    return resolveVariable(vc, recipient) || 'Cliente';
  };

  if (headerComp && headerComp.format && headerComp.format !== 'TEXT' && headerMediaUrl) {
    const mediaType = headerComp.format.toLowerCase();
    components.push({
      type: 'header',
      parameters: [mediaParam(mediaType, headerMediaUrl, mediaIds)],
    });

  } else if (headerVars.length > 0) {
    components.push({
      type: 'header',
      parameters: headerVars.map(v => ({ type: 'text', text: resolve(v.key) })),
    });
  }

  if (bodyVars.length > 0) {
    components.push({
      type: 'body',
      parameters: bodyVars.map(v => ({ type: 'text', text: resolve(v.key) })),
    });
  }

  const urlButtons = (buttonsComp?.buttons || []).filter((b: any) => b.type === 'URL' && b.url?.includes('{{'));
  urlButtons.forEach((btn: any, idx: number) => {
    const suffix = variablesConfig[`button_url_${idx}`]?.staticValue || '';
    if (suffix) {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: idx.toString(),
        parameters: [{ type: 'text', text: suffix }],
      });
    }
  });

  return components;
}

function buildRenderedMessage(
  templateComponents: any[],
  variablesConfig: Record<string, VariableConfig>,
  recipient: any | null,
  hasDynamicVars: boolean,
): string {
  const parts: string[] = [];
  for (const comp of templateComponents) {
    if (comp.type === 'HEADER' && comp.text) {
      let text = comp.text;
      text = text.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => {
        const vc = variablesConfig[`header_${n}`];
        if (!vc) return `{{${n}}}`;
        if (vc.mode === '__external__') return vc.externalValue ?? '';
        if (vc.mode === '__static__' || !hasDynamicVars || !recipient) return vc.staticValue || '';
        return resolveVariable(vc, recipient);
      });
      parts.push(`*${text}*`);
    }
    if (comp.type === 'BODY' && comp.text) {
      let text = comp.text;
      text = text.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => {
        const vc = variablesConfig[`body_${n}`];
        if (!vc) return `{{${n}}}`;
        if (vc.mode === '__external__') return vc.externalValue ?? '';
        if (vc.mode === '__static__' || !hasDynamicVars || !recipient) return vc.staticValue || '';
        return resolveVariable(vc, recipient);
      });
      parts.push(text);
    }
    if (comp.type === 'FOOTER' && comp.text) {
      parts.push(`_${comp.text}_`);
    }
  }
  return parts.join('\n\n');
}

// Exportado para os testes do porteiro chamarem a função sem abrir servidor.
export const handler = withAccessLog("dispatch-worker", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const startedAt = Date.now();
  const workerId = `w_${crypto.randomUUID().slice(0, 8)}`;

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, serviceKey);

    const { dispatchId, testPhone, externalOverrides } = await req.json().catch(() => ({}));
    if (!dispatchId) {
      return new Response(JSON.stringify({ error: 'dispatchId required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const isTest = typeof testPhone === 'string' && testPhone.replace(/\D/g, '').length >= 8;

    // Load dispatch metadata once
    const { data: dispatch, error: dispErr } = await supabase
      .from('dispatch_history')
      .select('id,status,template_name,template_language,template_components,variables_config,has_dynamic_vars,header_media_url,whatsapp_number_id,track_clicks,audience_source,campaign_name,template_category,template_category_at_send')
      .eq('id', dispatchId)
      .single();

    if (dispErr || !dispatch) {
      return new Response(JSON.stringify({ error: 'Dispatch not found' }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!isTest && ['cancelled', 'paused', 'completed', 'failed'].includes(dispatch.status)) {
      return new Response(JSON.stringify({ skipped: true, status: dispatch.status }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Resolve WhatsApp credentials
    let phoneNumberId = '', accessToken = '', businessAccountId = '', gateNumberId: string | null = null;
    if (dispatch.whatsapp_number_id) {
      const { data } = await supabase
        .from('whatsapp_numbers')
        .select('id, phone_number_id, access_token, business_account_id')
        .eq('id', dispatch.whatsapp_number_id)
        .eq('is_active', true)
        .maybeSingle();
      if (data) { gateNumberId = data.id; phoneNumberId = data.phone_number_id; accessToken = data.access_token; businessAccountId = data.business_account_id || ''; }
    }
    if (!accessToken) {
      const { data } = await supabase
        .from('whatsapp_numbers')
        .select('id, phone_number_id, access_token, business_account_id')
        .eq('is_default', true).eq('is_active', true).maybeSingle();
      if (data) { gateNumberId = data.id; phoneNumberId = data.phone_number_id; accessToken = data.access_token; businessAccountId = data.business_account_id || ''; }
    }
    if (!accessToken || !phoneNumberId) {
      return new Response(JSON.stringify({ error: 'No WhatsApp credentials' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Campanha por tamanho (só esses disparos): imediatamente antes de enviar, a Meta precisa confirmar que o modelo
    // é de UTILIDADE agora. Outra categoria, troca pendente ou consulta que falha = não envia nada, as clientes são
    // liberadas (sem cota, sem "já recebeu") e a execução fica marcada como barrada com aviso para o dono.
    const isSizeCampaign = dispatch.audience_source === 'oferta_tamanho';
    if (isSizeCampaign) {
      const chk = await checkTemplateUtility({ accessToken, businessAccountId }, dispatch.template_name, dispatch.template_language || 'pt_BR');
      if (!chk.ok) {
        console.warn(`[${workerId}] campanha por tamanho barrada: ${chk.reason}`);
        if (!isTest) {
          const { error: barErr } = await supabase.rpc('campanha_tamanho_barrar', {
            p_dispatch_id: dispatchId, p_categoria: chk.category, p_detalhe: chk.reason, p_consulta_falhou: chk.failed,
          });
          if (barErr) console.error(`[${workerId}] campanha_tamanho_barrar`, barErr.message);
        }
        return new Response(JSON.stringify({ skipped: true, blocked: 'modelo_nao_utilidade', reason: chk.reason, test: isTest || undefined, success: false,
          error: isTest ? 'Envio barrado: a Meta não confirmou que este modelo é de utilidade.' : undefined }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    // Porteiro de categoria (todo disparo em massa): confere a categoria ATUAL na Meta antes de qualquer envio e de novo
    // a cada rodada. Marketing sem autorização deste disparo, troca pendente ou modelo não aprovado = pausa o restante
    // com o motivo; consulta que falha = não envia nada agora e as pessoas ficam na fila para a próxima rodada.
    const runGate = (): Promise<GateResult> => checkTemplateGate({
      supabase, whatsappNumberId: gateNumberId, cred: { accessToken, businessAccountId },
      templateName: dispatch.template_name, language: dispatch.template_language || 'pt_BR', kind: 'massa',
      origin: { kind: 'dispatch', id: dispatchId, label: dispatch.campaign_name || `Disparo ${dispatch.template_name}` },
      savedCategory: dispatch.template_category_at_send || dispatch.template_category || null,
    });
    const gateStop = async (g: GateResult, extra: Record<string, unknown> = {}) => {
      console.warn(`[${workerId}] porteiro barrou ${dispatch.template_name}: ${g.reason}`);
      if (!isTest && !g.retryable) {
        // Mesmo "Pausado" que a tela já usa: nada é marcado como enviado nem como falha.
        await supabase.from('dispatch_history').update({
          status: 'scheduled_paused', processing_batch: false, started_at: null, pause_reason: g.message.slice(0, 500),
        }).eq('id', dispatchId).in('status', ['sending', 'pending', 'scheduled']);
      }
      return new Response(JSON.stringify({ skipped: true, blocked: 'template_gate', paused: !isTest && !g.retryable, reason: g.reason, category: g.category,
        retryable: g.retryable, test: isTest || undefined, success: false, error: g.message, ...extra }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    };
    let lastGateCategory: string | null = null;
    const gateStamp = async (g: GateResult) => {
      // Categoria e custo do disparo passam a ser os conferidos na Meta agora (não os salvos na criação).
      if (isTest || !g.category || g.category === lastGateCategory) return;
      lastGateCategory = g.category;
      if (g.category !== String(dispatch.template_category_at_send || '').toUpperCase()) {
        const { error: stErr } = await supabase.rpc('dispatch_stamp_gate_category', { p_dispatch_id: dispatchId, p_category: g.category });
        if (stErr) console.error(`[${workerId}] dispatch_stamp_gate_category`, stErr.message);
      }
    };
    {
      const g = await runGate();
      if (!g.allowed) return await gateStop(g);
      await gateStamp(g);
    }

    const graphUrl = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
    const templateComponents = dispatch.template_components || [];
    const variablesConfig = dispatch.variables_config || {};
    const hasDynamicVars = dispatch.has_dynamic_vars || false;
    const headerMediaUrl = dispatch.header_media_url || null;

    // Detect a media header (IMAGE/VIDEO/DOCUMENT) so the chat record shows the
    // image/video/file that was actually sent with the template — not just text.
    const headerComp = templateComponents.find((c: any) => c.type === 'HEADER');
    const headerFormat = (headerComp?.format || 'TEXT').toUpperCase();
    const isMediaHeader = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat) && !!headerMediaUrl;
    const chatMediaType = isMediaHeader ? headerFormat.toLowerCase() : 'text';
    const chatMediaUrl = isMediaHeader ? headerMediaUrl : null;

    // ── ETAPA 1: subir a mídia UMA vez e usar media_id em todos os envios ──────
    // Antes cada mensagem carregava `image.link`, e a Meta rebaixava a URL a cada
    // envio → em picos o storage devolvia 500 e a Meta respondia 131053, matando
    // centenas de disparos. Agora resolvemos o media_id (cacheado em
    // meta_media_cache) antes do loop; se falhar, seguimos com o link.
    const mediaIds = new Map<string, string>();
    {
      const urls = new Set<string>();
      if (isMediaHeader && headerMediaUrl) urls.add(headerMediaUrl);
      for (const [key, vc] of Object.entries(variablesConfig as Record<string, any>)) {
        if (/^card_\d+_image$/.test(key) && vc?.staticValue) urls.add(vc.staticValue);
      }
      for (const u of urls) {
        const kind = u === headerMediaUrl && headerFormat !== 'IMAGE'
          ? (headerFormat.toLowerCase() as any)
          : 'image';
        const id = await resolveMetaMediaId(supabase, { url: u, kind, phoneNumberId, accessToken });
        if (id) mediaIds.set(u, id);
      }
      console.log(`[${workerId}] media_ids resolvidos: ${mediaIds.size}/${urls.size}`);
    }


    // ── TEST MODE ─────────────────────────────────────────────────────────────
    // Send a single test message to `testPhone` using the SAVED dispatch config
    // (same component builder as the real send), without touching dispatch_recipients
    // or dispatch status. `externalOverrides` (key → value) lets the caller fill/override
    // external-field variables so they can verify the live link renders correctly.
    if (isTest) {
      const testSuppression = await loadBlockedSuffixes(supabase, 'marketing');
      if (isBlocked(testSuppression, testPhone)) return new Response(JSON.stringify({ error: 'Contato suprimido de ações comerciais.', code: 'PURCHASE_BAN' }), { status: 403, headers: corsHeaders });
      // Merge external-field overrides into a shallow copy of variablesConfig.
      const testConfig: Record<string, any> = { ...variablesConfig };
      if (externalOverrides && typeof externalOverrides === 'object') {
        for (const [key, value] of Object.entries(externalOverrides)) {
          if (testConfig[key]) testConfig[key] = { ...testConfig[key], externalValue: value };
        }
      }

      let formatted = testPhone.replace(/\D/g, '');
      if (!formatted.startsWith('55')) formatted = '55' + formatted;

      const testRcp: any = { phone: formatted, recipient_name: 'Teste', first_name: 'Teste' };
      if (usesCashback(testConfig)) await attachCashback(supabase, [testRcp]);
      const components = await tagTrackedComponents(supabase, formatted,
        buildComponentsForRecipient(templateComponents, testConfig, headerMediaUrl, testRcp, hasDynamicVars, dispatchId, mediaIds),
        { source: 'dispatch_test', ref: dispatchId, whatsappNumberId: dispatch.whatsapp_number_id || null });

      const body: any = {
        messaging_product: 'whatsapp',
        to: formatted,
        type: 'template',
        template: { name: dispatch.template_name, language: { code: dispatch.template_language || 'pt_BR' } },
      };
      if (components.length > 0) body.template.components = components;

      try {
        const res = await fetch(graphUrl, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (res.ok) {
          return new Response(JSON.stringify({ test: true, success: true, wamid: data.messages?.[0]?.id || null }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ test: true, success: false, error: data.error?.message || JSON.stringify(data).slice(0, 300) }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      } catch (e) {
        return new Response(JSON.stringify({ test: true, success: false, error: String(e).slice(0, 300) }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }
    // ── END TEST MODE ─────────────────────────────────────────────────────────


    let totalSent = 0;
    let totalFailed = 0;
    let loops = 0;

    // Bloqueio cross-instância: contatos bloqueados em QUALQUER instância nunca
    // recebem disparo em massa. Carregado uma vez por execução do worker.
    const blockedSuffixes = await loadBlockedSuffixes(supabase, 'marketing');

    // Main loop: claim → send → mark, until time runs out or queue empty
    while (Date.now() - startedAt < MAX_RUNTIME_MS) {
      loops++;
      if (loops > 1) {
        // Reconfere a cada rodada (cache de 5 min): se a categoria mudar no meio, para ANTES de pegar mais gente.
        const g = await runGate();
        if (!g.allowed) {
          await supabase.rpc('refresh_dispatch_counts', { p_dispatch_id: dispatchId });
          return await gateStop(g, { workerId, sent: totalSent, failed: totalFailed });
        }
        await gateStamp(g);
      }
      const { data: claimed, error: claimErr } = await supabase.rpc('claim_dispatch_jobs', {
        p_dispatch_id: dispatchId,
        p_worker_id: workerId,
        p_batch_size: BATCH,
        p_lease_seconds: LEASE_SECONDS,
      });

      if (claimErr) {
        console.error(`[${workerId}] claim error:`, claimErr);
        break;
      }
      if (!claimed || claimed.length === 0) break;

      // Remove contatos bloqueados deste lote: marca como terminal ('blocked') para
      // não serem reenviados nem contarem como falha. Mutamos `claimed` no lugar
      // para manter o restante do fluxo intacto.
      if (blockedSuffixes.size > 0) {
        const blockedIds: string[] = [];
        for (let i = claimed.length - 1; i >= 0; i--) {
          if (isBlocked(blockedSuffixes, claimed[i].phone)) {
            blockedIds.push(claimed[i].id);
            claimed.splice(i, 1);
          }
        }
        if (blockedIds.length > 0) {
          await supabase.from('dispatch_recipients')
            .update({ status: 'blocked', last_error: 'contato bloqueado', lease_until: null })
            .in('id', blockedIds);
          console.log(`[${workerId}] ${blockedIds.length} destinatário(s) bloqueado(s) ignorado(s)`);
        }
        if (claimed.length === 0) continue;
      }


      // Enrich with WhatsApp display names (priority over CRM name)
      const variations: string[] = [];
      for (const r of claimed) {
        const d = (r.phone || '').replace(/\D/g, '');
        variations.push(d);
        variations.push(d.startsWith('55') ? d.slice(2) : '55' + d);
      }
      const { data: chatContacts } = await supabase
        .from('chat_contacts').select('phone, display_name, custom_name').in('phone', variations);
      const waNames = new Map<string, string>();
      for (const c of chatContacts || []) {
        if (!c.phone || (!c.display_name && !c.custom_name)) continue;
        waNames.set(c.phone.replace(/\D/g, '').slice(-8), c.custom_name || c.display_name);
      }
      for (const r of claimed) {
        const sfx = (r.phone || '').replace(/\D/g, '').slice(-8);
        const wa = waNames.get(sfx);
        if (wa && wa.trim()) {
          (r as any).first_name = wa.split(' ')[0];
          (r as any).recipient_name = wa;
        }
      }

      if (hasDynamicVars && usesCashback(variablesConfig)) await attachCashback(supabase, claimed);

      // "Número que ela calça": o número usado para montar o público dela nesta campanha. Sem número conhecido a
      // mensagem não sai (nunca um texto com número errado ou vazio).
      if (usesShoeSize(variablesConfig)) {
        const sizes = new Map<string, string>();
        if (isSizeCampaign) {
          const { data: members, error: sizeErr } = await supabase.from('campanha_oferta_publico')
            .select('phone_key, tamanho').eq('dispatch_id', dispatchId).eq('is_test', false)
            .in('phone_key', claimed.map((c: any) => phoneKey(c.phone)));
          if (sizeErr) console.error(`[${workerId}] número da cliente`, sizeErr.message);
          for (const m of members || []) if (/^\d{2}$/.test(String(m.tamanho || ''))) sizes.set(m.phone_key, m.tamanho);
        }
        const noSize: string[] = [];
        for (let i = claimed.length - 1; i >= 0; i--) {
          const size = sizes.get(phoneKey(claimed[i].phone));
          if (size) (claimed[i] as any).shoe_size = size;
          else { noSize.push(claimed[i].id); claimed.splice(i, 1); }
        }
        if (noSize.length > 0) {
          await supabase.from('dispatch_recipients')
            .update({ status: 'blocked', last_error: 'sem número de calçado para preencher a mensagem', lease_until: null })
            .in('id', noSize);
        }
        if (claimed.length === 0) continue;
      }

      // Rastreamento por pessoa: só quando o disparo tem link do nosso domínio de live.
      const trackCodes = new Map<string, string>();
      if (dispatch.track_clicks !== false && (hasTrackableLink(templateComponents) || hasTrackableLink(variablesConfig))) {
        const { data: codes, error: codeErr } = await supabase.rpc('dispatch_assign_tracking_codes', { p_ids: claimed.map((c: any) => c.id) });
        if (codeErr) console.error(`[${workerId}] tracking codes`, codeErr.message);
        for (const c of (codes || []) as any[]) if (c?.code) trackCodes.set(c.id, c.code);
      }

      async function sendOne(rcp: any) {
        let formatted = rcp.phone.replace(/\D/g, '');
        if (!formatted.startsWith('55')) formatted = '55' + formatted;

        const built = buildComponentsForRecipient(templateComponents, variablesConfig, headerMediaUrl, rcp, hasDynamicVars, dispatchId, mediaIds);
        const trackCode = trackCodes.get(rcp.id);
        const components = await tagTrackedComponents(supabase, formatted,
          trackCode ? tagDispatchComponents(built, templateComponents, trackCode, dispatchId) : built,
          { source: 'dispatch', ref: dispatchId, whatsappNumberId: dispatch.whatsapp_number_id || null });
        const rendered = buildRenderedMessage(templateComponents, variablesConfig, hasDynamicVars ? rcp : null, hasDynamicVars);
        const carouselPayload = buildCarouselPayloadForChat(templateComponents, components, variablesConfig);
        const body: any = {
          messaging_product: 'whatsapp',
          to: formatted,
          type: 'template',
          template: { name: dispatch.template_name, language: { code: dispatch.template_language || 'pt_BR' } },
        };
        if (components.length > 0) body.template.components = components;

        try {
          const res = await fetch(graphUrl, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const data = await res.json();
          if (res.ok) {
            return { ok: true, id: rcp.id, wamid: data.messages?.[0]?.id || null, phone: formatted, rendered, carouselPayload };
          }
          const errMsg = data.error?.message || JSON.stringify(data).slice(0, 200);
          const code = extractMetaErrorCode(data);
          return { ok: false, id: rcp.id, error: errMsg, code, phone: formatted, rendered, cls: classifySendError(code, errMsg) };
        } catch (e) {
          const errMsg = String(e).slice(0, 200);
          return { ok: false, id: rcp.id, error: errMsg, code: null, phone: formatted, rendered, cls: classifySendError(null, errMsg) };
        }
      }



      // Send in parallel chunks
      const sentRows: any[] = [];
      const failedRows: any[] = [];
      for (let i = 0; i < claimed.length; i += CONCURRENCY) {
        const chunk = claimed.slice(i, i + CONCURRENCY);
        const results = await Promise.allSettled(chunk.map(sendOne));
        for (const r of results) {
          if (r.status === 'fulfilled') {
            if (r.value.ok) sentRows.push(r.value); else failedRows.push(r.value);
          }
        }
      }

      // Persist outcomes using BULK operations to avoid exhausting the DB
      // connection pool (per-row UPDATEs + fire-and-forget inserts were the main
      // cause of the system-wide slowdown during mass dispatches).
      const persistOps: Promise<any>[] = [];

      // 1. Mark sent rows in a SINGLE statement (unnest of ids + wamids).
      if (sentRows.length > 0) {
        const ids = sentRows.map((s) => s.id);
        const wamids = sentRows.map((s) => s.wamid || '');
        persistOps.push(supabase.rpc('mark_dispatch_sent', { p_ids: ids, p_wamids: wamids }));

        // Log to whatsapp_messages in ONE batched insert (awaited, not orphaned).
        const messageRows = sentRows.map((s) => ({
          phone: s.phone,
          message: s.carouselPayload?.body || s.rendered || `[Template: ${dispatch.template_name}]`,
          direction: 'outgoing',
          message_id: s.wamid,
          status: 'sent',
          media_type: chatMediaType,
          media_url: chatMediaUrl,
          template_payload: s.carouselPayload || null,
          whatsapp_number_id: dispatch.whatsapp_number_id,
          is_mass_dispatch: true,
          source: 'broadcast',
        }));
        persistOps.push(supabase.from('whatsapp_messages').insert(messageRows));
      }

      // 2. Falhas: agora classificadas (ETAPA 2). Inentregável = terminal; mídia,
      //    rate limit e cobrança NÃO consomem tentativa (voltam para 'pending').
      if (failedRows.length > 0) {
        const terminal = failedRows.filter((f) => f.cls?.kind === 'undeliverable');
        const retryable = failedRows.filter((f) => f.cls?.kind !== 'undeliverable');
        const noAttempt = retryable.filter((f) => f.cls && !f.cls.countsAttempt);
        const withAttempt = retryable.filter((f) => !f.cls || f.cls.countsAttempt);
        const firstErr = failedRows[0]?.error || 'unknown';
        const firstCode = failedRows[0]?.code ?? null;

        if (terminal.length > 0) {
          persistOps.push(
            supabase.from('dispatch_recipients').update({
              status: 'failed', last_error: terminal[0].error, error_code: terminal[0].code ?? null, lease_until: null,
            }).in('id', terminal.map((f) => f.id)),
          );
        }
        if (noAttempt.length > 0) {
          persistOps.push(
            supabase.from('dispatch_recipients').update({
              status: 'pending', last_error: noAttempt[0].error, error_code: noAttempt[0].code ?? null, lease_until: null,
            }).in('id', noAttempt.map((f) => f.id)),
          );
        }
        if (withAttempt.length > 0) {
          const ids = withAttempt.map((f) => f.id);
          persistOps.push(
            supabase.from('dispatch_recipients').update({
              status: 'failed', last_error: firstErr, error_code: firstCode, lease_until: null,
            }).in('id', ids).gte('attempts', 3),
          );
          persistOps.push(
            supabase.from('dispatch_recipients').update({
              status: 'pending', last_error: firstErr, error_code: firstCode, lease_until: null,
            }).in('id', ids).lt('attempts', 3),
          );
        }

        // ── ETAPA 3: fallback multicanal ──────────────────────────────────────
        // Falhas não terminais elegíveis (mídia 131053 / cobrança 131042) ganham
        // uma segunda via em TEXTO por uma instância uazapi/wasender, para o
        // cliente não ficar sem receber nada.
        const fallbackTargets = retryable.filter((f) => f.cls?.fallbackEligible && f.rendered);
        if (fallbackTargets.length > 0) {
          const done = await Promise.allSettled(
            fallbackTargets.map((f) =>
              sendTextFallback(supabase, {
                phone: f.phone,
                text: f.rendered,
                supabaseUrl,
                serviceKey,
                reason: `meta_${f.code ?? 'erro'}`,
              }).then((r) => ({ f, r })),
            ),
          );
          const okIds: string[] = [];
          let provider = '';
          for (const d of done) {
            if (d.status === 'fulfilled' && d.value.r.ok) {
              okIds.push(d.value.f.id);
              provider = d.value.r.provider || provider;
            }
          }
          if (okIds.length > 0) {
            persistOps.push(
              supabase.from('dispatch_recipients').update({
                status: 'sent',
                fallback_provider: provider,
                fallback_at: new Date().toISOString(),
                sent_at: new Date().toISOString(),
                lease_until: null,
              }).in('id', okIds),
            );
            console.log(`[${workerId}] fallback entregou ${okIds.length} via ${provider}`);
          }
        }

        // Cobrança pendente na Meta (131042): nada mais passa. Pausa o disparo e
        // registra o motivo para o operador resolver o pagamento.
        const billing = failedRows.find((f) => f.cls?.pauseBatch);
        if (billing) {
          console.error(`[${workerId}] PAUSANDO disparo — erro de cobrança Meta: ${billing.error}`);
          await supabase.from('dispatch_history').update({
            status: 'paused',
            error_message: `Meta 131042 (cobrança pendente): ${String(billing.error).slice(0, 300)}`,
          }).eq('id', dispatchId);
          await Promise.all(persistOps);
          await supabase.rpc('refresh_dispatch_counts', { p_dispatch_id: dispatchId });
          return new Response(JSON.stringify({
            workerId, paused: true, reason: 'meta_billing_131042',
            sent: totalSent, failed: totalFailed + failedRows.length,
          }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      }

      await Promise.all(persistOps);


      totalSent += sentRows.length;
      totalFailed += failedRows.length;

      // Progresso por lote: soma só as linhas deste lote (sem recontar o disparo
      // inteiro). Recontagem completa continua no fim do worker e na finalização.
      await supabase.rpc('dispatch_counts_bump', {
        p_dispatch_id: dispatchId,
        p_ids: claimed.map((c: any) => c.id),
        p_worker_id: workerId,
      });
    }

    // Refresh aggregate counts ATOMICALLY and MONOTONICALLY. Previously each worker
    // ran its own COUNT then overwrote sent_count — a worker holding an older (lower)
    // snapshot could land its UPDATE after a worker with a higher count, regressing the
    // value. That race made the UI progress flap/reset (400 -> 0 -> 430 -> 0 -> 480).
    // refresh_dispatch_counts() counts + updates in a single statement using GREATEST,
    // so sent_count/failed_count can only ever go UP. Finalization stays owned by the
    // cron RPC finalize_completed_dispatches().
    await supabase.rpc('refresh_dispatch_counts', { p_dispatch_id: dispatchId });

    return new Response(JSON.stringify({
      workerId, loops, sent: totalSent, failed: totalFailed,
      elapsedMs: Date.now() - startedAt,
    }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (err) {
    console.error(`[${workerId}] fatal:`, err);
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
if (!Deno.env.get("EDGE_TEST_NO_SERVE")) serve(handler);
