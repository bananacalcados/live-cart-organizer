import { withAccessLog } from "../_shared/withAccessLog.ts";
import { extractGroupNameText } from "../_shared/group-name-utils.ts";
import { withGroupSendRouting } from "../_shared/group-send-routing.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveWasenderCredentials, WASENDER_BASE, formatWasenderJid } from "../_shared/wasender-credentials.ts";
import { requireUser } from "../_shared/require-user.ts";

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

/** Extrai apenas os dígitos do JID do grupo (chave estável independente do sufixo). */
function groupDigits(raw: string): string {
  return String(raw || "").replace(/\D/g, "");
}



/**
 * wasender-groups — gestão de grupos WhatsApp via WaSender (usa a api_key da sessão).
 *
 * Body.action:
 *  - list                → lista todos os grupos
 *  - metadata            → { groupJid }
 *  - participants        → { groupJid }  (lista)
 *  - addParticipants     → { groupJid, participants: string[] }
 *  - removeParticipants  → { groupJid, participants: string[] }
 *  - updateParticipants  → { groupJid, participants: string[], action: 'promote'|'demote' }
 *  - settings            → { groupJid, settings: {...} }
 *  - picture             → { groupJid }
 *  - inviteLink          → { groupJid }
 *  - create              → { name, participants: string[] }
 *  - leave               → { groupJid }
 *  - sendMessage         → { groupJid, message, mentions?: string[] }
 */
serve(withAccessLog("wasender-groups", withGroupSendRouting("wasender", "groups", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const auth = await requireUser(req);
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const action = String(body.action || "");
    const { apiKey } = await resolveWasenderCredentials(body.whatsapp_number_id);
    const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };

    const call = async (path: string, method = "GET", payload?: unknown) => {
      const res = await fetch(`${WASENDER_BASE}${path}`, {
        method,
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, data };
    };

    const jid = body.groupJid ? formatWasenderJid(String(body.groupJid)) : undefined;
    let r: { ok: boolean; status: number; data: any };

    switch (action) {
      case "list": {
        r = await call(`/groups`);
        // Sincroniza para a tabela whatsapp_groups (mesmo formato do zapi-list-groups)
        if (r.ok && body.syncToDb) {
          try {
            const list: any[] = Array.isArray(r.data?.data)
              ? r.data.data
              : Array.isArray(r.data)
                ? r.data
                : [];
            const instanceId = String(body.whatsapp_number_id || "wasender");
            const rows = list
              .map((g: any) => {
                const groupId = g.jid || g.id || g.remoteJid || g.groupId;
                if (!groupId) return null;
                const participants = Array.isArray(g.participants)
                  ? g.participants.length
                  : (g.participantsCount ?? g.size ?? 0);
                return {
                  group_id: String(groupId),
                  group_jid_base: groupDigits(String(groupId)),
                  name: extractGroupNameText(g.subject, g.name, g.Name) || "Sem nome",
                  description: g.desc || g.description || null,
                  photo_url: g.imgUrl || g.pictureUrl || g.profilePicUrl || null,
                  participant_count: participants,
                  is_admin: Boolean(g.isAdmin || g.imAdmin),
                  instance_id: instanceId,
                  last_synced_at: new Date().toISOString(),
                };
              })
              .filter(Boolean) as any[];

            if (rows.length > 0) {
              const supabase = createClient(
                Deno.env.get("SUPABASE_URL")!,
                Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
              );

              // Atualiza nomes nas linhas já existentes casando pelo NÚMERO do grupo
              // (dígitos), independente do sufixo/instance_id — sem trocar id/group_id.
              try {
                const { data: existing } = await supabase
                  .from("whatsapp_groups")
                  .select("id, group_id");
                if (existing && existing.length > 0) {
                  const byDigits = new Map<string, string[]>();
                  for (const ex of existing as any[]) {
                    const d = groupDigits(ex.group_id);
                    if (!d) continue;
                    const arr = byDigits.get(d) || [];
                    arr.push(ex.id);
                    byDigits.set(d, arr);
                  }
                  for (const row of rows) {
                    const ids = byDigits.get(groupDigits(row.group_id));
                    if (!ids || ids.length === 0) continue;
                    await supabase
                      .from("whatsapp_groups")
                      .update({
                        name: row.name,
                        photo_url: row.photo_url,
                        participant_count: row.participant_count,
                        last_synced_at: row.last_synced_at,
                      })
                      .in("id", ids);
                  }
                }
              } catch (e) {
                console.error("[wasender-groups] name refresh falhou:", (e as Error).message);
              }

              const { error } = await supabase
                .from("whatsapp_groups")
                .upsert(rows.map((x) => ({ ...x, is_active: true })), { onConflict: "group_id,instance_id", ignoreDuplicates: false });
              if (error) console.error("[wasender-groups] sync error:", error.message);
              else console.log(`[wasender-groups] synced ${rows.length} groups`);
              let deactivated = 0;
              if (!error && body.whatsapp_number_id) {
                const liveDigits = new Set(rows.map((x: any) => groupDigits(x.group_id)));
                const { data: mine } = await supabase
                  .from("whatsapp_groups").select("id, group_id")
                  .eq("instance_id", instanceId).eq("is_active", true);
                const stale = (mine || []).filter((m: any) => !liveDigits.has(groupDigits(m.group_id))).map((m: any) => m.id);
                if (stale.length) {
                  await supabase.from("whatsapp_groups").update({ is_active: false }).in("id", stale);
                  deactivated = stale.length;
                }
              }
              return json({ success: true, data: r.data, total: rows.length, deactivated });
            }
          } catch (e) {
            console.error("[wasender-groups] syncToDb falhou:", (e as Error).message);
          }
        }
        break;
      }
      case "metadata":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/metadata`);
        break;
      case "participants":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/participants`);
        break;
      case "addParticipants":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/participants/add`, "POST", { participants: body.participants });
        break;
      case "removeParticipants":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/participants/remove`, "POST", { participants: body.participants });
        break;
      case "updateParticipants":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/participants/update`, "PUT", {
          participants: body.participants,
          action: body.participantAction || "promote",
        });
        break;
      case "settings":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/settings`, "PUT", body.settings || {});
        break;
      case "picture":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/picture`);
        break;
      case "inviteLink":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/invite-link`);
        break;
      case "create":
        r = await call(`/groups`, "POST", { name: body.name, participants: body.participants });
        break;
      case "leave":
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        r = await call(`/groups/${jid}/leave`, "POST");
        break;
      case "sendMessage": {
        if (!jid) return json({ error: "groupJid obrigatório" }, 400);
        const payload: Record<string, unknown> = { to: jid, text: body.message };
        if (Array.isArray(body.mentions) && body.mentions.length > 0) {
          payload.mentions = body.mentions;
        }
        r = await call(`/send-message`, "POST", payload);
        break;
      }
      default:
        return json({ error: `Ação desconhecida: ${action}` }, 400);
    }

    if (!r.ok) return json({ error: "Falha na operação de grupo", details: r.data }, r.status);
    return json({ success: true, data: r.data });
  } catch (e) {
    console.error("[wasender-groups] error:", e);
    return json({ error: (e as Error).message }, 500);
  }
})));
