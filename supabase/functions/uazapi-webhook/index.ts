import { verifyMetaSignature, checkUrlToken, gateWebhook } from "../_shared/webhook-auth.ts";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { extractGroupNameText } from "../_shared/group-name-utils.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { routeMessage, isOperatorCooldownActive } from "../_shared/message-router.ts";
import { maybeSendAwayMessage } from "../_shared/away-message.ts";
import { uazapiInstance, rehostMedia } from "../_shared/uazapi-credentials.ts";
import { logRouting, type ResolutionMethod } from "../_shared/routing-log.ts";
import { processGroupMembershipEvent, recordGroupActivity, type GroupActivityType } from "../_shared/group-member-tracking.ts";
import { saveMetaAttribution, buildFbc, extractCtwaClid } from "../_shared/meta-attribution-memory.ts";
import { looksLikeBrLocal } from "../_shared/br-local-phone.ts";
import { isGroupChatOwner } from "../_shared/group-chat-owner.ts";
import { extractCrossellButton } from "../_shared/crossell-blocks.ts";
import { groupReceiptSkipReason } from "../_shared/uazapi-group-receipt-filter.ts";
import { formatVcardContactMessage } from "../_shared/contact-card.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

type AnyObj = Record<string, unknown>;

function asString(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v == null) return null;
  return String(v);
}

/**
 * Casa um telefone por DDD + 8 últimos dígitos (e NÃO apenas os 8 últimos, que
 * colidem entre DDDs diferentes). Cobre números salvos com e sem o 9º dígito.
 * Retorna os padrões ilike para usar em phone_e164 / whatsapp.
 */
function ddd8Patterns(phoneE164: string): string[] {
  const digits = (phoneE164 || "").replace(/\D/g, "");
  const local = digits.startsWith("55") ? digits.slice(2) : digits;
  if (local.length < 10) return [`%${digits.slice(-8)}`]; // fallback conservador
  const ddd = local.slice(0, 2);
  const last8 = local.slice(-8);
  return [`%${ddd}9${last8}`, `%${ddd}${last8}`];
}

/**
 * Verifica se o telefone pertence a um COMPRADOR real (total_orders > 0) na base
 * unificada. Contatos que existem mas nunca compraram NÃO contam como cliente,
 * para que possam voltar a ser captados como lead (medir recompra / público novo).
 */
async function isBuyerPhone(
  supabase: ReturnType<typeof createClient>,
  phoneE164: string,
): Promise<boolean> {
  const pats = ddd8Patterns(phoneE164);
  const orClause = pats.map((p) => `phone_e164.ilike.${p}`).join(",");
  const { data } = await supabase
    .from("crm_customers_v")
    .select("id")
    .gt("total_orders", 0)
    .or(orClause)
    .limit(1)
    .maybeSingle();
  return !!data;
}


/**
 * Procura recursivamente por um objeto `externalAdReply` (miniatura do anúncio
 * Click-to-WhatsApp) dentro do payload da uazapi. O provedor pode aninhar esse
 * bloco em diferentes níveis (message.content, contextInfo, etc.), então
 * varremos a árvore inteira até encontrá-lo.
 */
function findExternalAdReply(node: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 8 || node == null) return null;
  // Alguns campos vêm como JSON serializado (ex.: message.content). Tenta parsear.
  if (typeof node === "string") {
    const s = node.trim();
    if (s.length > 2 && (s[0] === "{" || s[0] === "[") && /adreply/i.test(s)) {
      try {
        return findExternalAdReply(JSON.parse(s), depth + 1);
      } catch { /* não era JSON */ }
    }
    return null;
  }
  if (typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === "externaladreply" && obj[key] && typeof obj[key] === "object") {
      return obj[key] as Record<string, unknown>;
    }
  }
  for (const key of Object.keys(obj)) {
    const found = findExternalAdReply(obj[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/** Monta o card de referral (anúncio CTWA) a partir de um externalAdReply. */
function buildAdReferral(ext: Record<string, unknown>): Record<string, unknown> | null {
  if (!ext) return null;
  const thumbUrl =
    asString(ext.thumbnailUrl) ||
    asString(ext.thumbnail_url) ||
    asString(ext.mediaUrl) ||
    asString(ext.imageUrl);
  const thumbB64 = asString(ext.thumbnail); // pode vir como base64 puro
  const media_url =
    thumbUrl ||
    (thumbB64 && !thumbB64.startsWith("http") ? `data:image/jpeg;base64,${thumbB64}` : thumbB64) ||
    null;
  const referral: Record<string, unknown> = {
    source_type: asString(ext.sourceType) || "ad",
    source_url: asString(ext.sourceUrl) || asString(ext.source_url),
    source_id: asString(ext.sourceId) || asString(ext.ctwaClid) || asString(ext.source_id),
    headline: asString(ext.title) || asString(ext.headline),
    body: asString(ext.body) || asString(ext.description),
    media_url,
  };
  // Normaliza para os tipos conhecidos do card. CTWA sempre vira "ad".
  const st = String(referral.source_type || "").toLowerCase();
  if (!["ad", "comment", "story_reply", "story_mention", "reel", "shared_post"].includes(st)) {
    referral.source_type = "ad";
  }
  // Só vale a pena guardar se houver algo para exibir.
  if (!referral.media_url && !referral.headline && !referral.body && !referral.source_url) return null;
  return referral;
}

/** Mapeia o mediaType da uazapi para o tipo genérico do sistema. */
function mapMediaType(t: string | null): string | null {
  switch ((t || "").toLowerCase()) {
    case "image":
    case "motion_photo":
      return "image";
    case "video":
    case "motion_video":
    case "ptv":
      return "video";
    case "audio":
    case "ptt":
      return "audio";
    case "sticker":
      return "image"; // stickers são tratados como imagem no sistema
    case "document":
      return "document";
    default:
      return null;
  }
}

/** Fallback: deduz o tipo a partir do messageType (ex.: "ImageMessage"). */
function mediaTypeFromMessageType(mt: string): string | null {
  const s = (mt || "").toLowerCase();
  if (s.includes("image")) return "image";
  if (s.includes("video")) return "video";
  if (s.includes("audio") || s.includes("ptt")) return "audio";
  if (s.includes("document")) return "document";
  return null;
}

/**
 * Normaliza um JID/telefone da uazapi.
 * Indivíduo: `5511999999999@s.whatsapp.net`. Grupo: `<id>@g.us`. LID: `...@lid`.
 */
function normalizeJid(jid: string | null): { phone: string; isGroup: boolean; isLid: boolean } {
  const raw = jid || "";
  const isGroup = raw.includes("@g.us") || raw.endsWith("-group");
  const isLid = raw.includes("@lid");
  // Remove sufixo de servidor e parte de device (:NN)
  let local = raw.split("@")[0].split(":")[0];
  let digits = local.replace(/\D/g, "");

  if (isGroup) {
    return { phone: digits, isGroup: true, isLid: false };
  }

  // Injeção do 9º dígito para números BR (padrão E.164 do projeto)
  // JID do WhatsApp (`...@s.whatsapp.net`) já vem SEMPRE com DDI. Só
  // adicionamos 55 em número cru que realmente pareça brasileiro — senão
  // números dos EUA (+1, 11 dígitos) viravam "55 + número" inexistente.
  if (!raw.includes("@") && looksLikeBrLocal(digits)) digits = "55" + digits;
  if (digits.startsWith("55") && digits.length === 12) {
    const ddd = digits.substring(2, 4);
    const number = digits.substring(4);
    digits = "55" + ddd + "9" + number;
  }

  return { phone: digits, isGroup: false, isLid };
}

/**
 * Resolve whatsapp_number_id.
 * Strong keys first: owner → token (these uniquely identify the real instance).
 * The ?number_id= query param is only a LAST resort and is flagged as suspect,
 * because a shared/misconfigured webhook URL would otherwise send every
 * instance's messages to the same number. When nothing matches, returns
 * numberId=null so the message is saved as "não identificada".
 */
interface UazapiResolution {
  numberId: string | null;
  method: ResolutionMethod;
  rawIdentifier: string | null;
  matched: boolean;
}

/**
 * Variantes do owner para casar com/sem o 9º dígito (BR). A uazapi costuma
 * enviar o owner SEM o nono dígito (12 dígitos), enquanto whatsapp_numbers
 * pode estar armazenado COM (13 dígitos). Geramos ambas as formas.
 */
function ownerVariants(owner: string): string[] {
  const digits = owner.replace(/\D/g, "");
  const variants = new Set<string>([digits]);
  // BR sem nono dígito: 55 + DDD(2) + 8 dígitos = 12 → adiciona variante com 9
  if (digits.startsWith("55") && digits.length === 12) {
    variants.add(digits.slice(0, 4) + "9" + digits.slice(4));
  }
  // BR com nono dígito: 55 + DDD(2) + 9 dígitos = 13 → adiciona variante sem 9
  if (digits.startsWith("55") && digits.length === 13 && digits[4] === "9") {
    variants.add(digits.slice(0, 4) + digits.slice(5));
  }
  return [...variants];
}

async function resolveNumberId(
  supabase: any,
  url: URL,
  payload: AnyObj,
): Promise<UazapiResolution> {
  // 1. owner (strong key) — is_active guard: a match on an INACTIVE instance is
  // treated as no-match → message becomes "não identificada", never attributed.
  const owner = asString(payload.owner) || asString((payload.message as AnyObj)?.owner);
  if (owner) {
    const { data } = await supabase
      .from("whatsapp_numbers")
      .select("id")
      .eq("provider", "uazapi")
      .in("uazapi_owner", ownerVariants(owner))
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();
    if (data) return { numberId: data.id as string, method: 'owner', rawIdentifier: owner, matched: true };
    console.warn(`[uazapi-webhook] owner ${owner} não corresponde a instância ATIVA (inativa ou inexistente)`);
  }

  // 2. token (strong key) — same is_active guard
  const token = asString(payload.token);
  if (token) {
    const { data } = await supabase
      .from("whatsapp_numbers")
      .select("id")
      .eq("provider", "uazapi")
      .eq("uazapi_token", token)
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();
    if (data) return { numberId: data.id as string, method: 'token', rawIdentifier: owner || token, matched: true };
    console.warn(`[uazapi-webhook] token não corresponde a instância ATIVA (inativa ou inexistente)`);
  }

  // 3. Query param (last resort — may be shared/misconfigured across instances)
  const fromParam = url.searchParams.get("number_id");
  if (fromParam) {
    console.warn(`[uazapi-webhook] resolved via query param (SUSPECT fallback): ${fromParam}`);
    return { numberId: fromParam, method: 'query_param', rawIdentifier: owner || token || fromParam, matched: true };
  }

  console.error("[uazapi-webhook] não foi possível resolver whatsapp_number_id");
  return { numberId: null, method: 'none', rawIdentifier: owner || token || null, matched: false };
}

/** Helpers de envio: usam SEMPRE os senders uazapi (respeita binding de instância). */
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function sendText(phone: string, message: string, numberId: string | null) {
  return fetch(`${SB_URL}/functions/v1/uazapi-send-message`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      "x-force-instance": "true",
    },
    body: JSON.stringify({ phone, message, whatsapp_number_id: numberId }),
  });
}

function sendMedia(
  phone: string,
  mediaUrl: string,
  mediaType: string,
  caption: string,
  numberId: string | null,
) {
  return fetch(`${SB_URL}/functions/v1/uazapi-send-media`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      "x-force-instance": "true",
    },
    body: JSON.stringify({ phone, mediaUrl, mediaType, caption, whatsapp_number_id: numberId }),
  });
}

serve(withAccessLog("uazapi-webhook", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const ok = (extra: AnyObj = {}) =>
    new Response(JSON.stringify({ success: true, ...extra }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const supabase = createClient(SB_URL, SB_KEY);
    if (!(await gateWebhook(supabase, 'uazapi', checkUrlToken(req, 'UAZAPI_WEBHOOK_TOKEN')))) {
      return new Response(JSON.stringify({ error: 'invalid signature' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const url = new URL(req.url);
    const payload = (await req.json().catch(() => ({}))) as AnyObj;
    const eventType = (asString(payload.EventType) || asString(payload.event) || "").toLowerCase();
    const instanceToken = asString(payload.token);
    const groupReceiptSkip = groupReceiptSkipReason(payload, url.searchParams.get("number_id"));

    // LOG BRUTO COMO PRIMEIRA AÇÃO (caixa-preta). Nunca pode bloquear o fluxo.
    let rawEventId: string | null = null;
    try {
      const { data: rawRow } = await supabase
        .from("webhook_events_raw")
        .insert({
          provider: "uazapi",
          event_type: eventType || null,
          owner: asString(payload.owner) || null,
          payload,
          ...(groupReceiptSkip ? { skip_reason: groupReceiptSkip } : {}),
        })
        .select("id")
        .maybeSingle();
      rawEventId = ((rawRow as AnyObj)?.id as string) ?? null;
    } catch (e) {
      console.error("[uazapi-webhook] raw log falhou:", (e as Error).message);
    }

    // Recibos agregados de grupos não são usados. Sai antes de resolver a
    // instância, atualizar mensagens ou aguardar a corrida de 2 segundos.
    if (groupReceiptSkip) return ok({ skipped: groupReceiptSkip });

    // Marca o motivo de descarte nas saídas silenciosas (deixa rastro).
    const markSkip = async (reason: string) => {
      if (!rawEventId) return;
      try {
        await supabase.from("webhook_events_raw").update({ skip_reason: reason }).eq("id", rawEventId);
      } catch (e) {
        console.error("[uazapi-webhook] markSkip falhou:", (e as Error).message);
      }
    };

    console.log(`[uazapi-webhook] event=${eventType} number_id=${url.searchParams.get("number_id")}`);

    const resolution = await resolveNumberId(supabase, url, payload);
    const numberId = resolution.numberId;

    // ───────────────────────── connection / qrcode ─────────────────────────
    if (eventType === "connection" || eventType === "qrcode") {
      if (numberId && instanceToken) {
        try {
          const r = await uazapiInstance("/instance/status", instanceToken, { method: "GET" });
          const inst = r.data?.instance || r.data;
          const statusBlock = r.data?.status || {};
          const statusStr = (inst?.status || "").toString().toLowerCase();
          const isOnline = Boolean(statusBlock?.connected) || statusStr === "connected";
          const qr = inst?.qrcode ?? inst?.qrCode ?? null;
          const update: AnyObj = { is_online: isOnline, last_health_check: new Date().toISOString() };
          if (isOnline) {
            update.uazapi_last_qr = null;
            update.uazapi_qr_updated_at = null;
          } else if (qr) {
            update.uazapi_last_qr = qr;
            update.uazapi_qr_updated_at = new Date().toISOString();
          }
          await supabase.from("whatsapp_numbers").update(update).eq("id", numberId);
        } catch (e) {
          console.error("[uazapi-webhook] connection refresh falhou:", (e as Error).message);
        }
      }
      return ok();
    }

    // ───────────────────────── status updates ─────────────────────────
    if (eventType === "messages_update" || eventType === "message_update") {
      const ev = (payload.event as AnyObj) || {};
      const statusRaw =
        asString(ev.Type) || asString(payload.state) || asString((payload.message as AnyObj)?.status);
      const ids: string[] = Array.isArray(ev.MessageIDs)
        ? (ev.MessageIDs as unknown[]).map((x) => asString(x)).filter(Boolean) as string[]
        : [asString((payload.message as AnyObj)?.messageid) || asString((payload.message as AnyObj)?.id)].filter(Boolean) as string[];
      if (statusRaw && ids.length > 0) {
        const status = statusRaw.toLowerCase();
        for (const mid of ids) {
          const { data: updated } = await supabase
            .from("whatsapp_messages")
            .update({ status })
            .eq("message_id", mid)
            .select("id");
          if (!updated || updated.length === 0) {
            // Race: status can arrive before the outgoing row is inserted. Retry once.
            await new Promise((r) => setTimeout(r, 2000));
            await supabase
              .from("whatsapp_messages")
              .update({ status })
              .eq("message_id", mid);
          }
        }
      }
      return ok();
    }

    // ───────────────────────── contacts ─────────────────────────
    if (eventType === "contacts") {
      const chat = (payload.chat as AnyObj) || {};
      const phoneRaw = asString(chat.phone) || asString(chat.wa_chatid);
      const name = asString(chat.wa_name) || asString(chat.name) || asString(chat.wa_contactName);
      if (phoneRaw && name) {
        const { phone, isGroup } = normalizeJid(phoneRaw);
        if (!isGroup && phone) {
          const suffix = phone.slice(-8);
          const { data: existing } = await supabase
            .from("chat_contacts")
            .select("id, custom_name")
            .like("phone", `%${suffix}`)
            .limit(5);
          if (existing && existing.length > 0) {
            for (const c of existing) {
              await supabase
                .from("chat_contacts")
                .update({ display_name: name, updated_at: new Date().toISOString() })
                .eq("id", (c as AnyObj).id);
            }
          } else {
            await supabase.from("chat_contacts").insert({ phone, display_name: name });
          }
        }
      }
      return ok();
    }

    // ───────────────────────── groups ─────────────────────────
    if (eventType === "groups") {
      const chat = (payload.chat as AnyObj) || {};
      const ev = (payload.event as AnyObj) || {};
      // O payload real da uazapi (whatsmeow GroupInfo) usa `event.JID`; mantemos
      // o fallback antigo em `chat.wa_chatid` por segurança.
      const groupId = (
        (asString(chat.wa_chatid) || asString(ev.JID) || "")
      ).replace("@g.us", "").replace(/\D/g, "");
      const name = extractGroupNameText(chat.wa_name, chat.name, ev.Name, ev.name, ev.Subject, ev.subject);
      if (groupId) {
        // Casa pelo ID normalizado (group_jid_base): o group_id gravado pode
        // ter sufixo (@g.us / -group) e o match direto nunca encontrava a linha.
        const { data: known } = await supabase
          .from("whatsapp_groups")
          .select("id")
          .eq("group_jid_base", groupId)
          .limit(1)
          .maybeSingle();
        if (known) {
          const update: AnyObj = {
            last_synced_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          if (name) update.name = name;
          await supabase.from("whatsapp_groups").update(update).eq("group_jid_base", groupId);
        }
      }
      // Rastreamento de movimentação de membros (entrou/saiu/promovido).
      // Isolado em try/catch interno — nunca derruba o webhook.
      await processGroupMembershipEvent(supabase, payload, numberId);
      return ok();
    }


    // ───────────────────────── messages ─────────────────────────
    if (eventType !== "messages" && eventType !== "message") {
      return ok({ ignored: eventType });
    }

    const message = (payload.message as AnyObj) || {};
    // Salvaguarda extra: nunca reprocessar o que enviamos via API.
    if (message.wasSentByApi === true) {
      await markSkip("wasSentByApi");
      return ok({ skipped: "wasSentByApi" });
    }

    const chatid = asString(message.chatid);
    if (!chatid) {
      await markSkip("no_chatid");
      return ok({ skipped: "no_chatid" });
    }

    const { phone: chatPhone, isGroup, isLid } = normalizeJid(chatid);
    let phone = chatPhone;

    // Resolve telefone real quando o chatid é um LID
    if (isLid && !isGroup) {
      const pn = normalizeJid(asString(message.sender_pn)).phone;
      if (pn && pn.length>=10 && pn.length<=13) {
        phone = pn;
        if(numberId) {
          const key=pn.replace(/^55/,'');
          const phoneKey=key.slice(0,2)+key.slice(-8);
          const {error:mapError}=await supabase.from('whatsapp_lid_phone_map').upsert({whatsapp_number_id:numberId,lid:chatPhone,phone_key:phoneKey,updated_at:new Date().toISOString()},{onConflict:'whatsapp_number_id,lid'});
          if(mapError)console.error('[uazapi-webhook] lid mapping failed',mapError.code);
        }
      }
    }

    const fromMe = Boolean(message.fromMe);
    const messageId = asString(message.messageid) || asString(message.id);
    const uazMediaType = asString(message.mediaType);
    let sysMediaType = mapMediaType(uazMediaType);
    const buttonContent = (message.content as AnyObj) || {};
    const buttonReply = extractCrossellButton(buttonContent);
    const buttonPayload = buttonReply.id;
    // Cartão de contato RECEBIDO: grava nome + número no formato que a conversa
    // reconhece (botão "Conversar"). Enviados pelo celular ficam como estavam,
    // para não mudar a conferência de mensagem repetida.
    const contactCardText =
      !fromMe && /contact/i.test(asString(message.messageType) || "")
        ? formatVcardContactMessage(message.content)
        : "";
    const text = contactCardText || asString(message.text) || buttonReply.title || "";
    const senderName =
      asString(message.senderName) || asString(message.groupName) || null;
    const statusRaw = asString(message.status);
    const status = statusRaw ? statusRaw.toLowerCase() : fromMe ? "sent" : "received";
    const messageType = (asString(message.messageType) || asString((message as AnyObj).type) || "").toLowerCase();

    // Figurinha: alguns payloads da uazapi não trazem `mediaType`, só o
    // messageType "stickerMessage". Sem isso a figurinha caía como "vazia".
    if (!sysMediaType && messageType.includes("sticker")) sysMediaType = "image";
    if (!sysMediaType && !messageType.includes("poll")) sysMediaType = mediaTypeFromMessageType(messageType);

    // Mensagem EDITADA: atualiza o texto da original em vez de inserir/descartar.
    const editedOf = asString((message as AnyObj).edited);
    if (editedOf) {
      const ec = (typeof message.content === "object" ? (message.content as AnyObj) : {}) || {};
      const newText = text || asString(ec.caption) || asString(ec.text) || "";
      if (newText) {
        const { data: upd } = await supabase
          .from("whatsapp_messages")
          .update({ message: newText })
          .eq("message_id", editedOf)
          .eq("phone", phone)
          .select("id");
        if (upd && upd.length > 0) {
          await markSkip("edited_applied");
          return ok({ skipped: "edited_applied" });
        }
      }
    }

    // Reação (emoji) chega sem texto e sem mídia — antes era descartada.
    const reactionText =
      asString((message as AnyObj).reaction) ||
      asString(((message as AnyObj).reaction as AnyObj)?.text) ||
      (messageType.includes("reaction") ? text : "") ||
      "";

    /**
     * Classifica o ENGAJAMENTO de um membro num grupo (voto/reação/comentário).
     * Roda em background — nunca segura o webhook nem o derruba.
     */
    const scheduleGroupActivity = (memberPhone: string | null) => {
      if (!isGroup || fromMe || !memberPhone) return;
      // Reação: messageType "reactionmessage" OU campo reaction no payload.
      const reactionEmoji =
        asString((message as AnyObj).reaction) ||
        asString(((message as AnyObj).reaction as AnyObj)?.text) ||
        null;
      const isReaction = messageType.includes("reaction") || Boolean(reactionEmoji);
      // Enquete (voto): messageType "pollupdatemessage" OU campo poll no payload.
      const isPoll = messageType.includes("poll") || Boolean((message as AnyObj).poll);

      let activityType: GroupActivityType;
      let content: string | null;
      if (isPoll) {
        activityType = "poll_vote";
        content = displayMessage || asString((message as AnyObj).poll) || null;
      } else if (isReaction) {
        activityType = "reaction";
        content = reactionEmoji || displayMessage || null;
      } else {
        activityType = "group_message";
        content = displayMessage || null;
      }

      const task = recordGroupActivity(supabase, {
        groupId: chatid,
        instanceId: numberId,
        phone: memberPhone,
        jid: asString(message.sender_pn) || asString(message.sender) || null,
        activityType,
        messageId,
        content,
        senderName,
      });
      try {
        // @ts-ignore EdgeRuntime está disponível no runtime de edge functions da Supabase.
        if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(task);
      } catch {
        // best-effort
      }
    };

    // Diagnostic: log how incoming (customer) messages were routed to an instance
    if (!fromMe && !isGroup) {
      await logRouting(supabase, {
        provider: "uazapi",
        senderPhone: phone,
        resolutionMethod: resolution.method,
        resolvedWhatsappNumberId: numberId,
        rawIdentifier: resolution.rawIdentifier,
        matched: resolution.matched,
        rawPayload: { owner: payload.owner, token: payload.token ? "***" : null, messageId },
      });
    }

    // Mídia é resolvida em SEGUNDO PLANO (após o insert e o return ok()).
    // No fluxo síncrono media_url é null — o webhook nunca segura a resposta
    // esperando download/rehost (que para vídeos grandes pode levar 30s+).
    const mediaUrl: string | null = null;

    /**
     * Baixa (/message/download) + re-hospeda a mídia e grava media_url na linha
     * já inserida, em background com EdgeRuntime.waitUntil. Nunca bloqueia o 200.
     */
    const scheduleMediaDownload = (rowId: string | null) => {
      if (!rowId || !sysMediaType || !messageId || !instanceToken) return;
      const token = instanceToken;
      const fileName = asString((message.content as AnyObj)?.fileName) || null;
      const task = (async () => {
        try {
          const dl = await uazapiInstance("/message/download", token, {
            method: "POST",
            body: { id: messageId, return_link: true },
          });
          const link = asString(dl.data?.url) || asString(dl.data?.fileURL);
          if (link) {
            const url = await rehostMedia(link, sysMediaType, fileName);
            if (url) {
              await supabase.from("whatsapp_messages").update({ media_url: url }).eq("id", rowId);
            }
          }
        } catch (e) {
          console.error("[uazapi-webhook] download mídia (bg) falhou:", (e as Error).message);
        }
      })();
      try {
        // @ts-ignore EdgeRuntime está disponível no runtime de edge functions da Supabase.
        if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(task);
      } catch {
        // Sem EdgeRuntime: deixa a task correr solta (best-effort).
      }
    };

    const caption =
      sysMediaType && typeof message.content === "object"
        ? asString((message.content as AnyObj)?.caption)
        : null;
    const displayMessage =
      text ||
      caption ||
      (sysMediaType ? `📎 ${sysMediaType}` : "") ||
      (reactionText ? `Reagiu: ${reactionText}` : "");
    if (!displayMessage && !mediaUrl) {
      // Votos de enquete chegam sem texto/mídia: ainda contam como engajamento.
      if (isGroup && !fromMe) {
        const memberPhone =
          normalizeJid(asString(message.sender_pn) || asString(message.sender)).phone || null;
        scheduleGroupActivity(memberPhone);
      }
      await markSkip("empty");
      return ok({ skipped: "empty" });
    }

    // Fase B: só a instância responsável do grupo grava a mensagem (cria/atualiza
    // o chat). As demais seguem alimentando atividade/membros e saem aqui.
    if (isGroup && !(await isGroupChatOwner(supabase, chatid, numberId))) {
      if (!fromMe) {
        scheduleGroupActivity(
          normalizeJid(asString(message.sender_pn) || asString(message.sender)).phone || null,
        );
      }
      await markSkip("group_not_responsible");
      return ok({ skipped: "group_not_responsible" });
    }

    const quotedId = asString(message.quoted) || null;

    // ───────── fromMe (enviado pelo celular físico, não via API) ─────────
    if (fromMe) {
      if (messageId && displayMessage) {
        const aiPrefixes = ["[IA]", "[IA-ADS]", "[IA-CONCIERGE]", "[IA-LIVETE]"];
        const toMatch = [displayMessage, ...aiPrefixes.map((p) => `${p} ${displayMessage}`)];
        for (const m of toMatch) {
          const { data: existing } = await supabase.rpc("dedup_outgoing_message", {
            p_phone: phone,
            p_message: m,
            p_whatsapp_number_id: numberId || null,
            p_cutoff_minutes: 5,
          });
          const row = existing?.[0];
          if (row) {
            if (!row.message_id) {
              await supabase
                .from("whatsapp_messages")
                .update({ message_id: messageId, status })
                .eq("id", row.id);
            }
            return ok({ dedup: true });
          }
        }
      }
      const { data: insertedFromMe } = await supabase.from("whatsapp_messages").insert({
        phone,
        message: displayMessage,
        direction: "outgoing",
        message_id: messageId,
        status,
        is_group: isGroup,
        whatsapp_number_id: numberId,
        quoted_message_id: quotedId,
        ...(sysMediaType ? { media_type: sysMediaType, media_url: mediaUrl } : {}),
      }).select("id").maybeSingle();
      scheduleMediaDownload(((insertedFromMe as AnyObj)?.id as string) ?? null);
      return ok();
    }

    // ───────── Mensagem recebida ─────────
    // Dedup por message_id
    if (messageId) {
      const { data: dup } = await supabase
        .from("whatsapp_messages")
        .select("id")
        .eq("message_id", messageId)
        .eq("phone", phone)
        .eq("direction", "incoming")
        .eq("whatsapp_number_id", numberId)
        .limit(1);
      if (dup && dup.length > 0) return ok({ dedup: true });
    }

    const rawParticipant =
      isGroup
        ? normalizeJid(asString(message.sender_pn) || asString(message.sender)).phone || null
        : null;

    // Miniatura do anúncio Click-to-WhatsApp (CTWA). Só em conversa individual.
    let adReferral: Record<string, unknown> | null = null;
    if (!isGroup) {
      const ext = findExternalAdReply(message) || findExternalAdReply(payload);
      if (ext) {
        adReferral = buildAdReferral(ext);
        if (adReferral) {
          console.log(`[uazapi-webhook] Ad referral (CTWA) detectado para ${phone}:`, JSON.stringify(adReferral));
        }
        // Memória de atribuição Meta (90 dias): guarda o clique do anúncio
        // para reinjetar o `fbc` quando a cliente converter dias depois.
        try {
          const clid =
            extractCtwaClid(ext) ||
            (asString((ext as Record<string, unknown>).sourceId) || null);
          if (clid) {
            const fbc = buildFbc(clid);
            saveMetaAttribution(supabase, {
              phone,
              fbc,
              ctwa_clid: clid,
              // Na uazapi o `sourceId` é o próprio ctwa_clid; só guardamos como
              // ad_id quando vier realmente um ID numérico de anúncio.
              ad_id: /^\d{6,}$/.test(String(asString((ext as Record<string, unknown>).sourceId) || ""))
                ? asString((ext as Record<string, unknown>).sourceId)
                : null,
              source_url: (adReferral?.source_url as string) || null,
              origin: "whatsapp_ctwa",
            }).catch(() => {});
          }
        } catch (e) {
          console.error("[uazapi-webhook] meta attribution error:", e);
        }
      } else {
        // Diagnóstico: se o payload parece conter dados de anúncio mas não
        // conseguimos extrair, logamos a mensagem crua para ajustar o parser.
        try {
          const raw = JSON.stringify(message);
          if (/adreply|ctwa|sourceurl|source_url|sourcetype/i.test(raw)) {
            console.log(`[uazapi-webhook] Payload de anúncio não reconhecido para ${phone}:`, raw.slice(0, 4000));
          }
        } catch { /* ignore */ }
      }
    }


    const { data: insertedIncoming, error: insErr } = await supabase.from("whatsapp_messages").insert({
      phone,
      message: displayMessage,
      direction: "incoming",
      message_id: messageId,
      status,
      is_group: isGroup,
      sender_name: senderName,
      sender_phone: rawParticipant,
      whatsapp_number_id: numberId,
      quoted_message_id: quotedId,
      ...(adReferral ? { referral: adReferral } : {}),
      ...(buttonPayload ? { button_payload: buttonPayload } : {}),
      ...(sysMediaType ? { media_type: sysMediaType, media_url: mediaUrl } : {}),
    }).select("id").maybeSingle();

    if (insErr) {
      if ((insErr as unknown as AnyObj).code === "23505") return ok({ dedup: true });
      console.error("[uazapi-webhook] erro ao salvar incoming:", insErr);
    } else {
      scheduleMediaDownload(((insertedIncoming as AnyObj)?.id as string) ?? null);
      // Mensagem automática de recesso (app_settings.away_message): 1x por contato/instância.
      // LID sem telefone resolvido não recebe (não há número confiável para responder).
      if (!isGroup && !(isLid && phone === chatPhone)) {
        await maybeSendAwayMessage(supabase, { phone, numberId, provider: "uazapi", isGroup, fromMe, chatId: chatid });
      }
      // Engajamento em grupo (voto/reação/comentário) → lead scoring.
      scheduleGroupActivity(rawParticipant);
      // Detecta sinais de indicação (cupom / telefone) — fire & forget
      fetch(`${SB_URL}/functions/v1/referral-detect-incoming`, {
        method: "POST",
        headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from_phone: phone, message_text: displayMessage }),
      }).catch(() => {});
    }


    // Reabre conversas finalizadas
    if (!isGroup) {
      // IMPORTANTE: reabre SOMENTE a instância que recebeu a mensagem.
      await supabase.rpc("reopen_finished_conversation", { p_phone: phone, p_whatsapp_number_id: numberId || null }).then(
        () => {},
        () => {},
      );
    }

    // NPS (apenas individual + texto numérico 0..10)
    if (!isGroup && text) {
      const score = Number(text.trim());
      if (!Number.isNaN(score) && score >= 0 && score <= 10) {
        const { data: openSurvey } = await supabase
          .from("chat_nps_surveys")
          .select("id")
          .eq("phone", phone)
          .is("responded_at", null)
          .order("sent_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (openSurvey) {
          await supabase
            .from("chat_nps_surveys")
            .update({ score, responded_at: new Date().toISOString() })
            .eq("id", openSurvey.id);
        }
      }
    }

    // Contatos + captura de leads
    if (senderName && !isGroup) {
      await supabase
        .from("chat_contacts")
        .upsert({ phone, display_name: senderName }, { onConflict: "phone", ignoreDuplicates: false });

      // Lead de anúncio (keyword)
      try {
        const { data: adKeywords } = await supabase
          .from("whatsapp_ad_keywords")
          .select("keyword, campaign_label")
          .eq("is_active", true);
        if (adKeywords && adKeywords.length > 0 && text) {
          const msgLower = text.toLowerCase();
          const matched = adKeywords.find((kw: AnyObj) =>
            msgLower.includes(String(kw.keyword).toLowerCase()),
          );
          if (matched) {
            // "customer" = comprador real (total_orders>0), casando DDD + 8 dígitos.
            const isCustomer = await isBuyerPhone(supabase, phone);

            await supabase.from("lp_leads").insert({
              name: senderName || null,
              phone,
              campaign_tag: (matched as AnyObj).campaign_label,
              source: "whatsapp_ad",
              converted: false,
              metadata: {
                campaign_label: (matched as AnyObj).campaign_label,
                keyword_matched: (matched as AnyObj).keyword,
                original_message: text.slice(0, 500),
                lead_status: isCustomer ? "customer" : "prospect",
                captured_at: new Date().toISOString(),
              },
            });
          }
        }
      } catch (e) {
        console.error("[uazapi-webhook] ad-lead erro:", (e as Error).message);
      }

      // Trigger de campanha de Live (fire & forget)
      if (text) {
        fetch(`${SB_URL}/functions/v1/live-campaign-trigger`, {
          method: "POST",
          headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ phone, message: text, sender_name: senderName, whatsapp_number_id: numberId }),
        }).catch(() => {});
      }

      // Lead orgânico (contato que NÃO é comprador — campanha semanal).
      // Critério = comprador real (total_orders>0), casando DDD + 8 dígitos.
      // Quem só existe como conversa/contato (nunca comprou) VOLTA a ser captado,
      // para medir recompra e público novo vs. já conhecido.
      try {
        const isBuyer = await isBuyerPhone(supabase, phone);
        if (!isBuyer) {
          const now = new Date();
          const d = now.getDate();
          const weekNum = d <= 7 ? 1 : d <= 14 ? 2 : d <= 21 ? 3 : 4;
          const mm = String(now.getMonth() + 1).padStart(2, "0");
          const yy = String(now.getFullYear()).slice(-2);
          const campaignTag = `contato-whats-${weekNum}-${mm}-${yy}`;
          const { data: existingLead } = await supabase
            .from("lp_leads")
            .select("id, campaign_tag")
            .eq("phone", phone)
            .like("campaign_tag", "contato-whats-%")
            .limit(1)
            .maybeSingle();
          if (existingLead) {
            if (existingLead.campaign_tag !== campaignTag) {
              await supabase
                .from("lp_leads")
                .update({ campaign_tag: campaignTag, name: senderName || existingLead.campaign_tag })
                .eq("id", existingLead.id);
            }
          } else {
            await supabase.from("lp_leads").insert({
              name: senderName || null,
              phone,
              campaign_tag: campaignTag,
              source: "organic_whatsapp",
              converted: false,
              metadata: { captured_at: new Date().toISOString() },
            });
          }
        }
      } catch (e) {
        console.error("[uazapi-webhook] organic-lead erro:", (e as Error).message);
      }
    }

    // Nome de grupo — usar SOMENTE o nome real do grupo (message.groupName),
    // NUNCA o nome do remetente (senderName). Caso o nome do grupo seja
    // desconhecido nesta mensagem, não sobrescreve o display_name existente,
    // evitando que o card do grupo fique com o nome da última pessoa que falou.
    if (isGroup) {
      const realGroupName = asString(message.groupName) || null;
      if (realGroupName) {
        await supabase
          .from("chat_contacts")
          .upsert({ phone, display_name: realGroupName }, { onConflict: "phone", ignoreDuplicates: false });
      }
    }

    // ───────── AUTO-REPLY ─────────
    if (!isGroup) {
      try {
        const { data: autoReplies } = await supabase
          .from("whatsapp_auto_replies")
          .select("*")
          .eq("whatsapp_number_id", numberId)
          .eq("is_active", true);
        const nowDate = new Date();
        const currentTime = nowDate.toTimeString().slice(0, 5);
        const currentDay = nowDate.getDay();
        for (const reply of autoReplies || []) {
          let shouldSend = false;
          if (reply.type === "welcome") {
            const { data: log } = await supabase
              .from("whatsapp_auto_reply_log")
              .select("id")
              .eq("phone", phone)
              .eq("whatsapp_number_id", numberId)
              .eq("type", "welcome")
              .gte("sent_at", new Date(nowDate.getTime() - 24 * 60 * 60 * 1000).toISOString())
              .limit(1);
            if (!log || log.length === 0) shouldSend = true;
          }
          if (reply.type === "away") {
            const isWorkDay = (reply.schedule_days as number[]).includes(currentDay);
            const isWorkHour =
              reply.schedule_start && reply.schedule_end
                ? currentTime >= reply.schedule_start && currentTime <= reply.schedule_end
                : true;
            if (!isWorkDay || !isWorkHour) {
              const { data: log } = await supabase
                .from("whatsapp_auto_reply_log")
                .select("id")
                .eq("phone", phone)
                .eq("whatsapp_number_id", numberId)
                .eq("type", "away")
                .gte("sent_at", new Date(nowDate.getTime() - 4 * 60 * 60 * 1000).toISOString())
                .limit(1);
              if (!log || log.length === 0) shouldSend = true;
            }
          }
          if (shouldSend) {
            sendText(phone, reply.message, numberId).catch((e) =>
              console.error("[uazapi-webhook] auto-reply send:", e),
            );
            await supabase.from("whatsapp_messages").insert({
              phone,
              message: reply.message,
              direction: "outgoing",
              status: "sent",
              whatsapp_number_id: numberId,
              channel: "whatsapp",
            });
            await supabase.from("whatsapp_auto_reply_log").insert({
              phone,
              whatsapp_number_id: numberId,
              type: reply.type,
            });
          }
        }
      } catch (e) {
        console.error("[uazapi-webhook] auto-reply erro:", (e as Error).message);
      }
    }

    // ───────── ROTEADOR CENTRAL ─────────
    if (!isGroup && (text || sysMediaType)) {
      const routeText = text || caption || (sysMediaType ? `[${sysMediaType}]` : "");
      const route = await routeMessage(supabase, { phone, messageText: routeText, isGroup, whatsappNumberId: numberId });
      console.log(`[uazapi-router] ${phone} → ${route.agent} (${route.reason})`);

      switch (route.agent) {
        case "livete":
          fetch(`${SB_URL}/functions/v1/livete-respond`, {
            method: "POST",
            headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({ phone, messageText: routeText, whatsappNumberId: numberId, mediaUrl, mediaType: sysMediaType }),
          }).catch((e) => console.error("livete-respond:", e));
          break;

        case "continue_session": {
          const cooldown = await isOperatorCooldownActive(supabase, phone);
          if (!cooldown && route.session) {
            const aiRes = await fetch(`${SB_URL}/functions/v1/automation-ai-respond`, {
              method: "POST",
              headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
              body: JSON.stringify({ prompt: route.session.prompt, phone, messageText: routeText, mediaUrl, mediaType: sysMediaType, whatsappNumberId: numberId }),
            });
            const aiData = await aiRes.json();
            if (aiRes.ok && aiData.reply) {
              const delay = Math.min(Math.max(aiData.reply.length * 50, 2000), 12000);
              await new Promise((r) => setTimeout(r, delay));
              await sendText(phone, aiData.reply, numberId);
              await supabase.from("whatsapp_messages").insert({
                phone, message: `[IA] ${aiData.reply}`, direction: "outgoing", status: "sent", whatsapp_number_id: numberId,
              });
              const newCount = (route.session.messages_sent || 0) + 1;
              if (newCount >= (route.session.max_messages || 50)) {
                await supabase.from("automation_ai_sessions").update({ is_active: false, messages_sent: newCount }).eq("id", route.session.id);
              } else {
                await supabase.from("automation_ai_sessions").update({ messages_sent: newCount, updated_at: new Date().toISOString() }).eq("id", route.session.id);
              }
            }
          }
          break;
        }

        case "ads": {
          const adsCooldown = await isOperatorCooldownActive(supabase, phone);
          if (!adsCooldown) {
            try {
              const adsRes = await fetch(`${SB_URL}/functions/v1/automation-ai-ads-respond`, {
                method: "POST",
                headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({ phone, messageText: routeText, campaignId: route.adCampaignId, whatsappNumberId: numberId, channel: "uazapi" }),
              });
              const adsData = await adsRes.json();
              if (adsRes.ok && adsData.keywordMediaUrl) {
                const delay = Math.min(Math.max((adsData.reply || "").length * 50, 2000), 12000);
                await new Promise((r) => setTimeout(r, delay));
                await sendMedia(phone, adsData.keywordMediaUrl, adsData.keywordMediaType || "document", adsData.keywordMediaCaption || "", numberId);
                await supabase.from("whatsapp_messages").insert({
                  phone, message: `[IA-ADS] 📎 ${adsData.keywordMediaCaption || "arquivo"}`, direction: "outgoing",
                  status: "sent", whatsapp_number_id: numberId, media_url: adsData.keywordMediaUrl, media_type: adsData.keywordMediaType,
                });
              }
              if (adsRes.ok && adsData.reply && adsData.reply.trim()) {
                await sendText(phone, adsData.reply, numberId);
                await supabase.from("whatsapp_messages").insert({
                  phone, message: `[IA-ADS] ${adsData.reply}`, direction: "outgoing", status: "sent", whatsapp_number_id: numberId,
                });
              }
            } catch (e) {
              console.error("[uazapi-router] ads-respond:", e);
            }
          }
          break;
        }

        case "none":
          break;

        case "legacy":
        default:
          fetch(`${SB_URL}/functions/v1/automation-trigger-incoming`, {
            method: "POST",
            headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({ phone, messageText: displayMessage, instance: "uazapi", isGroup, whatsappNumberId: numberId }),
          }).catch((e) => console.error("automation-trigger-incoming:", e));
          break;
      }
    }

    return ok();
  } catch (e) {
    console.error("[uazapi-webhook] error:", e);
    // Sempre 200 para a uazapi não reenviar em loop.
    return new Response(JSON.stringify({ success: false, error: (e as Error).message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}));
