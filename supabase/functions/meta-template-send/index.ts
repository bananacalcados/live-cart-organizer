import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
// Envia um template Meta WhatsApp (Cloud API) para um número.
// Parâmetros vêm já resolvidos pelo caller (ex.: livete-start-order).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { fetchTemplateDef, renderTemplateMessage } from "../_shared/meta-template-render.ts";
import { isAuthorizedCron } from "../_shared/cron-guard.ts";
import { checkTemplateGate, gateBlockedBody, resolveSendContext } from "../_shared/template-gate.ts";


const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface SendTemplateRequest {
  phone: string;                   // E.164 sem '+' (ex.: 553399999999)
  whatsappNumberId?: string;       // id em whatsapp_numbers
  templateName: string;
  language?: string;               // ex.: pt_BR
  bodyParameters?: string[];       // valores ordenados de {{1}}..{{N}}
  headerParameter?: string;        // valor para {{1}} do header (text-only nesta v1)
}

function sanitizeParam(v: string): string {
  // WhatsApp template params: sem \n, \t, e sem 4+ espaços
  return String(v ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{4,}/g, '   ')
    .slice(0, 1024);
}

async function getCredentials(supabase: any, whatsappNumberId?: string) {
  if (whatsappNumberId) {
    const { data } = await supabase
      .from('whatsapp_numbers')
      .select('id, phone_number_id, access_token, business_account_id')
      .eq('id', whatsappNumberId)
      .eq('is_active', true)
      .maybeSingle();
    if (data) return { numberId: data.id as string, phoneNumberId: data.phone_number_id, accessToken: data.access_token, businessAccountId: data.business_account_id || '' };
    // Explicit instance requested but inactive/not found → fail instead of using default.
    throw new Error(`Instância ${whatsappNumberId} não encontrada ou inativa — envio cancelado para evitar número errado.`);
  }

  const { data } = await supabase
    .from('whatsapp_numbers')
    .select('id, phone_number_id, access_token, business_account_id')
    .eq('is_default', true)
    .eq('is_active', true)
    .maybeSingle();
  if (data) return { numberId: data.id as string, phoneNumberId: data.phone_number_id, accessToken: data.access_token, businessAccountId: data.business_account_id || '' };
  return {
    numberId: null as string | null,
    phoneNumberId: Deno.env.get('META_WHATSAPP_PHONE_NUMBER_ID') || '',
    accessToken: Deno.env.get('META_WHATSAPP_ACCESS_TOKEN') || '',
    businessAccountId: Deno.env.get('META_WHATSAPP_BUSINESS_ACCOUNT_ID') || '',
  };
}


// Exportado para os testes do porteiro chamarem a função sem abrir servidor.
export const handler = withAccessLog("meta-template-send", async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
// Fase 4 auth: funcionário com módulo ou chamada interna (service_role + x-internal-call).
{ const denied = await requireStaffOrInternal(req, ["chat","pos","events","marketing","expedition"], false); if (denied) return denied; }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = (await req.json()) as SendTemplateRequest;
    const { phone, whatsappNumberId, templateName, language = 'pt_BR', bodyParameters = [], headerParameter } = body;

    if (!phone || !templateName) {
      return new Response(JSON.stringify({ error: 'phone and templateName are required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { numberId, phoneNumberId, accessToken, businessAccountId } = await getCredentials(supabase, whatsappNumberId);
    if (!phoneNumberId || !accessToken) {
      return new Response(JSON.stringify({ error: 'Meta credentials missing' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Porteiro: confere a categoria atual na Meta antes de qualquer chamada a /messages.
    const sendCtx = resolveSendContext(body as unknown as Record<string, unknown>, await isAuthorizedCron(req));
    const gate = await checkTemplateGate({ supabase, whatsappNumberId: numberId, cred: { accessToken, businessAccountId },
      templateName, language, kind: sendCtx.kind, origin: sendCtx.origin });
    if (!gate.allowed) {
      console.warn(`[template-gate] barrado ${templateName} (${sendCtx.kind}): ${gate.reason}`);
      return new Response(JSON.stringify(gateBlockedBody(gate)), {
        status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Definição do template (para renderizar o corpo completo no chat e saber o header)
    let templateDef: any | null = null;
    try {
      templateDef = await fetchTemplateDef(accessToken, businessAccountId, templateName, language);
    } catch (_e) { /* non-fatal */ }

    const headerDef = (templateDef?.components || []).find(
      (c: any) => (c.type || '').toUpperCase() === 'HEADER',
    );
    const headerFormat = String(headerDef?.format || 'TEXT').toUpperCase();

    const components: any[] = [];
    if (headerParameter && headerFormat === 'TEXT') {
      components.push({
        type: 'header',
        parameters: [{ type: 'text', text: sanitizeParam(headerParameter) }],
      });
    } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat)) {
      // Header de mídia: usa o link informado ou o exemplo aprovado do template.
      const link = headerParameter || headerDef?.example?.header_handle?.[0] || null;
      if (link) {
        const key = headerFormat.toLowerCase();
        components.push({
          type: 'header',
          parameters: [{ type: key, [key]: { link } }],
        });
      }
    }
    if (bodyParameters.length > 0) {
      components.push({
        type: 'body',
        parameters: bodyParameters.map((v) => ({ type: 'text', text: sanitizeParam(v) })),
      });
    }

    // O idioma real aprovado pode diferir do configurado (ex.: pt_BR x pt_PT).
    // Usa o idioma do template retornado pela Meta e, se ainda falhar (132001),
    // tenta os idiomas alternativos comuns.
    const primaryLanguage = templateDef?.language || language;
    const candidates = Array.from(
      new Set([primaryLanguage, language, 'pt_BR', 'pt_PT', 'pt', 'en_US'].filter(Boolean)),
    );

    const buildPayload = (lang: string) => ({
      messaging_product: 'whatsapp',
      to: phone,
      type: 'template',
      template: {
        name: templateName,
        language: { code: lang },
        ...(components.length > 0 ? { components } : {}),
      },
    });

    let resp: Response | null = null;
    let data: any = null;
    for (const lang of candidates) {
      const payload = buildPayload(lang);
      console.log('[meta-template-send] payload:', JSON.stringify(payload));
      resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      data = await resp.json();
      if (resp.ok) break;
      const code = data?.error?.code;
      if (code !== 132001) break; // outro erro: não adianta trocar idioma
      console.warn(`[meta-template-send] template ${templateName} não existe em ${lang}, tentando próximo idioma`);
    }

    if (!resp || !resp.ok) {
      console.error('[meta-template-send] Meta error:', data);
      return new Response(JSON.stringify({ error: 'Meta API error', details: data }), {
        status: resp?.status || 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }


    const messageId = data?.messages?.[0]?.id;

    // Log outgoing message — corpo completo do template com variáveis substituídas,
    // quebras de linha preservadas e imagem do header quando existir.
    let logText = `[template:${templateName}] ${bodyParameters.join(' | ')}`;
    let mediaUrl: string | null = null;
    let mediaType = 'text';
    try {
      if (templateDef) {
        const r = renderTemplateMessage(templateDef, components);
        if (r.text) logText = r.text;
        mediaUrl = r.mediaUrl;
        mediaType = r.mediaType;
      }
    } catch (_e) { /* mantém fallback */ }

    await supabase.from('whatsapp_messages').insert({
      phone,
      message: logText.slice(0, 4000),
      direction: 'outgoing',
      status: 'sent',
      media_url: mediaUrl,
      media_type: mediaType,
      whatsapp_number_id: whatsappNumberId || null,
      message_id: messageId || null,
    });


    return new Response(JSON.stringify({ success: true, messageId, templateName }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    console.error('[meta-template-send] error:', e);
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
if (!Deno.env.get("EDGE_TEST_NO_SERVE")) serve(handler);
