import { withAccessLog } from "../_shared/withAccessLog.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { resolveUazapiCredentials, uazapiInstance, formatUazapiNumber } from "../_shared/uazapi-credentials.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type ActionResult = { ok: boolean; status: number; data: any };

/**
 * A uazapiGO v2 recebe o id da mensagem no campo `id` (não `messageId`) e, em
 * algumas instâncias, só reconhece o id completo `<dono>:<id>`. Tenta o id
 * puro; se a uazapi não achar, procura a mensagem na conversa e repete com o
 * id exato que ela devolve. Nunca tenta outra mensagem: só a que termina com o id pedido.
 */
async function withMessageId(token: string, msgId: string, phone: string | undefined, run: (id: string) => Promise<ActionResult>): Promise<ActionResult> {
  const first = await run(String(msgId));
  if (first.ok || !phone || String(msgId).includes(":")) return first;
  const digits = String(phone).replace(/\D/g, "");
  if (!digits) return first;
  const bare = String(msgId);
  const tried = new Set<string>([bare]);
  // Variantes com e sem o 9º dígito (celular BR).
  const chats = new Set<string>([digits]);
  if (digits.startsWith("55") && digits.length === 13) chats.add(digits.slice(0, 4) + digits.slice(5));
  if (digits.startsWith("55") && digits.length === 12) chats.add(digits.slice(0, 4) + "9" + digits.slice(4));
  let last = first;
  for (const chat of chats) {
    const found = await uazapiInstance("/message/find", token, { method: "POST", body: { chatid: `${chat}@s.whatsapp.net`, limit: 100 } });
    const list: any[] = Array.isArray(found.data) ? found.data : Array.isArray(found.data?.messages) ? found.data.messages : Array.isArray(found.data?.data) ? found.data.data : [];
    for (const m of list) {
      for (const cand of [m?.id, m?.messageid, m?.messageId]) {
        const c = String(cand ?? "");
        if (!c || tried.has(c) || !(c === bare || c.endsWith(`:${bare}`))) continue;
        tried.add(c);
        last = await run(c);
        if (last.ok) return last;
      }
    }
  }
  return last;
}

/**
 * uazapi-message-actions — editar, apagar, marcar como lida e reagir.
 *
 * Body:
 *  - action: 'edit' | 'delete' | 'read' | 'react'
 *  - whatsapp_number_id
 *  - msgId (edit/delete/read/react)
 *  - text (edit)
 *  - emoji (react — vazio remove a reação)
 *  - phone (react/markread — número do chat)
 */
serve(withAccessLog("uazapi-message-actions", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const { action, whatsapp_number_id, msgId, text, emoji, phone } = await req.json();
    const { token } = await resolveUazapiCredentials(whatsapp_number_id);

    let r: ActionResult;

    if (action === "edit") {
      if (!msgId || !text) return json({ error: "msgId e text são obrigatórios" }, 400);
      r = await withMessageId(token, msgId, phone, (id) => uazapiInstance("/message/edit", token, { method: "POST", body: { id, text } }));
    } else if (action === "delete") {
      if (!msgId) return json({ error: "msgId é obrigatório" }, 400);
      r = await withMessageId(token, msgId, phone, (id) => uazapiInstance("/message/delete", token, { method: "POST", body: { id } }));
    } else if (action === "read") {
      if (!msgId) return json({ error: "msgId é obrigatório" }, 400);
      r = await uazapiInstance("/message/markread", token, {
        method: "POST",
        body: { messageId: msgId },
      });
    } else if (action === "react") {
      if (!msgId || !phone) return json({ error: "msgId e phone são obrigatórios" }, 400);
      r = await uazapiInstance("/send/reaction", token, {
        method: "POST",
        body: { number: formatUazapiNumber(phone), messageId: msgId, emoji: emoji ?? "" },
      });
    } else {
      return json({ error: `action inválida: ${action}` }, 400);
    }

    if (!r.ok) return json({ error: "Falha na ação", details: r.data }, r.status);
    return json({ success: true, data: r.data });
  } catch (e) {
    console.error("[uazapi-message-actions] error:", e);
    return json({ error: (e as Error).message }, 500);
  }
}));
