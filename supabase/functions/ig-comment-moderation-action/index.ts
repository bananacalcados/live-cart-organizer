import { withAccessLog } from "../_shared/withAccessLog.ts";
// Ações da equipe na moderação: reexibir, "estava certo", responder dúvida e situação do contato.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { requireAuth } from "../_shared/requireAuth.ts";
import { resolveIgAccountByAccountId } from "../_shared/instagram-account.ts";
import { isAuthorizedCron } from "../_shared/cron-guard.ts";
import { isRateLimitError } from "../_shared/ig-moderation-rules.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("ig-comment-moderation-action", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  // Chamada interna do servidor (segredo de cron) só para o ocultar manual já aprovado pelo dono.
  if (req.headers.get("x-cron-secret") && await isAuthorizedCron(req)) {
    const sbi = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const b = await req.json().catch(() => null);
    if (b?.action !== "manual_hide") return json({ error: "ação não permitida" }, 403);
    return manualHide(sbi, null, b);
  }
  const denied = await requireAuth(req);
  if (denied) return denied;

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await sb.auth.getUser(token);
  const userId = u?.user?.id;
  if (!userId) return json({ error: "sessão inválida" }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "corpo inválido" }, 400); }
  const { id, action } = body || {};
  if (action === "manual_hide") return manualHide(sb, userId, body);
  if (typeof id !== "string" || !["unhide", "confirm", "public_reply", "contact"].includes(action)) {
    return json({ error: "parâmetros inválidos" }, 400);
  }
  const { data: row } = await sb.from("ig_comment_moderation").select("*").eq("id", id).maybeSingle();
  if (!row) return json({ error: "não encontrado" }, 404);
  const now = new Date().toISOString();

  if (action === "confirm") {
    if (!row.hidden_at) return json({ error: "comentário não está oculto" }, 400);
    await sb.from("ig_comment_moderation").update({ review_verdict: "correct", reviewed_by: userId, reviewed_at: now }).eq("id", id);
    return json({ ok: true });
  }

  if (action === "contact") {
    const st = body.contact_status;
    if (!["a_contatar", "contatado", "resolvido"].includes(st)) return json({ error: "situação inválida" }, 400);
    const note = typeof body.note === "string" ? body.note.slice(0, 2000) : row.contact_note;
    await sb.from("ig_comment_moderation").update({ contact_status: st, contact_note: note }).eq("id", id);
    return json({ ok: true });
  }

  const acc = await resolveIgAccountByAccountId(sb, row.ig_account_id);
  if (action === "unhide") {
    if (!row.hidden_at || row.unhidden_at) return json({ error: "comentário não está oculto" }, 400);
    const r = await fetch(`https://graph.instagram.com/v25.0/${row.comment_id}?hide=false&access_token=${encodeURIComponent(acc.accessToken)}`, { method: "POST" });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: "Instagram recusou", status: r.status, details: b }, r.status);
    await sb.from("ig_comment_moderation").update({
      unhidden_at: now, unhidden_by: userId, review_verdict: "wrong", reviewed_by: userId, reviewed_at: now, status: "kept",
      contact_status: row.contact_status === "a_contatar" ? null : row.contact_status,
    }).eq("id", id);
    return json({ ok: true });
  }

  // public_reply
  const message = String(body.message || "").trim().slice(0, 2000);
  if (!message) return json({ error: "mensagem vazia" }, 400);
  if (row.public_reply_sent_at) return json({ error: "já respondido" }, 409);
  const r = await fetch(`https://graph.instagram.com/v25.0/${row.comment_id}/replies`, {
    method: "POST",
    headers: { Authorization: `Bearer ${acc.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: "Instagram recusou", status: r.status, details: b }, r.status);
  await sb.from("ig_comment_moderation").update({ public_reply_sent_at: now, public_reply_by: userId, suggested_reply: message }).eq("id", id);
  return json({ ok: true });
}));

// Ocultar manualmente (admin): decisão do dono, sem IA, sem direct, sem resposta pública.
async function manualHide(sb: any, userId: string | null, body: any) {
  if (userId) {
    const { data: isAdmin } = await sb.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (isAdmin !== true) return json({ error: "apenas admin" }, 403);
  }
  const commentId = String(body.comment_id || "").trim();
  const accountId = String(body.ig_account_id || "").trim();
  if (!/^\d{5,30}$/.test(commentId) || !/^\d{5,30}$/.test(accountId)) return json({ error: "parâmetros inválidos" }, 400);
  const cls = ["acusacao", "ofensa_spam"].includes(body.class) ? body.class : "acusacao";
  const reason = String(body.reason || "ocultado manualmente").slice(0, 300);
  const now = new Date().toISOString();

  const { data: existing } = await sb.from("ig_comment_moderation").select("id,status,hidden_at,unhidden_at").eq("comment_id", commentId).maybeSingle();
  if (existing?.hidden_at && !existing.unhidden_at) return json({ ok: true, already: true, status: existing.status });
  if (existing?.status === "processing") return json({ error: "em processamento" }, 409);

  const acc = await resolveIgAccountByAccountId(sb, accountId);
  // 1 leitura para guardar contexto; falha aqui não impede o ocultar.
  let info: any = {};
  try {
    const r = await fetch(`https://graph.instagram.com/v25.0/${commentId}?fields=text,username,from,media{id,caption,media_product_type,media_url,thumbnail_url,permalink}&access_token=${encodeURIComponent(acc.accessToken)}`);
    if (r.ok) info = await r.json();
  } catch { /* segue */ }
  const base: Record<string, unknown> = {
    comment_id: commentId, ig_account_id: accountId,
    username: info.username || info.from?.username || body.username || null, from_id: info.from?.id || null,
    text_original: String(info.text || body.text || "(sem texto)").slice(0, 4000),
    media_id: info.media?.id || null, media_caption: info.media?.caption?.slice(0, 2000) || null,
    media_permalink: info.media?.permalink || null, media_thumb: info.media?.thumbnail_url || info.media?.media_url || null,
    media_product_type: info.media?.media_product_type || null,
    class: cls, ai_model: "manual", reason, classified_at: now, status: "processing",
  };
  // Reserva a linha como "processing" para o worker automático nunca pegá-la.
  const { data: saved, error } = existing
    ? await sb.from("ig_comment_moderation").update(base).eq("id", existing.id).select("id").single()
    : await sb.from("ig_comment_moderation").insert(base).select("id").single();
  if (error) return json({ error: error.message }, 500);

  const r = await fetch(`https://graph.instagram.com/v25.0/${commentId}?hide=true&access_token=${encodeURIComponent(acc.accessToken)}`, { method: "POST" });
  const b = await r.json().catch(() => ({}));
  const ok = r.ok && b?.success !== false;
  const patch: Record<string, unknown> = { hide_response: JSON.stringify(b).slice(0, 500) };
  if (ok) Object.assign(patch, { status: "hidden", hidden_at: now, review_verdict: "correct", reviewed_by: userId, reviewed_at: now, unhidden_at: null, unhidden_by: null });
  else Object.assign(patch, { status: "failed", reason: `${reason} | erro: ${String(b?.error?.message || r.status).slice(0, 180)}${isRateLimitError(b) ? " (limite)" : ""}` });
  await sb.from("ig_comment_moderation").update(patch).eq("id", saved.id);
  return json({ ok, status: patch.status, response: b }, ok ? 200 : 422);
}
