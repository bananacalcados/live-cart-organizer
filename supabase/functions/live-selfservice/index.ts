import { withAccessLog } from "../_shared/withAccessLog.ts";
// Página pública de autoatendimento da live (modo "WhatsApp + Cadastro online").
// Rota /pedido/:slug. A cliente digita o WhatsApp, vê o pedido reservado,
// se cadastra e confirma no WhatsApp (#CODIGO); o link do carrinho chega pela resposta
// automática e o pagamento acontece na página do carrinho (/pedido/:slug/carrinho/:orderId). Quem não tem pedido vira lead do evento (source 'autoatendimento').
// Regras:
// - Nunca pré-preenche dados de cliente já conhecida sem o código do WhatsApp (código permanente).
// - registered_at do pedido só é gravado aqui (envio do cadastro); o prêmio
//   (eligible_for_prize) é decidido no banco pelo gatilho do pedido — nunca por esta página.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { sendAccessCode, verifyAccessCode, normalizeBrPhone } from "../_shared/access-code.ts";
import { isAuthorizedCron } from "../_shared/cron-guard.ts";
import { loadSelfserviceAdvertising, cleanSelfserviceSignals, resolveSelfserviceAdvertising, ordinaryAllowed } from "../_shared/selfservice-advertising.ts";
import { orderInstagram, selfservicePhoneKey } from "../_shared/selfservice-identity.ts";
import { resolveOrderChoice, choiceIdentity } from "../_shared/selfservice-order-choice.ts";
import { resolveEventNumber } from "../_shared/event-sender.ts";
import { registrationAddressFieldError } from "../_shared/registration-address.ts";
import { registrationCustomerIds } from "../_shared/registration-customer.ts";
import { activeOfferProductId, hasSizeOfferItem, offerPixTotals, type OfferPixRule } from "../_shared/size-offer-pix.ts";

const PUBLIC_BASE = "https://checkout.bananacalcados.com.br";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function genCode(): string { const b = new Uint8Array(5); crypto.getRandomValues(b); let o = ""; for (const x of b) o += ALPHABET[x % ALPHABET.length]; return o; }
const firstName = (n?: string | null) => { const f = String(n || "").trim().split(/\s+/)[0] || ""; return f ? f.charAt(0).toUpperCase() + f.slice(1).toLowerCase() : ""; };
const greetName = (ig?: string | null, name?: string | null) => { const h = String(ig || "").trim().replace(/^@/, ""); return h ? `@${h}` : (firstName(name) || "você"); };
const normOrderId = (v: unknown) => { const h = String(v || "").trim().toLowerCase().replace(/-/g, ""); return /^[0-9a-f]{32}$/.test(h) ? `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}` : ""; };
const cartUrl = (slug: string, orderId: string) => `${PUBLIC_BASE}/pedido/${slug}/carrinho/${orderId.replace(/-/g, "")}`;
const fmtBRL = (n: number) => `R$ ${n.toFixed(2).replace(".", ",")}`;
function extractMid(d: any): string | null { const c = d?.messageId ?? d?.data?.messageId ?? d?.data?.messageid ?? d?.data?.id ?? d?.data?.message?.messageid ?? d?.messages?.[0]?.id ?? d?.data?.messages?.[0]?.id ?? null; return c != null ? String(c) : null; }

const MODE = "whatsapp_autoatendimento";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const suffix8 = (p: string) => digits(p).slice(-8);
// DDD do telefone normalizado (55 + DDD + número): unificar exige DDD + número iguais.
const dddOf = (p: string) => digits(p).replace(/^55/, "").slice(0, 2);
// Número que calça: inteiro de 17 a 46 (faixa do estoque da loja); qualquer outra coisa é ignorada.
const parseShoeSize = (v: unknown) => { const s = String(v ?? "").trim(); if (!/^\d{2}$/.test(s)) return null; const n = Number(s); return n >= 17 && n <= 46 ? n : null; };
const samePhone = (a: string, b: string) => { const x = digits(a).replace(/^55/, ""), y = digits(b).replace(/^55/, ""); return x.length >= 10 && x.slice(0, 2) === y.slice(0, 2) && x.slice(-8) === y.slice(-8); };
const phoneKey = selfservicePhoneKey;

function isRealFullName(raw?: string | null) {
  const v = String(raw ?? "").trim();
  if (!v || v.includes("@") || /\d/.test(v) || /[._]/.test(v)) return false;
  const parts = v.split(/\s+/).filter(Boolean);
  if (!parts.every((p) => /^[a-zA-ZÀ-ÿ'’-]+$/.test(p))) return false;
  return parts.filter((p) => p.length >= 2).length >= 2;
}
const JUNK = new Set(["asd", "asdf", "teste", "test", "aaa", "abc", "123", "xxx", "nao", "email", "qwe", "qwerty", "sememail", "naotenho"]);
function isUsableEmail(raw?: string | null) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v)) return false;
  const local = v.split("@")[0];
  return !(local.length < 4 || JUNK.has(local) || /^(.)\1+$/.test(local));
}
function isValidCpf(value: string) {
  const c = digits(value);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const calc = (len: number) => { let s = 0; for (let i = 0; i < len; i++) s += Number(c[i]) * (len + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  return calc(9) === Number(c[9]) && calc(10) === Number(c[10]);
}

function orderTotal(o: any) {
  const items = Array.isArray(o.products) ? o.products : [];
  const sub = items.reduce((s: number, p: any) => s + Number(p.price || 0) * Number(p.quantity || 1), 0);
  const disc = o.discount_type && o.discount_value
    ? (o.discount_type === "percentage" ? sub * (Number(o.discount_value) / 100) : Number(o.discount_value)) : 0;
  const ship = o.free_shipping ? 0 : Number(o.shipping_cost || 0);
  return Math.round((Math.max(0, sub - disc) + ship) * 100) / 100;
}

Deno.serve(withAccessLog("live-selfservice", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";

  async function allow(key: string, limit: number, win: number) {
    const { data, error } = await sb.rpc("live_member_rate_limit", { _key: key, _limit: limit, _window_seconds: win });
    if (error) return true;
    return data !== false;
  }

  const SB_URL = Deno.env.get("SUPABASE_URL")!;
  const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  /** Envia pela instância indicada, ciente do provider, e grava no histórico do chat. */
  async function waSend(numberId: string, phone: string, text: string, copyCode?: string): Promise<string | null> {
    const { data: num } = await sb.from("whatsapp_numbers").select("id, provider, is_active").eq("id", numberId).maybeSingle();
    if (!num || !(num as any).is_active) throw new Error("Instância oficial inativa");
    const provider = String((num as any).provider || "");
    const to = digits(phone).startsWith("55") ? digits(phone) : "55" + digits(phone);
    const headers = { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", "x-force-instance": "true" };
    let fn: string; let payload: Record<string, unknown>; let stored = text;
    if (copyCode && provider === "uazapi") {
      fn = "uazapi-send-buttons";
      payload = { phone: to, message: text, buttons: [{ id: "copy_pix", title: "Copiar código PIX", copyCode }], whatsapp_number_id: numberId };
      stored = `${text}\n\n[Botão: Copiar código PIX]\n[PIX_CODE:${copyCode}]`;
    } else if (provider === "meta") {
      fn = "meta-whatsapp-send"; payload = { phone: to, message: text, type: "text", whatsapp_number_id: numberId };
    } else {
      fn = provider === "wasender" ? "wasender-send-message" : provider === "uazapi" ? "uazapi-send-message" : "zapi-send-message";
      payload = { phone: to, message: text, whatsapp_number_id: numberId, linkPreview: false };
    }
    const r = await fetch(`${SB_URL}/functions/v1/${fn}`, { method: "POST", headers, body: JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || (d as any)?.error || (d as any)?.success === false) throw new Error(`[${r.status}] ${JSON.stringify(d).slice(0, 300)}`);
    const mid = extractMid(d);
    await sb.from("whatsapp_messages").insert({ phone: to, message: stored.slice(0, 4000), direction: "outgoing", status: "sent", media_type: "text", whatsapp_number_id: numberId, message_id: mid });
    return mid;
  }

  /** Pix no WhatsApp: botão "Copiar código PIX" (uazapi) ou instrução + código sozinho. */
  async function waSendPix(numberId: string, phone: string, code: string, amount: number) {
    const valor = fmtBRL(amount);
    const { data: num } = await sb.from("whatsapp_numbers").select("provider").eq("id", numberId).maybeSingle();
    if ((num as any)?.provider === "uazapi") {
      try {
        await waSend(numberId, phone, `💰 *PIX de ${valor}*\n\nToque em *Copiar código PIX* aqui embaixo, abra o app do seu banco em *Pix → Pix Copia e Cola* e cole o código. 👇`, code);
        return;
      } catch (e) { console.warn("[live-selfservice] botão copiar falhou, caindo para texto", e); }
    }
    await waSend(numberId, phone, `💰 *PIX de ${valor}*\n\n👇 O código *copia e cola* vem na *próxima mensagem*. Toque e segure nela, escolha *Copiar* e cole no app do seu banco em *Pix → Pix Copia e Cola*.`);
    await waSend(numberId, phone, code);
  }

  async function regName(orderIds: string[], fallbackPhone: string) {
    if (orderIds.length) {
      const { data } = await sb.from("customer_registrations").select("full_name").in("order_id", orderIds).limit(1).maybeSingle();
      if ((data as any)?.full_name) return (data as any).full_name as string;
    }
    const { data: l } = await sb.from("event_leads").select("name").eq("phone_suffix", suffix8(fallbackPhone)).order("created_at", { ascending: false }).limit(1).maybeSingle();
    return ((l as any)?.name as string) || null;
  }

  async function openOrderRowsFor(eventId: string, ids: string[]) {
    if (!ids.length) return [] as any[];
    const { data } = await sb.from("orders").select("id, products, is_paid, paid_externally, merged_into_order_id, stage, registered_at, selfservice_cart_sent_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, customer:customers(instagram_handle)")
      .in("id", ids).eq("event_id", eventId).eq("is_paid", false).neq("stage", "cancelled");
    return ((data || []) as any[]).filter((o) => !o.paid_externally && !o.merged_into_order_id && Array.isArray(o.products) && o.products.length);
  }

  async function reuseRegistration(accessId: string, signals: Record<string, unknown> = {}) {
    const { data, error } = await sb.rpc("live_registration_reuse_apply", { p_access_id: accessId, p_signals: signals });
    if (error) throw error;
    return Array.isArray(data?.order_ids) ? data.order_ids as string[] : [];
  }

  async function pendingCartLinks(accessId: string, ids: string[]) {
    const { data, error } = await sb.rpc("live_registration_pending_links", { p_access_id: accessId, p_order_ids: ids });
    if (error) throw error;
    return Array.isArray(data) ? data as string[] : [];
  }

  // Atomic reservation covers all links; the existing enqueue and worker stay unchanged.
  async function queueRegistrationCart(accessId: string, key: string, ids: string[], numberId: string, text: string, lifetimeOrderId?: string) {
    const { data, error } = await sb.rpc(lifetimeOrderId ? "live_registration_lifetime_cart_enqueue" : "live_registration_cart_enqueue", lifetimeOrderId ? {
      p_order_id: lifetimeOrderId, p_access_id: accessId, p_number_id: numberId, p_payload: { text, order_ids: ids },
    } : {
      p_access_id: accessId, p_order_ids: ids, p_message_key: key, p_number_id: numberId,
      p_payload: { text, order_ids: ids },
    });
    if (error) throw error; // No direct fallback after an uncertain enqueue.
    if (lifetimeOrderId && data !== true) return false;
    fetch(`${SB_URL}/functions/v1/selfservice-message-worker`, {
      method: "POST", headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" }, body: "{}",
    }).catch(() => {});
    return true;
  }

  async function cashbackHint(total: number) {
    return Math.round(total * 10) / 100;
  }

  const LIVE_URL = "https://checkout.bananacalcados.com.br/ao-vivo/whats";
  /** Anti-golpe: número oficial da etapa de WhatsApp da live (nunca fixo). Falha = sem bloco. */
  async function officialFooter(eventId: string) {
    try {
      const { data } = await sb.rpc("get_event_official_whatsapp" as any, { p_event_id: eventId, p_slug: null });
      const display = String((data as any)?.display || "").trim();
      return display ? `\n\n⚠️ *ESTE É O ÚNICO WHATSAPP OFICIAL DA BANANA CALÇADOS: ${display}. NÃO REALIZE PAGAMENTO POR NENHUM OUTRO NÚMERO.*` : "";
    } catch { return ""; }
  }
  /** Confirmação de cadastro sem carrinho: sempre com o link para voltar à live. */
  function registerConfirmText(greet: string, footer = "") {
    const variants = [
      `Oii ${greet}, seu cadastro está confirmado! ✅\n\nQuando você pedir um produto na live, seu link já vai sair prontinho por aqui 😉\n\nPra voltar pra live é só tocar aqui:\n${LIVE_URL}`,
      `Oi ${greet}! Cadastro confirmado com sucesso 😁\n\nAgora é só pedir na live que o link chega aqui pra você.\n\nVolta pra live por aqui 👇\n${LIVE_URL}`,
      `Prontinho ${greet}, seu cadastro tá confirmado ✅\n\nPediu na live, o link do carrinho sai direto aqui no WhatsApp 😉\n\nNão perde nada, volta pra live:\n${LIVE_URL}`,
      `Oii ${greet}, deu tudo certo com seu cadastro! 🎉\n\nQualquer produto que você pedir na live, mando o link aqui.\n\nClica pra voltar pra live:\n${LIVE_URL}`,
    ];
    return variants[Math.floor(Math.random() * variants.length)] + footer;
  }

  /** Texto do link do carrinho (3 variações, quebras de linha reais). */
  function cartText(greet: string, slug: string, orderIds: string[], cashback: number | null, footer = "") {
    const links = orderIds.map((id) => cartUrl(slug, id)).join("\n");
    const cb = cashback ? `\n\n💰 *Pagando em até 20 minutos* do primeiro envio do carrinho você ganha *${fmtBRL(cashback)}* de cashback pra usar no próximo produto!` : "";
    const variants = [
      `Oii ${greet}, cadastro confirmado 😁\n\nSegue o link do seu carrinho:\n${links}${cb}\n\nDaqui a pouco volto pra ver se deu tudo certinho, tá bom? 😉`,
      `Oi ${greet}! Seu cadastro já está confirmado ✅\n\nAqui está o link do seu carrinho:\n${links}${cb}\n\nJá já passo aqui pra confirmar se você conseguiu, combinado?`,
      `Oii ${greet}, tudo certo com seu cadastro 😁\n\nLink do seu carrinho:\n${links}${cb}\n\nVou voltar daqui a pouquinho pra ver se deu certo, pode ser?`,
    ];
    return variants[Math.floor(Math.random() * variants.length)] + footer;
  }

  function automaticLifetimeCartText(greet: string, slug: string, orderIds: string[], cashback: number | null, address: string, footer = "") {
    return `${cartText(greet, slug, orderIds, cashback)}\n\nEntrega em: ${address}. Mudou de endereço? Me avisa aqui antes de pagar 😉${footer}`;
  }

  async function sendCartMessage(numberId: string, phone: string, greet: string, slug: string, orderIds: string[], cashback: number | null, footer = "") {
    const {data:leased,error:leaseError}=await sb.from('live_followup_cart_leases').select('order_id').in('order_id',orderIds).limit(10);
    if(leaseError)throw leaseError;
    if(leased?.length===orderIds.length)return;
    const mid = await waSend(numberId, phone, cartText(greet, slug, orderIds, cashback, footer));
    if (!mid) throw new Error("Provedor não confirmou o identificador do envio");
    const { error } = await sb.rpc("selfservice_mark_cart_sent", { p_order_ids: orderIds, p_message_id: mid });
    if (error) throw error;
  }

  /**
   * Fila anti-spam (Bloco 2): toda mensagem automática entra na fila persistida
   * e o worker envia com intervalo de 4 s por instância, retry e idempotência.
   * Se a fila falhar por qualquer motivo, o chamador cai no envio direto atual.
   */
  async function queueAuto(opts: { key: string; eventId: string | null; orderId: string | null; kind: string; phone: string; numberId: string | null; payload: Record<string, unknown> }): Promise<boolean> {
    try {
      const { error } = await sb.rpc("selfservice_queue_enqueue", {
        p_message_key: opts.key,
        p_event_id: opts.eventId,
        p_order_id: opts.orderId,
        p_kind: opts.kind,
        p_phone: opts.phone,
        p_whatsapp_number_id: opts.numberId,
        p_payload: opts.payload,
      });
      if (error) { console.error("[live-selfservice] enqueue falhou", error); return false; }
      // Acorda o worker (melhor esforço; ele também se auto-chama enquanto houver fila).
      fetch(`${SB_URL}/functions/v1/selfservice-message-worker`, {
        method: "POST",
        headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
        body: "{}",
      }).catch(() => {});
      return true;
    } catch (e) {
      console.error("[live-selfservice] enqueue erro", e);
      return false;
    }
  }

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    // Despertador público do worker (reenvio manual pela Central da Live).
    // Não expõe dado nenhum — só manda o worker verificar a fila.
    if (action === "kick") {
      fetch(`${SB_URL}/functions/v1/selfservice-message-worker`, {
        method: "POST",
        headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
        body: "{}",
      }).catch(() => {});
      return json({ ok: true });
    }

    // ───── Ações internas (gatilho do banco / livete-start-order) ─────
    if (action === "confirmed" || action === "send_cart" || action === "lifetime_auto_cart") {
      if (!(await isAuthorizedCron(req))) return json({ error: "Unauthorized" }, 401);
      if (action === "lifetime_auto_cart") {
        const accessId = String(body.access_id || "");
        const orderId = String(body.orderId || "");
        if (!/^[0-9a-f-]{36}$/i.test(accessId) || !/^[0-9a-f-]{36}$/i.test(orderId)) return json({ ok: false, error: "Agendamento inválido" }, 400);
        const { data: current } = await sb.from("live_selfservice_accesses").select("id, event_id, entered_phone, instagram").eq("id", accessId).maybeSingle();
        if (!current) return json({ ok: true, sent: false, reason: "not_found" });
        const { data: applied, error: applyError } = await sb.rpc("live_registration_lifetime_apply", {
          p_access_id: accessId, p_phone: (current as any).entered_phone, p_order_id: orderId,
          p_mode: "automático", p_alt_address: null, p_confirm_code: null,
        });
        if (applyError) throw applyError;
        if (!applied?.ok) return json({ ok: true, sent: false, reason: applied?.reason || "not_eligible" });
        const { data: order } = await sb.from("orders").select("id, event_id, products, discount_type, discount_value, free_shipping, shipping_cost").eq("id", orderId).eq("event_id", (current as any).event_id).maybeSingle();
        const { data: event } = await sb.from("events").select("self_service_slug, whatsapp_number_id").eq("id", (current as any).event_id).maybeSingle();
        if (!order || !event?.self_service_slug) return json({ ok: true, sent: false, reason: "order_closed" });
        const numberId = (await resolveEventNumber(sb, (current as any).event_id, (event as any).whatsapp_number_id)).id;
        if (!numberId) return json({ ok: false, error: "sem instância" }, 400);
        const greet = greetName((current as any).instagram, (applied as any).details?.full_name);
        const cb = await cashbackHint(orderTotal(order));
        const footer = await officialFooter((current as any).event_id);
        const text = automaticLifetimeCartText(greet, (event as any).self_service_slug, [orderId], cb, String((applied as any).delivery_address || ""), footer);
        const queued = await queueRegistrationCart(String((applied as any).source_access_id), `cart:${orderId}`, [orderId], numberId, text, orderId);
        return json({ ok: true, sent: queued });
      }
      if (action === "confirmed") {
        const { data: acc } = await sb.from("live_selfservice_accesses")
          .select("id, event_id, entered_phone, instagram, order_ids, confirmed_phone, confirmed_number_id, whatsapp_confirmed_at, metadata").eq("id", String(body.access_id || "")).maybeSingle();
        if (!acc) return json({ ok: false, error: "not_found" }, 404);
        const a = acc as any;
        if (!a.whatsapp_confirmed_at) return json({ ok: false, error: "not_confirmed" }, 409);
        if (a.metadata?.auto_reply_sent_at) return json({ ok: true, already: true });
        // Revalidate last-four candidates against the real WhatsApp sender even
        // when the order was assembled after the form had already been submitted.
        const { data: initialMatches } = await sb.rpc("selfservice_match_initial_order", { p_event_id: a.event_id, p_phone: a.confirmed_phone || a.entered_phone });
        if (initialMatches?.length === 1 && !(a.order_ids || []).includes(initialMatches[0])) {
          const { data: linked } = await sb.rpc("live_link_order_verified", { p_event_id: a.event_id, p_phone: a.confirmed_phone || a.entered_phone });
          if (linked?.ok && linked.order_id === initialMatches[0]) {
            a.order_ids = [...(a.order_ids || []), linked.order_id];
            await sb.from("live_selfservice_accesses").update({ order_ids: a.order_ids }).eq("id", a.id);
          }
        }
        const { data: e2 } = await sb.from("events").select("self_service_slug, whatsapp_number_id").eq("id", a.event_id).maybeSingle();
        const numberId = a.confirmed_number_id || (await resolveEventNumber(sb, a.event_id, (e2 as any)?.whatsapp_number_id)).id;
        const to = a.confirmed_phone || a.entered_phone;
        if (!numberId || !e2) return json({ ok: false, error: "sem instância" }, 400);
        const reusedIds = await reuseRegistration(a.id);
        a.order_ids = Array.from(new Set([...(a.order_ids || []), ...reusedIds]));
        if (!reusedIds.length && (a.order_ids || []).length) {
          const originalOpen = await openOrderRowsFor(a.event_id, a.order_ids);
          if (originalOpen.length) return json({ ok: true, sent: false, reason: "confira_com_a_cliente" });
        }
        const openRows = await openOrderRowsFor(a.event_id, reusedIds);
        const open = await pendingCartLinks(a.id, openRows.map((o) => o.id));
        if (!open.length && openRows.length) return json({ ok: true, already: true });
        const greet = greetName(orderInstagram(openRows, a.instagram), await regName(a.order_ids || [], a.entered_phone));
        const cb = open.length ? await cashbackHint(openRows.filter((o) => open.includes(o.id)).reduce((s, o) => s + orderTotal(o), 0)) : null;
        const footer = await officialFooter(a.event_id);
        const confirmText = registerConfirmText(greet, footer);
        if (open.length) {
          await queueRegistrationCart(a.id, `confirm:${a.id}`, open, numberId,
            cartText(greet, (e2 as any).self_service_slug, open, cb, footer));
          await sb.from("live_selfservice_accesses").update({ metadata: { ...(a.metadata || {}), auto_reply_sent_at: new Date().toISOString(), auto_reply_case: "A" } }).eq("id", a.id);
          return json({ ok: true, case: "A" });
        }
        const queued = await queueAuto({
          key: `confirm:${a.id}`,
          eventId: a.event_id,
          orderId: open[0] || null,
          kind: open.length ? "cart_link" : "register_confirm",
          phone: to,
          numberId,
          payload: open.length
            ? { text: cartText(greet, (e2 as any).self_service_slug, open, cb, footer), order_ids: open }
            : { text: confirmText },
        });
        if (!queued) {
          // Fallback: fila indisponível → envio direto atual (nunca "não enviar").
          try {
            if (open.length) await sendCartMessage(numberId, to, greet, (e2 as any).self_service_slug, open, cb, footer);
            else await waSend(numberId, to, confirmText);
          } catch (err) {
            console.error("[live-selfservice] resposta automática falhou", err);
            return json({ ok: false, error: String(err) }, 502);
          }
        }
        await sb.from("live_selfservice_accesses").update({ metadata: { ...(a.metadata || {}), auto_reply_sent_at: new Date().toISOString(), auto_reply_case: open.length ? "A" : "B" } }).eq("id", a.id);
        return json({ ok: true, case: open.length ? "A" : "B" });
      }
      // send_cart: pedido novo de cliente que já confirmou no WhatsApp (Caso B → link sai sozinho).
      const orderId = String(body.orderId || "");
      const { data: o } = await sb.from("orders").select("id, event_id, customer_id, products, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, registered_at, is_paid, paid_externally, stage, merged_into_order_id, selfservice_cart_sent_at").eq("id", orderId).maybeSingle();
      if (!o) return json({ ok: false, sent: false });
      if (o.is_paid || o.paid_externally || o.merged_into_order_id || o.stage === "cancelled" || !Array.isArray(o.products) || !o.products.length) return json({ ok: true, sent: false });
      const { data: e3 } = await sb.from("events").select("operation_mode, self_service_slug, whatsapp_number_id").eq("id", (o as any).event_id).maybeSingle();
      if ((e3 as any)?.operation_mode !== MODE || !(e3 as any)?.self_service_slug) return json({ ok: true, sent: false });
      const { data: c } = await sb.from("customers").select("whatsapp, instagram_handle").eq("id", (o as any).customer_id).maybeSingle();
      const sameEventSource = await sb.rpc("live_registration_reuse_source", { p_event_id: o.event_id, p_customer_id: o.customer_id });
      if (sameEventSource.error) return json({ ok: true, sent: false });
      // Historical access is allowed only after the staff's audited reuse; never from identify alone.
      const lifetimeSource = !sameEventSource.data?.available
        ? await sb.rpc("live_registration_lifetime_send_source", { p_order_id: orderId }) : null;
      const source = sameEventSource.data?.available ? sameEventSource.data : lifetimeSource?.data;
      const accessError = lifetimeSource?.error;
      const lifetimeReuse = !sameEventSource.data?.available && source?.available === true;
      const resolvedAccess = source?.available ? source.access_id : null;
      if (accessError || !resolvedAccess) return json({ ok: true, sent: false });
      const { data: acc } = await sb.from("live_selfservice_accesses").select("id, instagram, order_ids, entered_phone, confirmed_phone, confirmed_number_id, registered_at, metadata, advertising_consent_id, advertising_snapshot, advertising_signals")
        .eq("id", resolvedAccess).maybeSingle();
      if (!acc) return json({ ok: true, sent: false });
      const a = acc as any;
      const cp = normalizeBrPhone(a.confirmed_phone || "");
      if (!cp) return json({ ok: true, sent: false });
      const numberId = lifetimeReuse
        ? (await resolveEventNumber(sb, o.event_id, e3.whatsapp_number_id)).id
        : a.confirmed_number_id || (await resolveEventNumber(sb, (o as any).event_id, (e3 as any).whatsapp_number_id)).id;
      if (!numberId) return json({ ok: true, sent: false, reason: "live_without_number" });
      const greet = greetName((c as any)?.instagram_handle, await regName([orderId], a.entered_phone));
      const nextConsent = await loadSelfserviceAdvertising(sb, a.advertising_consent_id);
      const nextSignals = nextConsent && a.advertising_snapshot?.advertising ? { ...(a.advertising_signals || {}), selfservice_advertising_consent_id: nextConsent.id, selfservice_advertising_snapshot: a.advertising_snapshot }
        : ordinaryAllowed(a.advertising_snapshot) ? { ...(a.advertising_signals || {}), selfservice_advertising_consent_id: null, selfservice_advertising_snapshot: a.advertising_snapshot } : {};
      const reusedIds = lifetimeReuse ? [orderId] : await reuseRegistration(a.id, nextSignals);
      if (!reusedIds.includes(orderId)) return json({ ok: true, sent: false, reason: "confira_com_a_cliente" });
      const openRows = await openOrderRowsFor(o.event_id, reusedIds);
      const pending = lifetimeReuse
        ? openRows.filter((row) => !row.selfservice_cart_sent_at).map((row) => row.id)
        : await pendingCartLinks(a.id, openRows.map((row) => row.id));
      if (!pending.length) return json({ ok: true, sent: false, already: true });
      const cbOne = await cashbackHint(openRows.filter((row) => pending.includes(row.id)).reduce((sum, row) => sum + orderTotal(row), 0));
      const footerCart = await officialFooter(o.event_id);
      const queued = await queueRegistrationCart(a.id, `cart:${orderId}`, pending, numberId,
        cartText(greet, (e3 as any).self_service_slug, pending, cbOne, footerCart), lifetimeReuse ? orderId : undefined);
      return json({ ok: true, sent: queued });
    }
    const slug = String(body.slug || "").trim().toLowerCase().slice(0, 80);
    if (!slug) return json({ ok: false, error: "Link inválido" }, 400);

    const { data: ev } = await sb
      .from("events")
      .select("id, name, operation_mode, whatsapp_number_id, installment_max, installment_min_value, self_service_prize_name, self_service_prize_image_url, self_service_registration_minutes, self_service_product_notice, self_service_lifetime_registration_enabled, self_service_hide_order_on_registration, self_service_ask_shoe_size, capi_advanced_matching, google_rating_text, google_profile_url, size_offer_enabled, size_offer_pix_rule_enabled")
      .eq("self_service_slug", slug)
      .maybeSingle();
    if (!ev || ev.operation_mode !== MODE) return json({ ok: false, error: "not_found" }, 404);

    let officialPhone: string | null = null;
    const evNum = await resolveEventNumber(sb, ev.id, ev.whatsapp_number_id);
    (ev as any).whatsapp_number_id = evNum.id;
    if (evNum.id) {
      const { data: wn } = await sb.from("whatsapp_numbers").select("phone_display").eq("id", evNum.id).maybeSingle();
      const d = digits((wn as any)?.phone_display) || digits(evNum.targetPhone);
      officialPhone = d ? (d.startsWith("55") ? d : "55" + d) : null;
    } else if (evNum.targetPhone) {
      const d = digits(evNum.targetPhone);
      officialPhone = d ? (d.startsWith("55") ? d : "55" + d) : null;
    }
    const { data: pixRow } = await sb.from("app_settings").select("value").eq("key", "pix_discount_percent").maybeSingle();
    const pixPct = Number((pixRow as any)?.value?.percent ?? (pixRow as any)?.value ?? 0) || 0;

    const eventInfo = {
      id: ev.id,
      name: ev.name,
      prize_name: ev.self_service_prize_name,
      prize_image_url: ev.self_service_prize_image_url,
      registration_minutes: ev.self_service_registration_minutes ?? 5,
      product_notice: ev.self_service_product_notice,
      official_phone: officialPhone,
      official_last4: officialPhone ? officialPhone.slice(-4) : null,
      installment_max: ev.installment_max,
      installment_min_value: ev.installment_min_value,
      pix_discount_percent: pixPct,
      google_rating: ev.google_rating_text || null,
      google_url: ev.google_profile_url || null,
    };

    // Ofertas por tamanho (chave do evento): Pix por item, pela conta única de _shared/size-offer-pix.ts.
    // Sem a chave ou sem item de oferta, nada é consultado e a conta do Pix é a de sempre.
    const offerPixOn = (ev as any).size_offer_enabled === true && (ev as any).size_offer_pix_rule_enabled === true;
    let offerPixRule: OfferPixRule | null = null;
    const primeOfferPix = async (list: any[]) => {
      if (!offerPixOn) return;
      const ids = [...new Set((list || []).flatMap((x: any) => Array.isArray(x?.products) ? x.products.map(activeOfferProductId) : []).filter(Boolean))];
      if (!ids.length) return;
      const { data, error } = await sb.rpc("campanha_oferta_pix_contexto", { p_event_id: ev.id, p_product_ids: ids });
      if (error || (data as any)?.enabled !== true) { if (error) console.error("[live-selfservice] regra do Pix da oferta", error); return; }
      const costs: Record<string, number> = { ...(offerPixRule?.costs || {}) };
      for (const [k, v] of Object.entries(((data as any).costs || {}) as Record<string, unknown>)) costs[k.toLowerCase()] = Number(v) || 0;
      offerPixRule = { costs };
    };
    const mapOrder = (o: any) => {
      const tot = orderTotal(o);
      const noPix = !!o.cashback_id || Number(o.cashback_amount || 0) > 0 || !!o.voucher_id || Number(o.voucher_amount || 0) > 0;
      // Pedido com item de oferta e regra ligada: sem a regra carregada não promete desconto de Pix (a cobrança decide).
      const offerPixOrder = offerPixOn && hasSizeOfferItem(o.products);
      const offerPix = offerPixOrder && offerPixRule ? offerPixTotals({
        products: o.products, discountType: o.discount_type, discountValue: o.discount_value,
        shipping: o.free_shipping ? 0 : Number(o.shipping_cost || 0), pixPct, noPix, rule: offerPixRule,
      }) : null;
      return {
        id: o.id,
        products: (() => {
          // Preço de vitrine: cheio (basePrice) e o que a cliente paga de fato (promoção do item + desconto do pedido rateado).
          const items = Array.isArray(o.products) ? o.products : [];
          const sub = items.reduce((s: number, p: any) => s + Number(p.price || 0) * Number(p.quantity || 1), 0);
          const disc = o.discount_type && o.discount_value
            ? (o.discount_type === "percentage" ? sub * (Number(o.discount_value) / 100) : Number(o.discount_value)) : 0;
          const factor = sub > 0 ? Math.max(0, sub - disc) / sub : 1;
          return items.map((p: any) => {
            const price = Number(p.price || 0);
            const base = Number(p.basePrice || 0);
            return {
              title: p.title, variant: p.variant, price, quantity: Number(p.quantity || 1), image: p.image || null,
              full_price: base > price ? base : price,
              final_price: Math.round(price * factor * 100) / 100,
              ...(p.size_offer ? { offer: true } : {}),
            };
          });
        })(),
        total: tot,
        pix_total: offerPixOrder ? (offerPix ? offerPix.pixTotal : tot) : noPix || !pixPct ? tot : Math.round(tot * (1 - pixPct / 100) * 100) / 100,
        ...(offerPixOrder ? { pix_rule: true } : {}),
        created_at: o.created_at,
        payment_window_expires_at: o.payment_window_expires_at,
        registered_at: o.registered_at,
        cashback_deadline: ((ev as any).size_offer_enabled && Array.isArray(o.products) && o.products.length > 0 && o.products.every((p:any)=>p.size_offer)) ? null : o.selfservice_cart_sent_at ? new Date(Date.parse(o.selfservice_cart_sent_at) + 20 * 60 * 1000).toISOString() : null,
        voucher_id: o.voucher_id || null,
        voucher_amount: Number(o.voucher_amount || 0),
        free_shipping: !!o.free_shipping,
        shipping_cost: Number(o.shipping_cost || 0),
        registration_confirmed: o.registration_confirmed === true,
        discount_type: o.discount_type,
        discount_value: o.discount_value,
        checkout_installment_config: o.checkout_installment_config || null,
        ...((ev as any).size_offer_enabled && o.attribution?.size_offer_test ? {is_test:true}:{}),
      };
    };

    // Chave por evento "tela de cadastro sem produtos": a tela de cadastro não recebe item,
    // valor, frete, parcela nem prazo; o id do pedido só vai depois do cadastro confirmado
    // (botão de pagar). O vínculo pedido↔cadastro segue igual, resolvido aqui no servidor.
    const hideOrder = (ev as any).self_service_hide_order_on_registration === true;
    if (hideOrder) (eventInfo as any).hide_order_on_registration = true;
    const screenOrder = (o: any) => hideOrder
      ? { id: o.registration_confirmed === true ? o.id : null, created_at: o.created_at, registered_at: o.registered_at ?? null, registration_confirmed: o.registration_confirmed === true }
      : mapOrder(o);
    // Chave por evento "perguntar o número que calça": pergunta opcional no cadastro; nunca valida nem bloqueia.
    const askShoe = (ev as any).self_service_ask_shoe_size === true;
    if (askShoe) (eventInfo as any).ask_shoe_size = true;
    const cleanHandle = (v: unknown) => String(v || "").trim().replace(/^@/, "").toLowerCase().slice(0, 60);
    const candidateHandle = (o: any) => cleanHandle(orderInstagram([o]));
    const registrationAsk = "Pode confirmar meu cadastro para a live?";

    if (action === "event") return json({ ok: true, event: eventInfo });
    // Link único enviado no direct: só revela o @ do pedido (nenhum dado pessoal).
    if (action === "invite") {
      const t = String(body.invite || "");
      if (!/^[0-9a-f]{32}$/.test(t)) return json({ ok: false });
      const { data: n } = await sb.from("ig_live_cart_notifications").select("instagram_handle")
        .eq("link_token", t).eq("event_id", ev.id).maybeSingle();
      return json({ ok: !!n, instagram: n?.instagram_handle || null });
    }
    if (action === "advertising_choice") {
      if (typeof body.accepted !== "boolean") return json({ ok: false }, 400);
      const { data, error } = await sb.rpc("selfservice_save_advertising_choice", { p_id: /^[0-9a-f-]{36}$/i.test(String(body.consent_id || "")) ? body.consent_id : null, p_accept: body.accepted, p_region: /^[A-Z]{2}$/.test(String(body.region || "")) ? body.region : null });
      return error ? json({ ok: false }, 400) : json({ ok: true, consent_id: data });
    }
    if (action === "meta_signals") {
      const adv = await resolveSelfserviceAdvertising(sb, body.signals);
      const { data: order } = await sb.from("orders").select("id,is_paid").eq("id", normOrderId(body.order_id)).eq("event_id", ev.id).maybeSingle();
      if (!order) return json({ ok: true, blocked: true });
      // Recusa vale na hora, inclusive para pedido já pago (bloqueia envio pendente).
      if (adv?.mode === "refused") {
        await sb.from("customer_registrations").update({ selfservice_advertising_consent_id: adv.consentId, selfservice_advertising_snapshot: adv.snapshot }).eq("order_id", order.id);
        return json({ ok: true, blocked: true });
      }
      if (!adv || order.is_paid) return json({ ok: true, blocked: true });
      const signals = cleanSelfserviceSignals(body.signals, req);
      const { error } = await sb.from("customer_registrations").update({ ...signals, selfservice_advertising_consent_id: adv.consentId, selfservice_advertising_snapshot: adv.snapshot }).eq("order_id", order.id);
      return json({ ok: !error });
    }


    // ───── Página do link do carrinho (pedido deste modo) ─────
    const cartOrderColumns = "id, event_id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, voucher_id, voucher_amount, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, selfservice_cart_sent_at, selfservice_cashback_receipt, attribution";
    const loadVouchers = async (orderId: string) => {
      const { data, error } = await sb.rpc("available_vouchers_for_target", { p_order_id: orderId, p_limit: 20, p_offset: 0 });
      if (error) { console.error("[live-selfservice] vouchers", error); return []; }
      return ((data || []) as any[]).map((v) => ({ ...v, saldo: Number(v.saldo || 0), applied_amount: Number(v.applied_amount || 0), is_available: !!v.is_available }));
    };
    if (action === "cart" || action === "pix" || action === "status" || action === "apply_voucher" || action === "remove_voucher" || action === "voucher_pay") {
      const orderId = normOrderId(body.order_id);
      if (!orderId) return json({ ok: false, error: "not_found" }, 404);
      const { data: loadedOrder } = await sb.from("orders")
        .select(cartOrderColumns)
        .eq("id", orderId).eq("event_id", ev.id).maybeSingle();
      let o = loadedOrder;
      if (o) await primeOfferPix([o]);
      const sizeOfferOn = (ev as any).size_offer_enabled === true;
      const vitrinePath = `/pedido/${slug}/vitrine`;
      // Ofertas por tamanho: carrinho que perdeu todos os itens do lote mostra "a oferta acabou" em vez de link inválido.
      if (sizeOfferOn && o && (o as any).stage === "cancelled" && Array.isArray((o as any).products) && (o as any).products.length === 0) {
        return json({ ok: false, error: "offer_ended", offer_ended: true, vitrine_path: vitrinePath });
      }
      if (!o || (o as any).stage === "cancelled") return json({ ok: false, error: "not_found" }, 404);
      const paid = !!(o as any).is_paid || !!(o as any).paid_externally;
      // Ofertas por tamanho (chave do evento): confere o lote e o preço do dia antes de mostrar ou gerar pagamento.
      // Não toca em nenhuma função de pagamento; sem a chave ou sem item de oferta, nada muda.
      let offerSync: any = null;
      if (sizeOfferOn && !paid && (action === "cart" || action === "pix" || action === "status")
        && Array.isArray((o as any).products) && (o as any).products.some((p: any) => p?.size_offer)) {
        const { data: sync, error: syncError } = await sb.rpc("campanha_oferta_cart_sync", { p_order_id: orderId });
        if (syncError) { console.error("[live-selfservice] conferência da oferta", syncError); return json({ ok: false, error: "Não foi possível conferir a oferta. Tente de novo." }, 503); }
        else if ((sync as any)?.changed) {
          offerSync = sync;
          if ((sync as any).cancelled) return json({ ok: false, error: "offer_ended", offer_ended: true, offer: sync, vitrine_path: vitrinePath });
          const { data: fresh } = await sb.from("orders").select(cartOrderColumns).eq("id", orderId).eq("event_id", ev.id).maybeSingle();
          if (!fresh) return json({ ok: false, error: "not_found" }, 404);
          o = fresh;
          if (action === "pix") return json({ ok: false, offer_changed: true, error: "A oferta mudou. Confira seu carrinho antes de pagar.", offer: sync, order: mapOrder(fresh), vitrine_path: vitrinePath });
        }
      }
      if (paid) {
        await sb.from("live_selfservice_accesses").update({ paid_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("event_id", ev.id).contains("order_ids", [orderId]).is("paid_at", null);
      }
      if (action === "status") return json({ ok: true, paid, amount_paid: (o as any).selfservice_cashback_receipt?.amount_paid || null, ...(offerSync ? {offer:offerSync,order:mapOrder(o)}:{}) });
      if (action === "apply_voucher" || action === "remove_voucher") {
        if (paid) return json({ ok: false, error: "Este pedido já está pago." }, 409);
        if (!(await allow(`ss-voucher:${orderId}`, 12, 600))) return json({ ok: false, error: "Aguarde um pouco antes de alterar o voucher novamente." }, 429);
        const { error: voucherError } = await sb.rpc("set_target_voucher", {
          p_order_id: orderId,
          p_voucher_id: action === "apply_voucher" ? body.voucher_id : null,
        });
        if (voucherError) return json({ ok: false, error: voucherError.message || "Não foi possível alterar o voucher." }, 409);
        const { data: updated } = await sb.from("orders").select(cartOrderColumns).eq("id", orderId).eq("event_id", ev.id).maybeSingle();
        if (!updated) return json({ ok: false, error: "Pedido não encontrado." }, 404);
        return json({ ok: true, order: mapOrder(updated), vouchers: await loadVouchers(orderId) });
      }
      if (action === "voucher_pay") {
        if (paid) return json({ ok: true, paid: true });
        if (!(await allow(`ss-voucher-pay:${orderId}`, 4, 600))) return json({ ok: false, error: "Aguarde um pouco antes de tentar novamente." }, 429);
        const { error: payError } = await sb.rpc("pay_order_with_voucher", { p_order_id: orderId });
        if (payError) return json({ ok: false, error: payError.message || "Não foi possível concluir com o voucher." }, 409);
        return json({ ok: true, paid: true, amount_paid: 0 });
      }
      const { data: reg } = await sb.from("customer_registrations")
        .select("full_name, cpf, email, whatsapp, cep, address, address_number, complement, neighborhood, city, state").eq("order_id", orderId).maybeSingle();
      const r = reg as any;
      if (action === "cart") {
        const form = r ? { fullName: r.full_name, email: r.email, cpf: r.cpf, whatsapp: r.whatsapp, cep: r.cep, address: r.address, addressNumber: r.address_number, complement: r.complement || "", neighborhood: r.neighborhood || "", city: r.city, state: r.state } : null;
        return json({ ok: true, event: eventInfo, order: mapOrder(o), vouchers: await loadVouchers(orderId), paid, amount_paid: (o as any).selfservice_cashback_receipt?.amount_paid || null, form, ...(offerSync ? { offer: offerSync, vitrine_path: vitrinePath } : {}) });
      }
      // pix
      if (paid) return json({ ok: true, paid: true });
      if (!r) return json({ ok: false, error: "Cadastro não encontrado para este pedido." }, 400);
      // Pagamento dividido em aberto: nunca cobrar o total cheio no Pix avulso.
      const { data: splits, error: splitError } = await sb.from("payment_splits").select("id, status").eq("order_id", orderId);
      if (splitError) return json({ ok: false, error: "Não foi possível conferir os pagamentos deste pedido. Tente novamente." }, 503);
      if (((splits || []) as any[]).some((x) => !["refunded", "canceled", "cancelled"].includes(String(x.status)))) {
        return json({ ok: false, split: true, error: "Este pedido tem pagamento dividido — use a opção de pagamento abaixo." });
      }
      if (!(await allow(`ss-pix:${orderId}`, 4, 600))) return json({ ok: false, error: "Você já gerou o Pix várias vezes. Aguarde alguns minutos." }, 429);
      const nameParts = String(r.full_name || "").trim().split(/\s+/);
      const pr = await fetch(`${SB_URL}/functions/v1/mercadopago-create-pix`, {
        method: "POST", headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, payer: { firstName: nameParts[0], lastName: nameParts.slice(1).join(" "), email: r.email, cpf: r.cpf, phone: r.whatsapp } }),
      });
      const pd = await pr.json().catch(() => ({}));
      if (!pr.ok || !(pd as any)?.qrCode) {
        console.error("[live-selfservice] pix falhou", pr.status, pd);
        return json({ ok: false, error: (pd as any)?.error || "Não foi possível gerar o Pix agora." }, 502);
      }
      const amount = Number((pd as any).amount ?? mapOrder(o).pix_total);
      // Envia o mesmo Pix no WhatsApp da cliente (melhor esforço: a página já mostra o código).
      let sentWa = false;
      try {
        const { data: acc } = await sb.from("live_selfservice_accesses").select("confirmed_phone, confirmed_number_id")
          .eq("event_id", ev.id).contains("order_ids", [orderId]).not("whatsapp_confirmed_at", "is", null)
          .order("whatsapp_confirmed_at", { ascending: false }).limit(1).maybeSingle();
        const { data: c } = await sb.from("customers").select("whatsapp").eq("id", (o as any).customer_id).maybeSingle();
        const to = (acc as any)?.confirmed_phone || (c as any)?.whatsapp || r.whatsapp;
        const numberId = (acc as any)?.confirmed_number_id || ev.whatsapp_number_id;
        if (to && numberId) {
          const code = String((pd as any).qrCode).trim();
          const { data: numP } = await sb.from("whatsapp_numbers").select("provider").eq("id", numberId).maybeSingle();
          const isUaz = (numP as any)?.provider === "uazapi";
          let ok = false;
          if (isUaz) {
            ok = await queueAuto({
              key: `pix:${orderId}`, eventId: ev.id, orderId, kind: "pix_code", phone: to, numberId,
              payload: { text: `💰 *PIX de ${fmtBRL(amount)}*\n\nToque em *Copiar código PIX* aqui embaixo, abra o app do seu banco em *Pix → Pix Copia e Cola* e cole o código. 👇`, copy_code: code },
            });
          } else {
            const q1 = await queueAuto({
              key: `pix:${orderId}:1`, eventId: ev.id, orderId, kind: "pix_code", phone: to, numberId,
              payload: { text: `💰 *PIX de ${fmtBRL(amount)}*\n\n👇 O código *copia e cola* vem na *próxima mensagem*. Toque e segure nela, escolha *Copiar* e cole no app do seu banco em *Pix → Pix Copia e Cola*.` },
            });
            const q2 = await queueAuto({
              key: `pix:${orderId}:2`, eventId: ev.id, orderId, kind: "pix_code", phone: to, numberId,
              payload: { text: code },
            });
            ok = q1 && q2;
          }
          if (ok) sentWa = true;
          else { await waSendPix(numberId, to, code, amount); sentWa = true; } // fallback: envio direto
        }
      } catch (err) { console.error("[live-selfservice] pix no WhatsApp falhou", err); }
      return json({ ok: true, qr_code: (pd as any).qrCode, qr_base64: (pd as any).qrCodeBase64 || null, amount, sent_whatsapp: sentWa });
    }

    const phone = normalizeBrPhone(body.phone);
    if (!phone) return json({ ok: false, error: "Digite o WhatsApp completo com DDD." }, 400);

    // Com a chave ligada o navegador nunca recebe id de pedido: a escolha vem pelo @.
    let selectedOrderId = hideOrder ? null : String(body.selected_order_id || "") || null;

    // Disparo em massa (?d=): liga o acesso ao destinatário e carimba os pedidos. Best-effort.
    async function linkDispatch(accessId: string | null | undefined) {
      if (!accessId) return;
      const dc = String(body.dispatch_code || "").toLowerCase();
      try {
        await sb.rpc("dispatch_link_access", { p_access_id: accessId, p_code: /^[a-z0-9]{6,8}$/.test(dc) ? dc : null });
      } catch (e) { console.error("[dispatch link]", e); }
    }

    // One indexed event/suffix read plus one batched confirmed-claim read; cached per request.
    let suffixResolution: ReturnType<typeof resolveOrderChoice<any>> | null = null;
    async function resolveSuffixOrders() {
      if (suffixResolution) return suffixResolution;
      const { data, error } = await sb.from("orders")
        .select("id, customer_id, phone_last4, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, voucher_id, voucher_amount, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
        .eq("event_id", ev.id).eq("phone_last4", phone.slice(-4)).neq("stage", "cancelled")
        .eq("is_paid", false).is("merged_into_order_id", null).order("created_at").order("id").limit(101);
      if (error) throw new Error("Falha ao verificar os pedidos desta live.");
      if ((data || []).length > 100) throw new Error("Há muitos pedidos com esse final. Fale com a equipe para identificar o seu.");
      const rows = (data || []).filter((o: any) => !o.paid_externally && Array.isArray(o.products) && o.products.length);
      let claims: any[] = [];
      if (rows.length) {
        const result = await sb.from("live_selfservice_accesses").select("order_ids, confirmed_phone")
          .eq("event_id", ev.id).not("whatsapp_confirmed_at", "is", null).overlaps("order_ids", rows.map((o: any) => o.id)).limit(101);
        if (result.error || (result.data || []).length > 100) throw new Error("Não foi possível verificar a confirmação dos pedidos. Tente novamente.");
        claims = result.data || [];
      }
      suffixResolution = resolveOrderChoice(rows.map((o: any) => ({ ...o,
        claimedPhones: claims.filter((a) => (a.order_ids || []).includes(o.id)).map((a) => a.confirmed_phone).filter(Boolean),
      })), phone, selectedOrderId);
      return suffixResolution;
    }

    if (action === "capture") {
      if (!(await allow(`ss-id-ip:${ip}`, 40, 600))) return json({ ok: false, error: "Aguarde alguns minutos." }, 429);
      const resolved = await resolveSuffixOrders();
      const hint = resolved.ambiguous ? null : orderInstagram(resolved.orders, String(body.instagram || ""));
      const { data, error } = await sb.rpc("selfservice_capture_initial", {
        p_event_id: ev.id, p_phone: phone, p_instagram: hint,
        p_access_id: /^[0-9a-f-]{36}$/i.test(String(body.access_id || "")) ? body.access_id : null,
      });
      if (error) return json({ ok: false, error: "Não foi possível guardar o contato agora." }, 400);
      if (data?.access_id && (resolved.hasCandidates || resolved.ambiguous)) {
        await sb.from("live_selfservice_accesses").update({ order_ids: resolved.orders.map((o: any) => o.id), instagram: hint })
          .eq("id", data.access_id).eq("event_id", ev.id).is("whatsapp_confirmed_at", null).is("registered_at", null);
      }
      await linkDispatch((data as any)?.access_id);
      return json({ ok: true, ...data, order_ids: hideOrder ? undefined : resolved.hasCandidates || resolved.ambiguous ? resolved.orders.map((o: any) => o.id) : data?.order_ids });
    }

    // Pedidos do @ que recebeu o link único (mesmo sem os 4 últimos dígitos).
    async function inviteOrders(): Promise<any[]> {
      const t = String(body.invite || "");
      if (!/^[0-9a-f]{32}$/.test(t)) return [];
      const { data: n } = await sb.from("ig_live_cart_notifications").select("order_id")
        .eq("link_token", t).eq("event_id", ev.id).maybeSingle();
      if (!n?.order_id) return [];
      const { data: base } = await sb.from("orders").select("customer_id").eq("id", n.order_id).eq("event_id", ev.id).maybeSingle();
      if (!base?.customer_id) return [];
      const { data } = await sb.from("orders")
        .select("id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
        .eq("event_id", ev.id).eq("customer_id", base.customer_id).neq("stage", "cancelled").eq("is_paid", false)
        .order("created_at", { ascending: true }).limit(10);
      return (data || []).filter((o: any) => !o.paid_externally && !o.merged_into_order_id && Array.isArray(o.products) && o.products.length > 0);
    }

    async function openOrders() {
      const resolved = await resolveSuffixOrders();
      if (resolved.hasCandidates || resolved.ambiguous) return resolved.orders;
      // Preserve unique invite/Instagram fallback only when suffix matching found no eligible order.
      const byPhone = await openOrdersByPhone();
      const extra = await inviteOrders();
      const byIg = await openOrdersByInstagram();
      const rawFallback = extra.length ? extra : byIg.length ? byIg : byPhone;
      const fallback = rawFallback.filter((o: any) => {
        const registrations = Array.isArray(o.registration) ? o.registration : o.registration ? [o.registration] : [];
        const full = [o.customer?.whatsapp, ...registrations.map((r: any) => r.whatsapp)].filter((p) => digits(p).length >= 10);
        return full.every((p) => normalizeBrPhone(p) === phone);
      });
      const selectedId = selectedOrderId || "";
      const selected = selectedId ? fallback.find((o: any) => o.id === selectedId) : null;
      const identities = new Set(fallback.map(choiceIdentity));
      if (selectedId && !selected) return [];
      if (identities.size > 1 && !selected) {
        resolved.ambiguous = true;
        resolved.candidates = fallback;
        return [];
      }
      return selected ? fallback.filter((o: any) => choiceIdentity(o) === choiceIdentity(selected)) : fallback;
    }

    // Pedido criado por comentário "quero" ainda não tem WhatsApp no cliente:
    // casa pelo @ normalizado (só clientes sem WhatsApp ou com o mesmo número).
    async function openOrdersByInstagram(): Promise<any[]> {
      const ig = String(body.instagram || "").trim().slice(0, 60);
      if (!ig) return [];
      const { data: ids, error } = await sb.rpc("selfservice_orders_by_instagram", { p_event_id: ev.id, p_instagram: ig, p_phone: phone });
      if (error) { console.error("[live-selfservice] ig match", error.message); return []; }
      if (!Array.isArray(ids) || !ids.length) return [];
      const { data } = await sb.from("orders")
        .select("id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
        .eq("event_id", ev.id).in("id", ids.slice(0, 10));
      return (data || []).filter((o: any) => Array.isArray(o.products) && o.products.length > 0).map((o: any) => ({ ...o, _ig_customer_id: o.customer_id }));
    }

    async function openOrdersByPhone(): Promise<any[]> {
      const { data: custs } = await sb.from("customers").select("id, whatsapp").ilike("whatsapp", `%${suffix8(phone)}`).limit(100);
      const ids = (custs || []).filter((c: any) => normalizeBrPhone(c.whatsapp || "") === phone).map((c: any) => c.id);
      if (!ids.length) {
        const { data: matches } = await sb.rpc("selfservice_match_initial_order", { p_event_id: ev.id, p_phone: phone });
        if (!matches?.length) return [];
        const { data: matched } = await sb.from("orders")
          .select("id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
          .eq("event_id", ev.id).in("id", matches);
        return matched || [];
      }
      const { data } = await sb
        .from("orders")
        .select("id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
        .eq("event_id", ev.id)
        .in("customer_id", ids)
        .neq("stage", "cancelled")
        .eq("is_paid", false)
        .order("created_at", { ascending: true })
        .limit(10);
      const existingOrders = (data || []).filter((o: any) => !o.paid_externally && !o.merged_into_order_id && Array.isArray(o.products) && o.products.length > 0);
      if (existingOrders.length) return existingOrders;
      const { data: matches } = await sb.rpc("selfservice_match_initial_order", { p_event_id: ev.id, p_phone: phone });
      if (!matches?.length) return [];
      const { data: matched } = await sb.from("orders")
        .select("id, customer_id, products, stage, is_paid, paid_externally, created_at, payment_window_expires_at, registered_at, discount_type, discount_value, free_shipping, shipping_cost, checkout_installment_config, cashback_id, cashback_amount, merged_into_order_id, customer:customers(instagram_handle,whatsapp), registration:customer_registrations(whatsapp)")
        .eq("event_id", ev.id).in("id", matches);
      return matched || [];
    }

    async function knownCustomer(): Promise<boolean> {
      const { data: regs } = await sb.from("customer_registrations").select("whatsapp")
        .ilike("whatsapp", `%${suffix8(phone)}`).neq("cpf", "").limit(50);
      if ((regs || []).some((r: any) => samePhone(r.whatsapp || "", phone))) return true;
      const { count: c2 } = await sb.from("customers_unified").select("id", { count: "exact", head: true })
        .eq("phone_suffix8", suffix8(phone)).eq("ddd", dddOf(phone)).not("cpf", "is", null);
      return (c2 || 0) > 0;
    }

    async function savedDetails(): Promise<any> {
      const { data: regs } = await sb.from("customer_registrations")
        .select("whatsapp, full_name, cpf, email, cep, address, address_number, complement, neighborhood, city, state")
        .ilike("whatsapp", `%${suffix8(phone)}`).neq("cpf", "").order("created_at", { ascending: false }).limit(50);
      let d: any = (regs || []).find((r: any) => samePhone(r.whatsapp || "", phone)) || null;
      if (!d) {
        const { data: cu } = await sb.from("customers_unified")
          .select("name, cpf, email, cep, address, address_number, complement, neighborhood, city, state")
          .eq("phone_suffix8", suffix8(phone)).eq("ddd", dddOf(phone)).limit(2);
        if ((cu || []).length === 1) d = { ...cu[0], full_name: (cu[0] as any).name };
      }
      return d || null;
    }

    if (action === "identify") {
      if (!(await allow(`ss-id-ip:${ip}`, 40, 600))) return json({ ok: false, error: "Muitas tentativas. Aguarde alguns minutos." }, 429);
      let orders = await openOrders();
      let resolved = await resolveSuffixOrders();
      const pickedHandle = hideOrder ? cleanHandle(body.selected_instagram) : "";
      if (pickedHandle && resolved.ambiguous) {
        const hit = resolved.candidates.find((o: any) => candidateHandle(o) === pickedHandle);
        if (!hit) return json({ ok: false, error: "Esse cadastro mudou. Volte e escolha novamente." }, 409);
        selectedOrderId = hit.id; suffixResolution = null;
        orders = await openOrders();
        resolved = await resolveSuffixOrders();
      }
      if (((!hideOrder && String(body.selected_order_id || "")) || pickedHandle) && !orders.length) return json({ ok: false, error: hideOrder ? "Esse cadastro mudou. Volte e escolha novamente." : "Esse pedido mudou. Volte e escolha seu pedido novamente." }, 409);
      // Só @ resolve o empate com a chave ligada; faltando @ em algum, ninguém é escolhido
      // (segue como cadastro sem pedido e a equipe vincula à mão).
      const chooseByHandle = hideOrder && resolved.ambiguous && resolved.candidates.every((o: any) => candidateHandle(o));
      const igHint = resolved.ambiguous ? null : orderInstagram(orders, String(body.instagram || ""));
      const { data: capture, error: captureError } = await sb.rpc("selfservice_capture_initial", {
        p_event_id: ev.id, p_phone: phone, p_instagram: igHint,
        p_access_id: /^[0-9a-f-]{36}$/i.test(String(body.access_id || "")) ? body.access_id : null,
      });
      if (captureError || !capture?.access_id) return json({ ok: false, error: "Não foi possível identificar agora." }, 400);
      const acc = { id: capture.access_id };
      const { data: currentAccess } = await sb.from("live_selfservice_accesses").select("metadata, entered_phone")
        .eq("id", acc.id).eq("event_id", ev.id).maybeSingle();
      if (!currentAccess || normalizeBrPhone(currentAccess.entered_phone) !== phone) return json({ ok: false, error: "Identifique seu WhatsApp novamente." }, 409);
      await primeOfferPix(orders);
      const selectedId = orders[0]?.id || null;
      const { error: saveError } = await sb.from("live_selfservice_accesses").update({
        instagram: igHint, order_ids: orders.map((o: any) => o.id),
        metadata: { ...(currentAccess.metadata || {}), ...(hideOrder ? { hide_order_screen: true } : {}), order_choice: selectedId ? { order_id: selectedId, instagram: igHint, entered_instagram: String(body.instagram || "").slice(0, 60) } : null },
      }).eq("id", acc.id).eq("event_id", ev.id).is("whatsapp_confirmed_at", null);
      if (saveError) return json({ ok: false, error: "Não foi possível guardar sua escolha. Tente novamente." }, 503);
      await linkDispatch(acc.id);
      if (chooseByHandle) return json({ ok: true, event: eventInfo, access_id: acc.id, needs_order_choice: true,
        orders: [], candidates: [...new Set(resolved.candidates.map(candidateHandle))].map((instagram) => ({ instagram })) });
      if (resolved.ambiguous && !hideOrder) return json({ ok: true, event: eventInfo, access_id: acc.id, needs_order_choice: true,
        orders: [], candidates: resolved.candidates.map((o: any) => ({ id: o.id, instagram: orderInstagram([o]),
          products: mapOrder(o).products, total: mapOrder(o).total })) });
      if ((ev as any).self_service_lifetime_registration_enabled === true) {
        const { data: lifetime, error: lifetimeError } = await sb.rpc("live_registration_lifetime_identify", { p_access_id: acc.id, p_phone: phone });
        if (lifetimeError) throw lifetimeError;
        if (lifetime?.available === true) {
          const { data: confirmedAccess } = await sb.from("live_selfservice_accesses").select("order_ids")
            .eq("event_id", ev.id).eq("confirmed_phone_key", phoneKey(phone)).not("whatsapp_confirmed_at", "is", null).limit(100);
          const confirmedIds = new Set((confirmedAccess || []).flatMap((a: any) => a.order_ids || []));
          return json({ ok: true, event: eventInfo, access_id: acc.id, known: true, details: null, reusable_registration: false,
            lifetime_registration: true, first_name: lifetime.first_name, delivery_address: lifetime.delivery_address,
            auto_send_at: lifetime.auto_send_at || null, auto_seconds: lifetime.auto_seconds || 60,
            instagram_hint: igHint, selected_order_id: hideOrder ? null : selectedId, draft: null,
            orders: orders.map((o: any) => screenOrder({ ...o, registration_confirmed: confirmedIds.has(o.id) })) });
        }
      }
      const { data: reusable } = await sb.rpc("live_registration_reuse_source", { p_event_id: ev.id, p_phone: phone });
      const reuseAvailable = reusable?.available === true;
      const known = reuseAvailable || await knownCustomer();
      const details = reuseAvailable ? null : known ? await savedDetails() : null;
      // Rascunho deixado numa visita anterior (mesmo WhatsApp neste evento):
      // a cliente continua o cadastro de onde parou.
      let draftQuery = sb.from("live_selfservice_accesses").select("form_draft")
        .eq("event_id", ev.id).eq("phone_key", phoneKey(phone)).not("form_draft", "is", null);
      if (orders.length && igHint) draftQuery = draftQuery.eq("instagram", igHint);
      const { data: prevDraft } = await draftQuery.order("updated_at", { ascending: false }).limit(1).maybeSingle();
      const { data: confirmedAccess } = await sb.from("live_selfservice_accesses").select("order_ids")
        .eq("event_id", ev.id).eq("confirmed_phone_key", phoneKey(phone)).not("whatsapp_confirmed_at", "is", null).limit(100);
      const confirmedIds = new Set((confirmedAccess || []).flatMap((a: any) => a.order_ids || []));
      return json({ ok: true, event: eventInfo, access_id: acc?.id || null, known, details, reusable_registration: reuseAvailable, instagram_hint: igHint, selected_order_id: hideOrder ? null : selectedId, draft: (prevDraft as any)?.form_draft || null, orders: orders.map((o: any) => screenOrder({ ...o, registration_confirmed: confirmedIds.has(o.id) })) });
    }

    // Rascunho do formulário: salvo enquanto a cliente digita (espelhado na ficha do chat).
    const DRAFT_FIELDS = ["full_name", "cep", "address", "address_number", "complement", "neighborhood", "city", "state", "cpf", "email", "use_alt", "alt_cep", "alt_address", "alt_address_number", "alt_complement", "alt_neighborhood", "alt_city", "alt_state"] as const;
    if (action === "draft") {
      if (!(await allow(`ss-draft:${phone}`, 120, 600))) return json({ ok: true }); // silencioso: rascunho é best-effort
      const accessId = String(body.access_id || "");
      if (!accessId) return json({ ok: false, error: "Sessão inválida." }, 400);
      const src = (body.details || {}) as Record<string, unknown>;
      const draft: Record<string, string> = {};
      for (const k of DRAFT_FIELDS) draft[k] = String(src[k] ?? "").slice(0, 200);
      await sb.from("live_selfservice_accesses")
        .update({ form_draft: draft, updated_at: new Date().toISOString() })
        .eq("id", accessId).eq("event_id", ev.id).is("whatsapp_confirmed_at", null);
      return json({ ok: true });
    }

    if (action === "viewed") {
      if (body.access_id) {
        await sb.from("live_selfservice_accesses").update({ viewed_product_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("id", body.access_id).eq("event_id", ev.id).is("viewed_product_at", null);
      }
      return json({ ok: true });
    }

    if (action === "send_code") {
      if (!(await allow(`otp:${phone}`, 3, 600))) return json({ ok: false, error: "Você já pediu vários códigos. Aguarde alguns minutos." }, 429);
      if (!(await allow(`otp-ip:${ip}`, 10, 3600))) return json({ ok: false, error: "Muitas solicitações de código. Tente mais tarde." }, 429);
      const r = await sendAccessCode(sb, phone);
      if (!r.ok) return json({ ok: false, error: r.error || "Falha ao enviar o código" }, 500);
      return json({ ok: true });
    }

    async function checkCode(): Promise<boolean> {
      if (!(await allow(`otpv:${phone}`, 8, 600))) return false;
      return verifyAccessCode(sb, phone, String(body.code || ""));
    }

    if (action === "verify_code") {
      const ok = await checkCode();
      if (!ok) return json({ ok: false, error: "Código incorreto." });
      const d = await savedDetails();
      return json({ ok: true, details: d || null });
    }

    if (action === "reuse_registration") {
      if (!(await checkCode())) return json({ ok: false, error: "Código incorreto." }, 403);
      const { data: source, error } = await sb.rpc("live_registration_reuse_source", { p_event_id: ev.id, p_phone: phone });
      if (error || !source?.available) return json({ ok: false, error: "Confira com a cliente: cadastro indisponível ou conflitante." }, 409);
      const { data: access } = await sb.from("live_selfservice_accesses").select("id, entered_phone, metadata, whatsapp_confirmed_at")
        .eq("id", String(body.access_id || "")).eq("event_id", ev.id).maybeSingle();
      if (!access || access.whatsapp_confirmed_at || normalizeBrPhone(access.entered_phone) !== phone) return json({ ok: false, error: "Identifique seu WhatsApp novamente." }, 409);
      const code = genCode();
      const metadata = { ...(access.metadata || {}), registration_details: source.details, registration_reuse_origin: source.access_id };
      delete metadata.auto_reply_sent_at; delete metadata.auto_reply_case;
      const { error: saveError } = await sb.from("live_selfservice_accesses").update({ registered_at: source.registered_at,
        metadata, confirm_code: code, form_draft: null, updated_at: new Date().toISOString() })
        .eq("id", access.id).eq("event_id", ev.id).is("whatsapp_confirmed_at", null);
      if (saveError) throw saveError;
      const text = `Oii, já fiz meu cadastro nesta live #${code}. ${hideOrder ? registrationAsk : "Pode confirmar e enviar os links dos meus carrinhos?"}`;
      return json({ ok: true, wa_url: officialPhone ? `https://wa.me/${officialPhone}?text=${encodeURIComponent(text)}` : null });
    }

    if (action === "lifetime_cancel") {
      const { data, error } = await sb.rpc("live_registration_lifetime_cancel", { p_access_id: String(body.access_id || ""), p_phone: phone });
      if (error) throw error;
      return data === true ? json({ ok: true }) : json({ ok: false, error: "Identifique seu WhatsApp novamente." }, 409);
    }

    if (action === "lifetime_confirm") {
      const altSrc = (body.alt_address || null) as Record<string, unknown> | null;
      const altAddr = altSrc ? {
        cep: digits(altSrc.cep).slice(0, 8), address: String(altSrc.address || "").trim().slice(0, 160),
        address_number: String(altSrc.address_number || "").trim().slice(0, 20), complement: String(altSrc.complement || "").trim().slice(0, 120),
        neighborhood: String(altSrc.neighborhood || "").trim().slice(0, 120), city: String(altSrc.city || "").trim().slice(0, 120),
        state: String(altSrc.state || "").trim().slice(0, 2).toUpperCase(),
      } : null;
      if (altAddr) {
        if (altAddr.cep.length !== 8 || !altAddr.address || !altAddr.address_number || !altAddr.neighborhood || !altAddr.city || !altAddr.state) return json({ ok: false, error: "Preencha o endereço alternativo completo." }, 400);
        for (const [field, value] of [["address", altAddr.address], ["address_number", altAddr.address_number], ["neighborhood", altAddr.neighborhood]] as const) {
          const error = registrationAddressFieldError(field, value);
          if (error) return json({ ok: false, error }, 400);
        }
      }
      let applied: any = null;
      for (let i = 0; i < 6 && !applied; i++) {
        const candidate = genCode();
        const { data, error } = await sb.rpc("live_registration_lifetime_apply", {
          p_access_id: String(body.access_id || ""), p_phone: phone, p_order_id: null,
          p_mode: "confirmação_1_toque", p_alt_address: altAddr, p_confirm_code: candidate,
        });
        if (error) {
          if ((error as any).code === "23505" || /duplicate|unique/i.test((error as any).message || "")) continue;
          throw error;
        }
        if (!data?.ok) return json({ ok: false, error: "Confira com a equipe: cadastro ou pedido não elegível." }, 409);
        applied = { ...data, confirm_code: candidate };
      }
      if (!applied) return json({ ok: false, error: "Não foi possível gerar a confirmação. Tente novamente." }, 503);
      const text = `Oii, já fiz meu cadastro nesta live #${applied.confirm_code}. ${hideOrder ? registrationAsk : "Pode confirmar e enviar os links dos meus carrinhos?"}`;
      return json({ ok: true, wa_url: officialPhone ? `https://wa.me/${officialPhone}?text=${encodeURIComponent(text)}` : null, has_order: (applied.order_ids || []).length > 0 });
    }

    if (action === "register") {

      const d = body.details || {};
      const fullName = String(d.full_name || "").trim().slice(0, 120);
      if (!isRealFullName(fullName)) return json({ ok: false, error: "Informe seu nome completo (nome e sobrenome)." }, 400);
      const cpf = digits(d.cpf).slice(0, 11);
      if (!isValidCpf(cpf)) return json({ ok: false, error: "CPF inválido." }, 400);
      const email = String(d.email || "").trim().toLowerCase().slice(0, 160);
      if (!isUsableEmail(email)) return json({ ok: false, error: "E-mail inválido. Use um e-mail real." }, 400);
      const cep = digits(d.cep).slice(0, 8);
      if (cep.length !== 8) return json({ ok: false, error: "CEP inválido." }, 400);
      const addr = {
        cep,
        address: String(d.address || "").trim().slice(0, 200),
        address_number: String(d.address_number || "").trim().slice(0, 20),
        complement: String(d.complement || "").trim().slice(0, 120),
        neighborhood: String(d.neighborhood || "").trim().slice(0, 120),
        city: String(d.city || "").trim().slice(0, 120),
        state: String(d.state || "").trim().slice(0, 2).toUpperCase(),
      };
      if (!addr.address || !addr.address_number || !addr.city || !addr.state) {
        return json({ ok: false, error: "Preencha o endereço completo (rua, número, cidade)." }, 400);
      }
      for (const [field, value] of [["address", addr.address], ["address_number", addr.address_number], ["neighborhood", addr.neighborhood]] as const) {
        const error = registrationAddressFieldError(field, value);
        if (error) return json({ ok: false, error }, 400);
      }
      const { data: access } = await sb.from("live_selfservice_accesses").select("id, metadata, entered_phone")
        .eq("id", String(body.access_id || "")).eq("event_id", ev.id).maybeSingle();
      if (!access || normalizeBrPhone(access.entered_phone) !== phone) return json({ ok: false, error: "Identifique seu WhatsApp novamente." }, 400);
      const savedChoice = access.metadata?.order_choice;
      if (selectedOrderId && (savedChoice?.order_id || null) !== selectedOrderId) {
        return json({ ok: false, error: "Volte e escolha seu pedido novamente." }, 409);
      }
      selectedOrderId = savedChoice?.order_id || null;
      const orders = await openOrders();
      const resolved = await resolveSuffixOrders();
      // Chave ligada e empate sem @ para escolher: cadastra sem pedido; a equipe vincula à mão.
      const manualLink = hideOrder && resolved.ambiguous && !savedChoice?.order_id && resolved.candidates.some((o: any) => !candidateHandle(o));
      if ((resolved.ambiguous && !manualLink) || (savedChoice?.order_id && !orders.some((o: any) => o.id === savedChoice.order_id))) {
        return json({ ok: false, error: "Os pedidos mudaram. Volte e escolha qual é o seu.", needs_order_choice: true }, 409);
      }
      // Chave ligada: a tela não tem os ids; vale o conjunto que o servidor resolve agora (mesmas regras do identify).
      const reqIds: string[] = hideOrder ? orders.map((o: any) => o.id) : Array.isArray(body.order_ids) ? body.order_ids.map(String) : [];
      const target = orders.filter((o: any) => reqIds.includes(o.id) || (!reqIds.length && o._ig_customer_id));
      if (reqIds.length && (new Set(reqIds).size !== reqIds.length || target.length !== reqIds.length)) return json({ ok: false, error: "Seu pedido mudou. Volte e identifique novamente." }, 409);
      if (orders.length && !target.length) return json({ ok: false, error: "Escolha seu pedido antes de confirmar." }, 409);
      const igReg = orderInstagram(target, String(body.instagram || ""));
      if (savedChoice?.instagram && savedChoice.instagram !== igReg) return json({ ok: false, error: "O perfil do pedido mudou. Identifique novamente." }, 409);
      const adv = await resolveSelfserviceAdvertising(sb, body.signals);
      const allowed = adv && adv.mode !== "refused";
      const signals = allowed ? cleanSelfserviceSignals(body.signals, req) : {};
      const now = new Date().toISOString();

      // CRM unificado
      const { error: uErr } = await sb.rpc("find_or_create_unified_customer", {
        p_phone: phone, p_name: fullName, p_instagram: null, p_cpf: cpf, p_email: email, p_source: "member_area",
      });
      if (uErr) console.error("[live-selfservice] unified", uErr.message);
      await sb.from("customers_unified").update(addr).eq("phone_suffix8", suffix8(phone)).eq("ddd", dddOf(phone));
      // Número que calça (opcional, só com a chave do evento): valor inválido ou falha ao gravar nunca impede o cadastro.
      const shoe = askShoe ? parseShoeSize(body.shoe_size) : null;
      if (shoe) {
        try {
          const { error: shoeErr } = await sb.rpc("selfservice_save_shoe_size", { p_phone_suffix8: suffix8(phone), p_ddd: dddOf(phone), p_size: shoe });
          if (shoeErr) console.error("[live-selfservice] shoe_size", shoeErr.message);
        } catch (e) { console.error("[live-selfservice] shoe_size", (e as Error)?.message); }
      }

      // Endereço alternativo de entrega: vale só para o pedido; o endereço
      // principal da ficha (customers_unified) continua intacto.
      const altSrc = (body.alt_address || null) as Record<string, unknown> | null;
      const altAddr = altSrc ? {
        cep: String(altSrc.cep || "").replace(/\D/g, "").slice(0, 8),
        address: String(altSrc.address || "").trim().slice(0, 160),
        address_number: String(altSrc.address_number || "").trim().slice(0, 20),
        complement: String(altSrc.complement || "").trim().slice(0, 120),
        neighborhood: String(altSrc.neighborhood || "").trim().slice(0, 120),
        city: String(altSrc.city || "").trim().slice(0, 120),
        state: String(altSrc.state || "").trim().slice(0, 2).toUpperCase(),
      } : null;
      if (altAddr) {
        for (const [field, value] of [["address", altAddr.address], ["address_number", altAddr.address_number], ["neighborhood", altAddr.neighborhood]] as const) {
          const error = registrationAddressFieldError(field, value);
          if (error) return json({ ok: false, error }, 400);
        }
      }
      const orderAddr = altAddr && altAddr.cep.length === 8 && altAddr.address && altAddr.address_number && altAddr.city && altAddr.state ? altAddr : addr;

      if (target.length) {
        // Qualquer pedido identificado recebe o telefone validado, sem sobrescrever a ficha.
        for (const cid of registrationCustomerIds(target)) {
          const previousPhone = target.find((o: any) => o.customer_id === cid)?.customer?.whatsapp;
          const partial = digits(previousPhone);
          if (partial.length === 4 && partial === phone.slice(-4)) {
            await sb.from("customers").update({ whatsapp: phone }).eq("id", cid).eq("whatsapp", previousPhone);
          } else {
            await sb.from("customers").update({ whatsapp: phone }).eq("id", cid).or("whatsapp.is.null,whatsapp.eq.");
          }
        }
        for (const o of target) {
          const payload = { order_id: o.id, whatsapp: phone, full_name: fullName, cpf, email, ...orderAddr, ...signals, selfservice_advertising_consent_id: adv?.consentId || null, selfservice_advertising_snapshot: adv?.snapshot || null };
          const { data: reg } = await sb.from("customer_registrations").select("id").eq("order_id", o.id).maybeSingle();
          if (reg?.id) await sb.from("customer_registrations").update(payload).eq("id", reg.id);
          else await sb.from("customer_registrations").insert(payload);
          if (!o.registered_at) await sb.from("orders").update({ registered_at: now }).eq("id", o.id).is("registered_at", null);
        }
      } else {
        // Caso B: lead do evento
        const { data: leadRows } = await sb.from("event_leads").select("id, source, metadata, phone")
          .eq("event_id", ev.id).eq("phone_suffix", suffix8(phone)).order("created_at").limit(20);
        const lead = (leadRows || []).find((l: any) => samePhone(l.phone || "", phone)) || null;
        const metaBase = (lead?.metadata as any) || {};
        const metadata = {
          ...metaBase,
          self_service_registered_at: metaBase.self_service_registered_at || now,
          ...(lead && lead.source !== "autoatendimento" && !metaBase.original_source ? { original_source: lead.source } : {}),
        };
        if (lead?.id) {
          await sb.from("event_leads").update({ name: fullName, metadata, instagram: igReg || undefined }).eq("id", lead.id);
        } else {
          const { data: buyers } = await sb.from("customers_unified").select("id")
            .eq("phone_suffix8", suffix8(phone)).eq("ddd", dddOf(phone)).gt("total_orders", 0).limit(1);
          if (!buyers?.length) await sb.from("event_leads").insert({ event_id: ev.id, name: fullName, phone, source: "autoatendimento", metadata, instagram: igReg || null });
        }
      }

      if (body.access_id) {
        await sb.from("live_selfservice_accesses").update({ registered_at: now, form_draft: null, updated_at: now, advertising_consent_id: adv?.consentId || null, advertising_snapshot: adv?.snapshot || null, advertising_signals: allowed ? signals : null })
          .eq("id", body.access_id).eq("event_id", ev.id);
      }

      // Código único de confirmação (mesmo formato do /zap), gravado no acesso.
      let accessId: string | null = body.access_id ? String(body.access_id) : null;
      if (!accessId) {
        const { data: na } = await sb.from("live_selfservice_accesses").insert({
          event_id: ev.id, entered_phone: phone, phone_key: phoneKey(phone), instagram: igReg || null,
          order_ids: target.map((o: any) => o.id), registered_at: now,
        }).select("id").single();
        accessId = na?.id || null;
      }
      let code: string | null = null;
      const nextMetadata = { ...((access.metadata as Record<string, unknown>) || {}) };
      nextMetadata.registration_details = { full_name: fullName, cpf, email, ...orderAddr };
      delete nextMetadata.auto_reply_sent_at;
      delete nextMetadata.auto_reply_case;
      for (let i = 0; i < 6 && accessId && !code; i++) {
        const cand = genCode();
        const { count } = await sb.from("live_whatsapp_clicks").select("id", { count: "exact", head: true }).eq("code", cand);
        if ((count || 0) > 0) continue;
        const { error } = await sb.from("live_selfservice_accesses")
          .update({ confirm_code: cand, whatsapp_confirmed_at: null, confirmed_phone: null, confirmed_phone_key: null, confirmed_number_id: null, confirm_message_id: null, instagram: igReg, metadata: nextMetadata, form_draft: null, updated_at: now, order_ids: target.map((o: any) => o.id) })
          .eq("id", accessId).eq("event_id", ev.id);
        if (!error) code = cand;
      }
      if (!code) return json({ ok: false, error: "Não foi possível gerar a confirmação. Tente novamente." }, 503);
      await linkDispatch(accessId);
      // Lead na Meta via CAPI (servidor; os dados são hasheados na função de eventos).
      // Base legal validada pelo controlador; respeita o flag do evento e a recusa da cliente.
      try {
        if (adv?.mode !== "refused" && accessId) {
          const advFlag = (ev as any).capi_advanced_matching !== false;
          const leadBody: Record<string, unknown> = {
            event_name: "Lead",
            event_id: `lead_ss_${accessId}`,
            from_server: true,
            action_source: "website",
          };
          if (target.length) {
            // Com pedido: a função de eventos puxa o cadastro do próprio pedido e aplica o flag.
            leadBody.order_id = target[0].id;
          } else {
            if (advFlag) Object.assign(leadBody, { phone, email, full_name: fullName, city: addr.city, state: addr.state, zip: addr.cep });
            if (allowed) Object.assign(leadBody, {
              fbc: (signals as any).fbc || undefined,
              fbp: (signals as any).fbp || undefined,
              client_ip_address: (signals as any).client_ip || undefined,
              client_user_agent: (signals as any).client_user_agent || undefined,
            });
          }
          const leadReq = fetch(`${SB_URL}/functions/v1/meta-capi-event`, {
            method: "POST",
            headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify(leadBody),
          }).then((r) => r.json().catch(() => ({}))).then((d) => { if (!(d as any)?.ok) console.warn("[live-selfservice] lead capi recusado", JSON.stringify(d).slice(0, 300)); })
            .catch((e) => console.warn("[live-selfservice] lead capi falhou", e));
          const rt = (globalThis as any).EdgeRuntime;
          if (rt?.waitUntil) rt.waitUntil(leadReq); else await leadReq;
        }
      } catch (e) { console.warn("[live-selfservice] lead capi", e); }

      const greet = greetName(igReg, fullName);
      const text = `Oii, aqui é a ${greet}, já preenchi meu cadastro #${code || ""}. ${target.length && !hideOrder ? "Pode enviar o link do meu carrinho?" : registrationAsk}`;
      const waUrl = officialPhone ? `https://wa.me/${officialPhone}?text=${encodeURIComponent(text)}` : null;
      return json({ ok: true, code, text, wa_url: waUrl, has_order: target.length > 0 });
    }

    if (action === "paid") {
      // Só marca o funil se o pedido estiver pago de verdade no banco.
      if (body.access_id) {
        const { data: acc } = await sb.from("live_selfservice_accesses").select("order_ids").eq("id", body.access_id).eq("event_id", ev.id).maybeSingle();
        const ids = (acc as any)?.order_ids || [];
        if (ids.length) {
          const { count } = await sb.from("orders").select("id", { count: "exact", head: true }).in("id", ids).eq("is_paid", true);
          if ((count || 0) > 0) {
            await sb.from("live_selfservice_accesses").update({ paid_at: new Date().toISOString(), updated_at: new Date().toISOString() })
              .eq("id", body.access_id).is("paid_at", null);
          }
        }
      }
      return json({ ok: true });
    }

    return json({ ok: false, error: "Ação inválida" }, 400);
  } catch (e) {
    console.error("[live-selfservice]", e);
    return json({ ok: false, error: "Erro inesperado. Tente de novo." }, 500);
  }
}));
