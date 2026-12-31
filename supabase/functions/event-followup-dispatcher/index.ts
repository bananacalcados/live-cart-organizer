import { withAccessLog } from "../_shared/withAccessLog.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { issueMagicLink } from "../_shared/member-magic-link.ts";
import { isAuthorizedCron } from '../_shared/cron-guard.ts';
import { replacesLegacyFollowups, processGlobalFollowups, processGlobalFollowupsV2 } from '../_shared/live-followup.ts';

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/**
 * Runs every minute. Picks pending event_followup_dispatches whose
 * scheduled_at has passed and either sends the WhatsApp template or the
 * Instagram DM. Skips (status=skipped) when order is paid, cancelled or
 * customer replied after config was created (stop_on_reply).
 */
Deno.serve(withAccessLog("event-followup-dispatcher", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (!(await isAuthorizedCron(req))) return json({error:'Unauthorized'},401);

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
  if (await replacesLegacyFollowups(supabase)) {
    const t0=Date.now();
    try {
      // Interruptor live_followup_settings.sender: 'v1' (lote antigo) | 'v2' (uma por instância). Voltar a 'v1' desfaz na hora.
      const {data:sw}=await supabase.from('live_followup_settings').select('sender').eq('id',true).maybeSingle();
      const v2=sw?.sender==='v2';
      const out=v2 ? await processGlobalFollowupsV2(supabase) : await processGlobalFollowups(supabase);
      await supabase.rpc('queue_heartbeat',{p_worker:'live_followup_sender',p_ok:true,p_error:null,p_ms:Date.now()-t0});
      return json({sender:v2?'v2':'v1',...out});
    }
    catch(e) {
      const msg=e instanceof Error?e.message:'internal';
      console.error('[global-followup]', msg);
      await supabase.rpc('queue_heartbeat',{p_worker:'live_followup_sender',p_ok:false,p_error:msg,p_ms:Date.now()-t0});
      return json({error:'Follow-up indisponível'},500);
    }
  }

  const nowIso = new Date().toISOString();

  // Recupera envios travados em "processing" (crash/timeout) há mais de 10min
  await supabase
    .from("event_followup_dispatches")
    .update({ status: "pending" })
    .eq("status", "processing")
    .lt("scheduled_at", new Date(Date.now() - 10 * 60000).toISOString());



  // Anti-zumbi: follow-ups agendados há mais de 6h não são mais relevantes.
  // Marca como pulados para nunca virarem disparo fantasma.
  const staleIso = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  await supabase
    .from("event_followup_dispatches")
    .update({ status: "skipped", skip_reason: "stale_schedule" })
    .eq("status", "pending")
    .lt("scheduled_at", staleIso);

  const { data: due, error } = await supabase
    .from("event_followup_dispatches")
    .select("*, config:event_followup_configs(*), order:orders(id,is_paid,stage,customer_id,customer_unified_id,event_id,last_customer_message_at,cart_link,checkout_token,products,discount_value,shipping_cost,event:events(whatsapp_number_id))")
    .eq("status", "pending")
    .lte("scheduled_at", nowIso)
    .gte("scheduled_at", staleIso)
    .order("scheduled_at", { ascending: true })
    .limit(50);

  if (error) {
    console.error("[dispatcher] fetch error:", error.message);
    return json({ ok: false, error: error.message }, 500);
  }
  if (!due?.length) return json({ ok: true, processed: 0 });

  let sent = 0, skipped = 0, failed = 0;

  for (const row of due) {
    if (await replacesLegacyFollowups(supabase)) { await markSkipped(supabase,row.id,'replaced_by_global');continue; }
    // Claim atômico: evita que duas execuções simultâneas do cron enviem o
    // mesmo follow-up mais de uma vez.
    const { data: claimed, error: claimErr } = await supabase
      .from("event_followup_dispatches")
      .update({ status: "processing", attempts: (row.attempts || 0) + 1 })
      .eq("id", row.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (claimErr) console.error("[dispatcher] claim error:", row.id, claimErr.message, claimErr.details, claimErr.code);
    if (!claimed) { console.warn("[dispatcher] claim empty:", row.id); skipped++; continue; }

    const cfg = row.config;
    const ord = row.order;
    if (!cfg || !ord) {
      await markSkipped(supabase, row.id, "config_or_order_missing");
      skipped++;
      continue;
    }

    // Configuração desativada (ex.: duplicada) → não envia.
    if (cfg.enabled === false) { await markSkipped(supabase, row.id, "config_disabled"); skipped++; continue; }

    // Stop conditions
    if (cfg.stop_on_paid && ord.is_paid) { await markSkipped(supabase, row.id, "order_paid"); skipped++; continue; }
    if (ord.stage === "cancelled") { await markSkipped(supabase, row.id, "order_cancelled"); skipped++; continue; }
    if (
      cfg.stop_on_reply && ord.last_customer_message_at &&
      new Date(ord.last_customer_message_at) > new Date(row.created_at)
    ) { await markSkipped(supabase, row.id, "customer_replied"); skipped++; continue; }


    // Enrich: customer + ig handle
    let customerName = "";
    let igHandle = "";
    let phone = "";
    if (ord.customer_id) {
      const { data: c } = await supabase.from("customers")
        .select("instagram_handle, whatsapp").eq("id", ord.customer_id).maybeSingle();
      igHandle = (c as any)?.instagram_handle || "";
      phone = (c as any)?.whatsapp || "";
    }
    if ((!phone || !igHandle) && ord.customer_unified_id) {
      const { data: cu } = await supabase.from("customers_unified")
        .select("name, instagram_handle, phone_e164").eq("id", ord.customer_unified_id).maybeSingle();
      customerName = customerName || (cu as any)?.name || "";
      igHandle = igHandle || (cu as any)?.instagram_handle || "";
      phone = phone || (cu as any)?.phone_e164 || "";
    }

    // Purchase ban: post-live charges never reach banned customers; unknown status fails closed.
    {
      const ban = await supabase.rpc("purchase_ban_blocked", { p_identity: { phone: phone || null, instagram: igHandle || null }, p_order_id: ord.id || null, p_sale_id: null });
      if (ban.error || ban.data !== false) { await markSkipped(supabase, row.id, ban.error ? "ban_check_unavailable" : "purchase_banned"); skipped++; continue; }
    }
    const ctx = buildTokenContext(ord, customerName, igHandle);

    // Link autenticado da Área de Membros só é gerado quando o template usa o token.
    const usesMemberLink = JSON.stringify(cfg.template_variables || {}).includes("{member_area_link}")
      || String(cfg.message_text || "").includes("{member_area_link}");
    ctx["{member_area_link}"] = usesMemberLink
      ? await issueMagicLink(supabase, phone)
      : "https://checkout.bananacalcados.com.br/minha-area";

    try {
      if (cfg.channel === "whatsapp") {
        if (!phone || !cfg.template_name) {
          await markSkipped(supabase, row.id, !phone ? "no_phone" : "no_template"); skipped++; continue;
        }
        const resp = await fetch(`${SUPABASE_URL}/functions/v1/meta-whatsapp-send-template`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            phone,
            templateName: cfg.template_name,
            language: cfg.template_language || "pt_BR",
            sendKind: "automacao",
            sendOrigin: { kind: "event_followup", id: cfg.id },
            whatsappNumberId: cfg.whatsapp_number_id || ord.event?.whatsapp_number_id || null,
            components: buildComponents(cfg.template_variables, ctx),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data?.error || `meta send failed (${resp.status})`);
        await supabase.from("event_followup_dispatches").update({
          status: "sent", sent_at: new Date().toISOString(),
          meta_message_id: data?.messageId || null,
        }).eq("id", row.id);
        sent++;
      } else if (cfg.channel === "instagram") {
        if (!igHandle) { await markSkipped(supabase, row.id, "no_ig_username"); skipped++; continue; }
        const igUsername = String(igHandle).replace(/^@/, "").trim();
        const messageText = resolveText(cfg.message_text || "", ctx);
        if (!messageText.trim()) { await markSkipped(supabase, row.id, "no_message_text"); skipped++; continue; }

        // Dedupe por destinatário: se esse mesmo follow-up (mesmo texto do
        // config) já foi enviado a este @ neste evento, não repete.
        if (await alreadySentToHandle(supabase, cfg, ord.event_id, igUsername, row.id)) {
          await markSkipped(supabase, row.id, "already_sent_to_recipient"); skipped++; continue;
        }



        // Reúne comment_ids recentes para private_reply (janela 24h pode estar fechada)
        const fallbackCommentIds: string[] = [];
        try {
          const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
          const { data: cmts } = await supabase
            .from("live_comments")
            .select("comment_id")
            .eq("event_id", ord.event_id)
            .ilike("username", igUsername)
            .gte("created_at", sevenDaysAgo)
            .order("created_at", { ascending: false })
            .limit(5);
          for (const c of (cmts || [])) if ((c as any)?.comment_id) fallbackCommentIds.push((c as any).comment_id);
        } catch (_) { /* ignore */ }

        const resp = await fetch(`${SUPABASE_URL}/functions/v1/instagram-dm-send`, {
          method: "POST",
          headers: { "Authorization": `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            username: igUsername,
            message: messageText,
            eventId: ord.event_id,
            fallbackCommentIds,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data?.error || `ig send failed (${resp.status})`);

        // Botões (opcional) — enviados numa segunda mensagem
        const btns = (cfg.buttons || [])
          .map((b: any) => ({
            type: "web_url" as const,
            title: resolveText(b.label || b.title || "", ctx).slice(0, 20),
            url: resolveText(b.url || "", ctx),
          }))
          .filter((b: any) => b.title && b.url);
        if (btns.length) {
          try {
            await fetch(`${SUPABASE_URL}/functions/v1/instagram-dm-send-buttons`, {
              method: "POST",
              headers: { "Authorization": `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
              body: JSON.stringify({
                username: igUsername,
                text: "👇 Toque em uma opção:",
                buttons: btns.slice(0, 3),
                eventId: ord.event_id,
              }),
            });
          } catch (e) { console.warn("[dispatcher] ig buttons failed:", e); }
        }

        await supabase.from("event_followup_dispatches").update({
          status: "sent", sent_at: new Date().toISOString(),
        }).eq("id", row.id);
        sent++;

      } else {
        await markSkipped(supabase, row.id, "unknown_channel"); skipped++;
      }
    } catch (err: any) {
      failed++;
      const attempts = (row.attempts || 0) + 1;
      await supabase.from("event_followup_dispatches").update({
        status: attempts >= 3 ? "failed" : "pending",
        error_message: String(err?.message || err).slice(0, 500),
      }).eq("id", row.id);
    }

  }

  return json({ ok: true, processed: due.length, sent, skipped, failed });
}));

type TokenContext = Record<string, string>;

function buildTokenContext(ord: any, customerName: string, igHandle: string): TokenContext {
  const products = Array.isArray(ord.products) ? ord.products : [];
  const subtotal = products.reduce((acc: number, p: any) => {
    const qty = Number(p.quantity ?? p.qty ?? 1) || 1;
    const price = Number(p.price ?? p.unit_price ?? 0) || 0;
    return acc + qty * price;
  }, 0);
  const discount = Number(ord.discount_value || 0);
  const shipping = Number(ord.shipping_cost || 0);
  const total = Math.max(0, subtotal - discount + shipping);
  const firstName = (customerName || "").trim().split(/\s+/)[0] || "";
  const checkoutLink = ord.cart_link
    || (ord.checkout_token
        ? `https://checkout.bananacalcados.com.br/checkout/${ord.checkout_token}`
        : `https://checkout.bananacalcados.com.br/checkout/order/${ord.id}`);
  return {
    "{customer_name}": customerName,
    "{customer_first_name}": firstName || customerName,
    "{instagram}": igHandle ? `@${igHandle.replace(/^@/, "")}` : "",
    "{products}": products.map((p: any) => `${p.quantity || 1}x ${p.title || p.name || ""}`).join("\n"),
    "{products_short}": products.map((p: any) => `${p.quantity || 1}x ${p.title || p.name || ""}`).join(", "),
    "{checkout_link}": checkoutLink,
    "{subtotal}": `R$${subtotal.toFixed(2)}`,
    "{discount}": `R$${discount.toFixed(2)}`,
    "{total}": `R$${total.toFixed(2)}`,
    "{order_id}": String(ord.id || "").slice(0, 8),
  };
}

function resolveText(input: string, ctx: TokenContext): string {
  if (!input) return "";
  return input.replace(/\{[a-z_]+\}/gi, (m) => (m in ctx ? ctx[m] : m));
}

function resolveValue(value: string, ctx: TokenContext): string {
  if (!value) return "";
  // Exact token replacement (e.g. "{customer_name}")
  if (/^\{[a-z_]+\}$/i.test(value) && value in ctx) return ctx[value];
  // Otherwise inline substitution
  return resolveText(value, ctx);
}

function buildComponents(vars: any, ctx: TokenContext): any[] {
  if (!vars || typeof vars !== "object") return [];
  const components: any[] = [];

  const header = typeof vars.__header === "string" ? vars.__header.trim() : "";
  if (header) {
    components.push({
      type: "header",
      parameters: [{ type: "text", text: resolveValue(header, ctx) }],
    });
  }

  const numeric = Object.entries(vars)
    .filter(([k, v]) => /^\d+$/.test(k) && typeof v === "string")
    .map(([k, v]) => [parseInt(k, 10), v as string] as [number, string])
    .sort((a, b) => a[0] - b[0]);

  if (numeric.length) {
    components.push({
      type: "body",
      parameters: numeric.map(([, text]) => ({ type: "text", text: resolveValue(text, ctx) })),
    });
  }

  return components;
}

/**
 * Verifica se este mesmo follow-up (mesma mensagem, mesmo evento) já foi
 * enviado para o @ do Instagram — mesmo que por outro pedido/config duplicada.
 */
async function alreadySentToHandle(
  supabase: any,
  cfg: any,
  eventId: string,
  igUsername: string,
  currentDispatchId: string,
): Promise<boolean> {
  try {
    const text = String(cfg.message_text || "").trim();
    if (!text) return false;

    // Configs equivalentes (mesmo evento + mesmo texto), incluindo duplicadas
    const { data: cfgs } = await supabase
      .from("event_followup_configs")
      .select("id, message_text")
      .eq("event_id", eventId)
      .eq("channel", "instagram");
    const cfgIds = (cfgs || [])
      .filter((c: any) => String(c.message_text || "").trim() === text)
      .map((c: any) => c.id);
    if (!cfgIds.length) return false;

    // Pedidos deste evento pertencentes ao mesmo @
    const handle = igUsername.replace(/^@/, "");
    const { data: custs } = await supabase
      .from("customers")
      .select("id")
      .or(`instagram_handle.ilike.${handle},instagram_handle.ilike.@${handle}`);
    const custIds = (custs || []).map((c: any) => c.id);
    if (!custIds.length) return false;

    const { data: ords } = await supabase
      .from("orders")
      .select("id")
      .eq("event_id", eventId)
      .in("customer_id", custIds);
    const orderIds = (ords || []).map((o: any) => o.id);
    if (!orderIds.length) return false;

    const { data: prev } = await supabase
      .from("event_followup_dispatches")
      .select("id")
      .in("config_id", cfgIds)
      .in("order_id", orderIds)
      .eq("status", "sent")
      .neq("id", currentDispatchId)
      .limit(1);
    return !!(prev && prev.length);
  } catch (e) {
    console.warn("[dispatcher] dedupe check failed:", e);
    return false;
  }
}

async function markSkipped(supabase: any, id: string, reason: string) {
  await supabase.from("event_followup_dispatches").update({
    status: "skipped", skip_reason: reason,
  }).eq("id", id);
}


function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
