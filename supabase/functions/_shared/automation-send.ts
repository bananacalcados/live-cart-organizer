// Shared sender for automation queue jobs (Etapa 1 — fila de automações).
//
// Both `automation-continue-flow` (first block, sent inline for instant reply)
// and `automation-queue-worker` (all remaining blocks, throttled) use this
// module, so the wire format is identical no matter who sends.

export type AutomationJobPayload =
  | {
      kind: "template";
      templateName: string;
      language?: string;
      components?: unknown[];
    }
  | {
      kind: "text";
      message?: string;
      mediaUrl?: string;
      mediaType?: string;
      type?: string;
    }
  | {
      kind: "interactive";
      body: string;
      buttons: string[];
    };

interface SendCtx {
  supabaseUrl: string;
  serviceKey: string;
  supabase: any;
}

/**
 * Sends one automation payload and persists it in whatsapp_messages.
 * Throws on a non-ok gateway response so the caller can retry / mark failed.
 */
export async function sendAutomationJob(
  ctx: SendCtx,
  phone: string,
  whatsappNumberId: string | null | undefined,
  payload: AutomationJobPayload,
  flowId?: string | null,
): Promise<void> {
  const { supabaseUrl, serviceKey, supabase } = ctx;
  const headers = {
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  if (payload.kind === "template") {
    const res = await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send-template`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        phone,
        templateName: payload.templateName,
        language: payload.language || "pt_BR",
        whatsappNumberId,
        // Porteiro de categoria: automação é o tipo mais rígido; a autorização de marketing é do fluxo.
        sendKind: "automacao",
        sendOrigin: flowId ? { kind: "flow", id: flowId } : undefined,
        components: payload.components && (payload.components as unknown[]).length > 0
          ? payload.components
          : undefined,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`template send failed (${res.status}): ${txt.slice(0, 400)}`);
    }
    return;
  }

  if (payload.kind === "interactive") {
    const bodyText = payload.body || "👇";
    const res = await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        phone,
        type: "interactive",
        whatsappNumberId,
        interactiveData: {
          body: bodyText,
          buttons: payload.buttons.slice(0, 3).map((title, idx) => ({ id: `btn-${idx}`, title })),
        },
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`interactive send failed (${res.status}): ${txt.slice(0, 400)}`);
    }
    const iOut: any = await res.json().catch(() => ({}));
    await supabase.from("whatsapp_messages").insert({
      phone,
      message: bodyText,
      direction: "outgoing",
      status: "sent",
      whatsapp_number_id: whatsappNumberId || null,
      message_id: iOut?.messageId || null,
    });
    return;
  }

  // plain text / media block — roteia pelo provider real da instância
  // (uazapi/wasender/zapi enviam pela própria função; Meta segue pela Cloud API).
  let provider = "meta";
  if (whatsappNumberId) {
    try {
      const { data: num } = await supabase
        .from("whatsapp_numbers")
        .select("provider")
        .eq("id", whatsappNumberId)
        .maybeSingle();
      provider = String(num?.provider || "meta");
    } catch (_e) { /* mantém meta */ }
  }
  if (["uazapi", "wasender", "zapi"].includes(provider)) {
    const fnName = payload.mediaUrl ? `${provider}-send-media` : `${provider}-send-message`;
    const body = payload.mediaUrl
      ? { phone, mediaUrl: payload.mediaUrl, mediaType: payload.mediaType || "image", caption: payload.message || "", whatsapp_number_id: whatsappNumberId }
      : { phone, message: payload.message, whatsapp_number_id: whatsappNumberId };
    const r = await fetch(`${supabaseUrl}/functions/v1/${fnName}`, {
      method: "POST",
      headers: { ...headers, "x-force-instance": "true" },
      body: JSON.stringify(body),
    });
    const out: any = await r.json().catch(() => ({}));
    if (!r.ok || out?.error) {
      throw new Error(`${provider} send failed (${r.status}): ${String(out?.message || out?.error || "").slice(0, 400)}`);
    }
    const { error: logErr } = await supabase.from("whatsapp_messages").insert({
      phone,
      message: payload.message || "",
      media_url: payload.mediaUrl || null,
      media_type: payload.mediaUrl ? (payload.mediaType || "image") : "text",
      direction: "outgoing",
      status: "sent",
      whatsapp_number_id: whatsappNumberId || null,
      message_id: out?.messageId || null,
    });
    if (logErr) console.error("[automation-send] log insert failed:", logErr.message);
    return;
  }

  // Texto e documento na instância oficial vão direto para a Cloud API, com o
  // arquivo enviado à Meta uma única vez (ver sendMetaDirect). O resto segue
  // pela função de envio, como antes.
  let metaOut: any = await sendMetaDirect(supabase, phone, whatsappNumberId, payload);
  if (!metaOut) {
    const res = await fetch(`${supabaseUrl}/functions/v1/meta-whatsapp-send`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        phone,
        message: payload.message,
        mediaUrl: payload.mediaUrl,
        mediaType: payload.mediaType,
        type: payload.type || (payload.mediaUrl ? payload.mediaType || "document" : "text"),
        whatsappNumberId,
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`text send failed (${res.status}): ${txt.slice(0, 400)}`);
    }
    metaOut = await res.json().catch(() => ({}));
  }
  const { error: logErr } = await supabase.from("whatsapp_messages").insert({
    phone,
    message: payload.message || "",
    media_url: payload.mediaUrl || null,
    media_type: payload.mediaUrl ? (metaOut?.mediaType || payload.mediaType || "document") : "text",
    direction: "outgoing",
    status: "sent",
    whatsapp_number_id: whatsappNumberId || null,
    message_id: metaOut?.messageId || null,
  });
  if (logErr) console.error("[automation-send] log insert failed:", logErr.message);
}

/** Errors that must never be retried (config / policy / permanent media issues). */
export function isTerminalSendError(msg: string): boolean {
  // Códigos como palavra inteira: "Retry after 47043ms" não é o código 470.
  return /\((40[0-3]|404)\)|\b(131053|132001|132000|470|131047)\b/.test(msg);
}

// ---------------------------------------------------------------------------
// Envio direto pela Cloud API (instância oficial)
//
// Cada resposta de automação passava por outra função, que baixava o arquivo e
// o reenviava à Meta a cada destinatário (um PDF de 34 MB por pessoa) e batia
// no limite de chamadas entre funções. Aqui o arquivo sobe uma vez e os envios
// seguintes reutilizam o mesmo id.
// ---------------------------------------------------------------------------

const GRAPH = "https://graph.facebook.com/v21.0";
const CREDS_TTL_MS = 5 * 60_000;
const MEDIA_TTL_MS = 6 * 60 * 60_000;
const credsCache = new Map<string, { at: number; phoneNumberId: string; accessToken: string }>();
const mediaCache = new Map<string, { at: number; id: Promise<string> }>();

const PLACEHOLDER = /^\s*[\[{(]?\s*(?:image|imagem|foto|photo|video|vídeo|audio|áudio|document|documento|file|arquivo)\s*[\]})]?\s*$/i;

/** Só texto e documento vão direto; imagem, vídeo e áudio têm conversões próprias na função de envio. */
export function metaDirectKind(payload: { message?: string; mediaUrl?: string; mediaType?: string; type?: string }): "text" | "document" | null {
  const type = payload.type && payload.type !== "text"
    ? payload.type
    : (payload.mediaUrl ? payload.mediaType || "document" : "text");
  if (type === "text") return !payload.mediaUrl && (payload.message || "").trim() ? "text" : null;
  if (type === "document") return payload.mediaUrl ? "document" : null;
  return null;
}

function documentMeta(url: string): { fileName: string; contentType: string } {
  let name = "document.pdf";
  try {
    const last = new URL(url).pathname.split("/").pop();
    if (last && last.includes(".")) name = last;
  } catch (_e) { /* mantém padrão */ }
  const ext = name.split(".").pop()?.toLowerCase();
  const contentType = ext === "pdf" ? "application/pdf"
    : ext === "doc" ? "application/msword"
    : ext === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    : "application/octet-stream";
  return { fileName: name, contentType };
}

// O id também fica guardado no banco: uma execução nova do worker reutiliza o
// arquivo já enviado em vez de subir 34 MB de novo (o que derrubava a execução).
const MEDIA_SETTING_TTL_MS = 7 * 24 * 60 * 60_000;
async function mediaSettingKey(numberId: string, url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return `meta_media_id:${numberId}:${hex}`;
}

async function forgetDocument(supabase: any, numberId: string, url: string): Promise<void> {
  mediaCache.delete(`${numberId}|${url}`);
  try { await supabase.from("app_settings").delete().eq("key", await mediaSettingKey(numberId, url)); } catch (_e) { /* noop */ }
}

async function uploadDocumentOnce(supabase: any, numberId: string, phoneNumberId: string, accessToken: string, url: string): Promise<string> {
  const key = `${numberId}|${url}`;
  const hit = mediaCache.get(key);
  if (hit && Date.now() - hit.at < MEDIA_TTL_MS) return hit.id;
  const id = (async () => {
    const settingKey = await mediaSettingKey(numberId, url);
    try {
      const { data } = await supabase.from("app_settings").select("value").eq("key", settingKey).maybeSingle();
      const saved = data?.value as { id?: string; at?: number } | null;
      if (saved?.id && saved.at && Date.now() - saved.at < MEDIA_SETTING_TTL_MS) return String(saved.id);
    } catch (_e) { /* sem cache salvo: sobe o arquivo */ }
    const uploaded = await uploadDocument(phoneNumberId, accessToken, url);
    try {
      await supabase.from("app_settings").upsert({ key: settingKey, value: { id: uploaded, at: Date.now() } }, { onConflict: "key" });
    } catch (_e) { /* cache é só otimização */ }
    return uploaded;
  })();
  mediaCache.set(key, { at: Date.now(), id });
  id.catch(() => mediaCache.delete(key));
  return id;
}

async function uploadDocument(phoneNumberId: string, accessToken: string, url: string): Promise<string> {
  {
    const file = await fetch(url);
    if (!file.ok) throw new Error(`text send failed (${file.status}): download do arquivo`);
    const { fileName, contentType } = documentMeta(url);
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", contentType);
    form.append("file", new Blob([await file.arrayBuffer()], { type: contentType }), fileName);
    const up = await fetch(`${GRAPH}/${phoneNumberId}/media`, {
      method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body: form,
    });
    const out: any = await up.json().catch(() => ({}));
    if (!up.ok || !out?.id) throw new Error(`text send failed (${up.status}): upload ${JSON.stringify(out).slice(0, 300)}`);
    return String(out.id);
  }
}

/**
 * Envia direto pela Cloud API. Devolve null quando o caso não se aplica (o
 * chamador segue pelo caminho antigo, que mantém todas as travas).
 */
async function sendMetaDirect(
  supabase: any,
  phone: string,
  whatsappNumberId: string | null | undefined,
  payload: { message?: string; mediaUrl?: string; mediaType?: string; type?: string },
): Promise<{ messageId: string | null } | null> {
  const kind = metaDirectKind(payload);
  if (!kind || !whatsappNumberId) return null;

  let creds = credsCache.get(whatsappNumberId);
  if (!creds || Date.now() - creds.at > CREDS_TTL_MS) {
    const { data } = await supabase
      .from("whatsapp_numbers")
      .select("phone_number_id, access_token, provider")
      .eq("id", whatsappNumberId)
      .eq("is_active", true)
      .maybeSingle();
    if (!data?.phone_number_id || !data?.access_token || String(data.provider || "meta") !== "meta") return null;
    creds = { at: Date.now(), phoneNumberId: data.phone_number_id, accessToken: data.access_token };
    credsCache.set(whatsappNumberId, creds);
  }

  let to = phone.replace(/\D/g, "");
  if (!to.startsWith("55")) to = "55" + to;

  // Mesma trava da instância oficial: só fala com quem já escreveu nesta
  // instância. Sem histórico aqui, deixa o caminho antigo decidir.
  const variants = [to, to.slice(2)];
  const { data: own } = await supabase
    .from("whatsapp_messages")
    .select("id")
    .in("phone", variants)
    .eq("direction", "incoming")
    .eq("whatsapp_number_id", whatsappNumberId)
    .limit(1);
  if (!own || own.length === 0) return null;

  let body: Record<string, unknown>;
  if (kind === "text") {
    body = { messaging_product: "whatsapp", to, type: "text", text: { body: payload.message } };
  } else {
    const id = await uploadDocumentOnce(supabase, whatsappNumberId, creds.phoneNumberId, creds.accessToken, payload.mediaUrl as string);
    const caption = (payload.message || "").trim();
    body = {
      messaging_product: "whatsapp", to, type: "document",
      document: caption && !PLACEHOLDER.test(caption) ? { id, caption } : { id },
    };
  }

  const res = await fetch(`${GRAPH}/${creds.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${creds.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const out: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    // id de arquivo recusado: descarta para subir de novo na próxima tentativa
    if (kind === "document") await forgetDocument(supabase, whatsappNumberId, payload.mediaUrl as string);
    throw new Error(`text send failed (${res.status}): ${JSON.stringify(out?.error || out).slice(0, 400)}`);
  }
  return { messageId: out?.messages?.[0]?.id || null };
}
