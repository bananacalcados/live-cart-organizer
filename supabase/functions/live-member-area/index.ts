import { withAccessLog } from "../_shared/withAccessLog.ts";
// Área de Clientes pública da Live (link único fixado no Instagram).
// Identidade = telefone digitado (sem OTP na entrada, para captar leads).
// OTP funciona como "cofre": só libera leitura/edição dos dados pessoais.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { sendAccessCode, verifyAccessCode } from "../_shared/access-code.ts";
import { logCheckoutFailure } from "../_shared/checkout-failure-log.ts";
import { redeemMagicLink } from "../_shared/member-magic-link.ts";
import { saveMetaAttribution, buildFbc } from "../_shared/meta-attribution-memory.ts";
import { hasSizeOfferItem, loadOfferPixRule, offerPixTotals, type OfferPixResult } from "../_shared/size-offer-pix.ts";


const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PAYMENT_WINDOW_MIN = 20;
const OTP_SESSION_MIN = 30;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Normaliza para E.164 BR, injetando o 9º dígito quando necessário. */
function normalizePhone(input: string): string | null {
  let d = String(input || "").replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("55")) d = d.slice(2);
  if (d.length === 10) d = d.slice(0, 2) + "9" + d.slice(2);
  if (d.length !== 11) return null;
  return "55" + d;
}

const suffix8 = (p: string) => p.replace(/\D/g, "").slice(-8);

/**
 * ⚠️ Antifraude dos gateways: o `payer` precisa ser a pessoa real.
 * O @ do Instagram (ex.: "@amalia_ferraz10") NUNCA pode virar nome do cliente,
 * e e-mails de teste ("asd@gmail.com") derrubam a aprovação do cartão.
 */
function isRealFullName(raw?: string | null): boolean {
  const v = String(raw ?? "").trim();
  if (!v || v.includes("@") || /\d/.test(v) || /[._]/.test(v)) return false;
  const parts = v.split(/\s+/).filter(Boolean);
  // Conectores de 1 letra ("Romilda Cardoso E Onofre") são aceitos.
  if (!parts.every((p) => /^[a-zA-ZÀ-ÿ'’-]+$/.test(p))) return false;
  return parts.filter((p) => p.length >= 2).length >= 2;
}

const JUNK_EMAIL_LOCALS = new Set([
  "asd", "asdf", "teste", "test", "aaa", "abc", "123", "xxx", "nao", "email",
  "qwe", "qwerty", "sememail", "naotenho",
]);

function isUsableEmail(raw?: string | null): boolean {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v)) return false;
  const local = v.split("@")[0];
  if (local.length < 4 || JUNK_EMAIL_LOCALS.has(local) || /^(.)\1+$/.test(local)) return false;
  return true;
}

function maskCpf(v?: string | null) {
  const d = String(v || "").replace(/\D/g, "");
  if (d.length !== 11) return null;
  return `***.***.${d.slice(6, 9)}-**`;
}
function maskEmail(v?: string | null) {
  if (!v || !v.includes("@")) return null;
  const [u, dom] = v.split("@");
  return `${u.slice(0, 2)}${"*".repeat(Math.max(2, u.length - 2))}@${dom}`;
}
function maskText(v?: string | null) {
  if (!v) return null;
  const s = String(v);
  return s.length <= 4 ? "****" : `${s.slice(0, 3)}${"*".repeat(Math.min(10, s.length - 3))}`;
}

function newToken() {
  return crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}

/** IP do requisitante (proxy-aware), usado como chave de rate limit. */
function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  return (fwd.split(",")[0] || req.headers.get("cf-connecting-ip") || "unknown").trim();
}

/**
 * ⚡ Cache de instância (vive entre requisições da mesma edge function).
 * A live corrente e o desconto PIX são IGUAIS para todas as clientes; consultá-los
 * a cada requisição custava 3 idas ao banco por cliente a cada polling.
 */
type Cached<T> = { at: number; value: T };
let EVENT_CACHE: Cached<any> | null = null;
let PIX_CACHE: Cached<number> | null = null;
const EVENT_TTL_MS = 15_000;
const PIX_TTL_MS = 300_000;




Deno.serve(withAccessLog("live-member-area", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Contexto fora do try: qualquer atrito da Área de Membros (cliente sem
  // pedido localizado, bloqueio por cota, erro inesperado) precisa deixar
  // rastro no Monitor de Checkout — antes esses casos sumiam sem registro.
  const flow: { action: string; phone: string | null; name: string | null; orderId: string | null } = {
    action: "",
    phone: null,
    name: null,
    orderId: null,
  };

  /** Registra atrito da área de membros. Best-effort, nunca lança. */
  async function logFriction(kind: string, message: string, extra?: Record<string, unknown>) {
    await logCheckoutFailure(supabase, {
      sale_id: flow.orderId || `member-area:${flow.phone || "anon"}`,
      payment_method: "member_area",
      gateway: "member_area",
      status: "error",
      error_message: `[${kind}] ${message}`,
      customer_name: flow.name,
      customer_phone: flow.phone,
      metadata: { source: "live-member-area", action: flow.action, kind, ...(extra || {}) },
    });
  }

  try {
    const body = await req.json();
    let action = String(body?.action || "");
    const ip = clientIp(req);

    // Link mágico: ?ml=TOKEN na Área de Membros entra direto, sem telefone/OTP.
    if (action === "magic_enter") {
      const magicLink = await redeemMagicLink(supabase, body?.ml || body?.magic);
      // 200 de propósito: link expirado/inválido não pode derrubar a página,
      // a cliente cai no fluxo normal de telefone.
      if (!magicLink) return json({ ok: false, error: "magic_invalid" }, 200);
      body.phone = magicLink.phone;
      body.magicOrderId = magicLink.orderId;
      body.magicVerified = true;
      action = "enter";
    }

    flow.action = action;
    flow.phone = normalizePhone(body?.phone || "") || null;
    flow.name = String(body?.name || "").trim() || null;

    /**
     * Ponto 7 — anti-abuso. Retorna true quando ainda está dentro da cota.
     * Falha "aberta" (permite) se o banco não responder, para não travar clientes reais.
     */
    async function allow(key: string, limit: number, windowSeconds: number) {
      const { data, error } = await supabase.rpc("live_member_rate_limit", {
        _key: key,
        _limit: limit,
        _window_seconds: windowSeconds,
      });
      if (error) {
        console.error("[rate-limit]", key, error.message);
        return true;
      }
      return data !== false;
    }

    /** Bloqueio por cota: responde 429 e deixa rastro do motivo. */
    async function blocked(kind: string, message: string) {
      await logFriction(kind, message, { ip_hash: suffix8(ip) });
      return json({ ok: false, error: message }, 429);
    }

    // Cota global por IP para qualquer ação (protege o endpoint público inteiro)
    if (!(await allow(`ip:${ip}`, 120, 60))) {
      return await blocked("rate_limit_ip", "Muitas requisições. Tente novamente em instantes.");
    }




    // ---------- helpers ----------
    /**
     * Link ÚNICO e global (bio do Instagram): não existe slug por live.
     * Vale para QUALQUER evento (manual ou área de clientes).
     * Prioriza a live no ar; senão, o evento ativo mais recente.
     */
    async function resolveCurrentEvent() {
      if (EVENT_CACHE && Date.now() - EVENT_CACHE.at < EVENT_TTL_MS) return EVENT_CACHE.value;

      const base = () =>
        supabase
          .from("events")
          .select(
            "id, name, operation_mode, is_active, is_live_broadcasting, instagram_live_url, whatsapp_number_id, wa_initial_enabled, wa_initial_number_id, created_at",
          )
          .neq("is_active", false);

      const [liveRes, latestRes] = await Promise.all([
        base().eq("is_live_broadcasting", true).order("created_at", { ascending: false }).limit(1),
        base().order("created_at", { ascending: false }).limit(1),
      ]);
      const live = liveRes.data?.[0] || null;
      const latest = latestRes.data?.[0] || null;
      // Live "no ar" esquecida (ligada dias atrás) não pode sequestrar o evento
      // corrente: se existe evento ativo mais novo, ele vence.
      const newer =
        live && latest && live.id !== latest.id &&
        new Date(latest.created_at || 0) > new Date(live.created_at || 0);
      const value = newer ? latest : (live || latest || null);
      EVENT_CACHE = { at: Date.now(), value };
      return value;
    }



    /**
     * O desbloqueio pelo código do WhatsApp vale para o TELEFONE, não só para a
     * aba aberta. Cada clique no link da Área de Membros cria uma sessão nova —
     * sem isso a cliente era obrigada a pedir um código novo a cada clique.
     */
    async function inheritUnlock(session: any) {
      if (!session) return session;
      const current = session.otp_verified_until ? new Date(session.otp_verified_until) : null;
      if (current && current > new Date()) return session;
      const { data: unlocked } = await supabase
        .from("live_member_sessions")
        .select("otp_verified_until")
        .eq("phone", session.phone)
        .gt("otp_verified_until", new Date().toISOString())
        .order("otp_verified_until", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!unlocked?.otp_verified_until) return session;
      await supabase
        .from("live_member_sessions")
        .update({ otp_verified_until: unlocked.otp_verified_until })
        .eq("id", session.id);
      return { ...session, otp_verified_until: unlocked.otp_verified_until };
    }

    async function loadSession(token: string) {
      if (!token) return null;
      const { data } = await supabase
        .from("live_member_sessions")
        .select("*")
        .eq("token", token)
        .maybeSingle();
      if (!data) return null;
      if (new Date(data.expires_at) < new Date()) return null;
      return await inheritUnlock(data);
    }


    /**
     * Ponto 5 — Lead → CRM: garante o contato em customers_unified (telefone E.164,
     * dedupe por CPF/telefone/e-mail/IG). Nunca quebra o fluxo em caso de erro.
     */
    async function upsertUnified(args: {
      phone: string;
      name?: string | null;
      cpf?: string | null;
      email?: string | null;
    }) {
      try {
        const rawName = String(args.name || "").trim();
        const isHandle = rawName.startsWith("@");
        const { error } = await supabase.rpc("find_or_create_unified_customer", {
          p_phone: args.phone,
          p_name: rawName ? rawName.replace(/^@/, "") : null,
          p_instagram: isHandle ? rawName.replace(/^@/, "") : null,
          p_cpf: args.cpf ? String(args.cpf).replace(/\D/g, "").slice(0, 11) || null : null,
          p_email: args.email ? String(args.email).trim().toLowerCase() : null,
          p_source: "member_area",
        });
        if (error) console.error("[live-member-area] unified upsert", error.message);
      } catch (e) {
        console.error("[live-member-area] unified upsert", e);
      }
    }

    /** Memo por requisição: `loadCustomers` era chamado 3x por request com o mesmo telefone. */
    const customersMemo = new Map<string, Promise<any[]>>();
    function loadCustomers(phone: string): Promise<any[]> {
      const suf = suffix8(phone);
      const hit = customersMemo.get(suf);
      if (hit) return hit;
      const p = supabase
        .from("customers")
        .select("id, instagram_handle, whatsapp")
        .not("whatsapp", "is", null)
        .ilike("whatsapp", `%${suf}`)
        .then((r: any) => {
          const candidates = r.data || [];
          const normalized = normalizePhone(phone);
          const exact = candidates.filter((c: any) => normalizePhone(c.whatsapp || "") === normalized);
          // Nunca misturar DDDs diferentes. Cadastros antigos com ou sem DDI
          // continuam casando porque ambos os lados são normalizados acima.
          return exact;
        });
      customersMemo.set(suf, p);
      return p;
    }



    /**
     * Pedido da live de HOJE localizado pelos 4 últimos dígitos anotados no pedido,
     * quando o cadastro da cliente ainda não tem o WhatsApp gravado (pedido montado
     * só com o @ do Instagram). Só vale quando há exatamente UM pedido com aquele
     * final na live — empate continua exigindo vinculação manual.
     */
    async function loadOrderByLast4(eventId: string | null, phone: string) {
      const digits = String(phone || "").replace(/\D/g, "");
      const last4 = digits.slice(-4);
      if (!eventId || last4.length !== 4) return { order: null, customer: null };
      const { data } = await supabase
        .from("orders")
        .select("*, customer:customers(id, instagram_handle, whatsapp)")
        .eq("event_id", eventId)
        .eq("phone_last4", last4)
        .neq("stage", "cancelled");
      const normalized = normalizePhone(phone);
      const rows = (data || []).filter((o: any) => {
        const w = o.customer?.whatsapp;
        return !w || normalizePhone(String(w)) === normalized;
      });
      if (rows.length !== 1) return { order: null, customer: null };
      return { order: rows[0], customer: rows[0].customer || null };
    }

    /** Pedido fixado no link ou, para acessos genéricos antigos, o aberto mais recente. */
    async function loadOrder(eventId: string | null, phone: string, pinnedOrderId?: string | null) {
      const customers = await loadCustomers(phone);
      const ids = customers.map((c: any) => c.id);
      if (!ids.length) return pinnedOrderId ? { order: null, customer: null } : await loadOrderByLast4(eventId, phone);


      // Links novos ficam presos ao pedido que os originou. Além do ID, valida-se
      // que o pedido pertence a um cadastro com o MESMO telefone completo.
      if (pinnedOrderId) {
        const normalized = normalizePhone(phone);
        const exactCustomers = customers.filter((c: any) => normalizePhone(c.whatsapp || "") === normalized);
        const exactIds = exactCustomers.map((c: any) => c.id);
        if (!exactIds.length) return { order: null, customer: null };
        const { data: pinned } = await supabase
          .from("orders")
          .select("*")
          .eq("id", pinnedOrderId)
          .in("customer_id", exactIds)
          .maybeSingle();
        if (!pinned) return { order: null, customer: null };
        return {
          order: pinned,
          customer: exactCustomers.find((c: any) => c.id === pinned.customer_id) || null,
        };
      }

      let order: any = null;

      // Pedido em aberto MAIS RECENTE em qualquer evento. O carrinho novo da live
      // de hoje sempre vence um pedido antigo, mesmo que o evento "corrente"
      // resolvido esteja desatualizado (ex.: live anterior ainda marcada no ar).
      const { data: any_orders } = await supabase
        .from("orders")
        .select("*")
        .in("customer_id", ids)
        .not("stage", "in", "(cancelled,delivered)")
        .order("created_at", { ascending: false })
        .limit(1);
      order = any_orders?.[0] || null;

      if (!order && eventId) {
        const { data: orders } = await supabase
          .from("orders")
          .select("*")
          .eq("event_id", eventId)
          .in("customer_id", ids)
          .not("stage", "in", "(cancelled)")
          .order("created_at", { ascending: false })
          .limit(1);
        order = orders?.[0] || null;
      }

      // Cadastro duplicado: o pedido de hoje pode estar num cadastro só com o @
      // (sem WhatsApp). Se houver um único pedido desta live com o mesmo final
      // de 4 dígitos, ele vence o pedido antigo achado pelo telefone.
      if (eventId && (!order || order.event_id !== eventId)) {
        const alt = await loadOrderByLast4(eventId, phone);
        if (alt.order) return { order: alt.order, customer: alt.customer || customers[0] };
      }


      const customer = order
        ? customers.find((c: any) => c.id === order.customer_id) || customers[0]
        : customers[0];
      return { order, customer };
    }


    /** Histórico: pedidos da cliente em TODAS as lives (exceto o pedido atual). */
    async function loadHistory(phone: string, currentOrderId: string | null) {
      const customers = await loadCustomers(phone);
      const ids = customers.map((c: any) => c.id);
      if (!ids.length) return [];

      const { data: orders } = await supabase
        .from("orders")
        .select(
          "id, event_id, products, shipping_cost, free_shipping, discount_type, discount_value, voucher_id, voucher_amount, cashback_id, cashback_amount, is_paid, paid_at, stage, created_at",
        )

        .in("customer_id", ids)
        .neq("stage", "cancelled")
        .order("created_at", { ascending: false })
        .limit(30);
      const list = (orders || []).filter((o: any) => o.id !== currentOrderId);
      if (!list.length) return [];

      const eventIds = [...new Set(list.map((o: any) => o.event_id).filter(Boolean))];
      const { data: evs } = await supabase.from("events").select("id, name").in("id", eventIds);
      const nameById = new Map((evs || []).map((e: any) => [e.id, e.name]));

      return list.map((o: any) => ({
        id: o.id,
        event_name: nameById.get(o.event_id) || null,
        created_at: o.created_at,
        is_paid: !!o.is_paid,
        paid_at: o.paid_at,
        stage: o.stage,
        items: (Array.isArray(o.products) ? o.products : []).map((p: any) => ({
          title: p.title,
          variant: p.variant,
          quantity: Number(p.quantity || 1),
          price: Number(p.price || 0),
          image: p.image || null,
        })),
        total:
          Math.round(
            (Math.max(0, orderSubtotal(o) - orderDiscount(o)) +
              (o.free_shipping ? 0 : Number(o.shipping_cost || 0))) * 100,
          ) / 100,

      }));
    }


    /** Assinatura dos itens do pedido — muda quando produtos/quantidades mudam. */
    function itemsSignature(order: any) {
      const items = Array.isArray(order?.products) ? order.products : [];
      return `${order?.id}:${items
        .map((p: any) => `${p.id ?? p.shopifyId ?? p.title}x${p.quantity ?? 1}`)
        .join("|")}`;
    }


    function orderSubtotal(order: any) {
      const items = Array.isArray(order?.products) ? order.products : [];
      return items.reduce(
        (s: number, p: any) => s + Number(p.price || 0) * Number(p.quantity || 1),
        0,
      );
    }

    /** Desconto do pedido (fixo ou percentual) aplicado sobre os produtos. */
    function orderDiscount(order: any) {
      const st = orderSubtotal(order);
      if (!order?.discount_type || !order?.discount_value) return 0;
      const raw =
        order.discount_type === "percentage"
          ? st * (Number(order.discount_value) / 100)
          : Number(order.discount_value);
      return Math.min(st, Math.max(0, Math.round(raw * 100) / 100));
    }

    /**
     * Frete já definido pela EQUIPE no modal do pedido da Live (frete grátis,
     * valor de frete, retirada/mototáxi). Nesses casos a cliente não precisa
     * escolher forma de envio de novo na área de membros.
     */
    function teamShippingDefined(order: any) {
      const info: any = order?.shipping_info || null;
      return !!(
        info?.method ||
        order?.free_shipping === true ||
        Number(order?.shipping_cost || 0) > 0 ||
        order?.delivery_method
      );
    }

    /** A cliente escolheu o frete na área de membros (ou a equipe já definiu)? */
    function shippingChosen(order: any) {
      return (order?.shipping_info as any)?.source === "member_area" || teamShippingDefined(order);
    }


    /** Frete considerado no total: só depois que a cliente escolhe a forma de envio. */
    function orderShipping(order: any) {
      if (!shippingChosen(order)) return 0;
      return order?.free_shipping ? 0 : Number(order?.shipping_cost || 0);
    }

    function orderTotal(order: any) {
      return (
        Math.max(0, orderSubtotal(order) - orderDiscount(order)) + orderShipping(order)
      );
    }


    /**
     * Ponto 6 — frete fixo da Live: se o pedido ainda não tem frete definido,
     * aplica a regra do evento (fixo / grátis acima de X) antes de mandar
     * a cliente para o checkout. Nunca sobrescreve frete já escolhido.
     */
    async function applyEventShipping(order: any) {
      if (!order || order.is_paid) return order;
      // Frete escolhido pela própria cliente na área de membros manda sempre.
      if ((order.shipping_info as any)?.source === "member_area") return order;
      if (order.free_shipping) return order;
      if (Number(order.shipping_cost || 0) > 0) return order;
      if (!order.event_id) return order;


      const { data: ev } = await supabase
        .from("events")
        .select("default_shipping_cost, free_shipping_threshold")
        .eq("id", order.event_id)
        .maybeSingle();
      if (!ev) return order;

      const fixed = Number(ev.default_shipping_cost || 0);
      const freeAbove = Number(ev.free_shipping_threshold || 0);
      // Regra do frete grátis usa o valor REAL do pedido (com desconto aplicado),
      // nunca o subtotal cheio dos produtos.
      const subtotal = Math.max(0, orderSubtotal(order) - orderDiscount(order));

      let shippingCost: number | null = null;
      let freeShipping = false;
      if (freeAbove > 0 && subtotal >= freeAbove) {
        shippingCost = 0;
        freeShipping = true;
      } else if (fixed > 0) {
        shippingCost = fixed;
      }
      if (shippingCost === null) return order;

      await supabase
        .from("orders")
        .update({
          shipping_cost: shippingCost,
          free_shipping: freeShipping,
          shipping_info: {
            source: "event_rule",
            carrier: freeShipping ? "Frete Grátis (regra do evento)" : "Frete fixo do evento",
            price: shippingCost,
            applied_at: new Date().toISOString(),
          },
        })
        .eq("id", order.id);

      return { ...order, shipping_cost: shippingCost, free_shipping: freeShipping };
    }

    /** Desconto PIX global (app_settings.pix_discount_percent), ex.: 5%. */
    async function pixDiscountPercent(): Promise<number> {
      if (PIX_CACHE && Date.now() - PIX_CACHE.at < PIX_TTL_MS) return PIX_CACHE.value;
      try {
        const { data } = await supabase
          .from("app_settings")
          .select("value")
          .eq("key", "pix_discount_percent")
          .maybeSingle();
        const pct = Number(String(data?.value ?? "").replace(/"/g, "")) || 0;
        const value = pct > 0 && pct < 100 ? pct : 0;
        PIX_CACHE = { at: Date.now(), value };
        return value;
      } catch {
        return 0;
      }
    }


    /**
     * Dados que a cliente JÁ informou antes (mesmo WhatsApp, outro pedido).
     * É o que faz o cadastro "ficar salvo" entre lives: cada pedido novo
     * herda endereço/CPF/e-mail do último cadastro dela.
     */
    async function previousRegistration(phone: string, excludeOrderId: string | null) {
      const suf = suffix8(phone);
      const { data } = await supabase
        .from("customer_registrations")
        .select("*")
        .ilike("whatsapp", `%${suf}`)
        .order("created_at", { ascending: false })
        .limit(10);
      const found = (data || []).find(
        (r: any) => r.order_id !== excludeOrderId && (r.cep || r.cpf || r.email),
      );
      if (found) return found;
      // Fallback: cliente já cadastrada no PDV (pos_customers), mas que nunca
      // passou pela área de membros. Reaproveita a ficha para não pedir
      // endereço/CPF/e-mail de novo.
      try {
        const { data: pc } = await supabase
          .from("pos_customers")
          .select(
            "name, email, cpf, whatsapp, cep, address, address_number, complement, neighborhood, city, state, updated_at",
          )
          .like("whatsapp", `%${suf}`)
          .order("updated_at", { ascending: false })
          .limit(5);
        const master = (pc || []).find((r: any) => r.cep || r.cpf || r.email);
        if (!master) return null;
        return {
          full_name: master.name || null,
          cpf: master.cpf || null,
          email: master.email || null,
          cep: master.cep || null,
          address: master.address || null,
          address_number: master.address_number || null,
          complement: master.complement || null,
          neighborhood: master.neighborhood || null,
          city: master.city || null,
          state: master.state || null,
        };
      } catch {
        return null;
      }
    }


    /** Última forma de envio escolhida pela cliente na área de membros. */
    async function previousShipping(phone: string, excludeOrderId: string | null) {
      const customers = await loadCustomers(phone);
      const ids = customers.map((c: any) => c.id);
      if (!ids.length) return null;
      const { data } = await supabase
        .from("orders")
        .select("id, shipping_info, created_at")
        .in("customer_id", ids)
        .order("created_at", { ascending: false })
        .limit(10);
      const prev = (data || []).find(
        (o: any) => o.id !== excludeOrderId && (o.shipping_info as any)?.source === "member_area",
      );
      return (prev?.shipping_info as any) || null;
    }

    /**
     * `customer_registrations` tem várias colunas NOT NULL. Como a área de
     * membros salva os dados por etapas (endereço → CPF → e-mail), qualquer
     * INSERT parcial quebrava e NADA era salvo. Estes helpers garantem que
     * nunca enviamos NULL para colunas obrigatórias.
     */
    const REG_REQUIRED = [
      "full_name", "cpf", "email", "whatsapp", "cep",
      "address", "address_number", "neighborhood", "city", "state",
    ];
    function nonNullReg(payload: Record<string, unknown>) {
      const out: Record<string, unknown> = { ...payload };
      for (const k of REG_REQUIRED) if (k in out && out[k] == null) out[k] = "";
      return out;
    }
    function withRegDefaults(payload: Record<string, unknown>) {
      const out = nonNullReg(payload);
      for (const k of REG_REQUIRED) if (out[k] == null) out[k] = "";
      return out;
    }

    /** Executa em segundo plano (não segura a resposta da etapa). */
    function background(p: Promise<unknown>) {
      try {
        // @ts-ignore — disponível no runtime das edge functions
        if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(p);
        else p.catch(() => {});
      } catch {
        p.catch(() => {});
      }
    }


    async function buildState(session: any, opts: { skipHistory?: boolean } = {}) {
      // Sempre resolve a live corrente (link único global), não a live da sessão.
      const event = await resolveCurrentEvent();
      const loaded = await loadOrder(event?.id || null, session.phone, session.order_id || null);
      const customer = loaded.customer;
      // Frete padrão da Live: se a equipe não definiu nada, vale a regra do evento
      // (grátis acima de X, senão o valor fixo configurado). A cliente ainda pode
      // trocar a forma de envio na área de membros — a escolha dela sobrescreve.
      const order = await applyEventShipping(loaded.order);


      // ⚡ Tudo o que não depende um do outro roda EM PARALELO.
      // Antes eram ~8 consultas em fila, cada uma somando latência à mesma resposta.
      const historyP: Promise<any> = opts.skipHistory
        ? Promise.resolve(null)
        : loadHistory(session.phone, order?.id || null);

      const prizesP = supabase
        .rpc("get_customer_active_prizes", {
          p_phone: String(session.phone || "").replace(/\D/g, ""),
          p_include_history: true,
        })
        .then((r: any) => r.data || [])
        .catch(() => []);

      const pixP = order && !order.is_paid ? pixDiscountPercent() : Promise.resolve(0);

      const raffleRowsP = event?.id
        ? supabase
            .from("event_raffles")
            .select("id, name, prize_label, prize_type, prize_value, audience, min_purchase_value, winners_count, status")
            .eq("event_id", event.id)
            .then((r: any) => r.data || [])
            .catch(() => [])
        : Promise.resolve([]);

      const regP = order?.id
        ? supabase
            .from("customer_registrations")
            .select("*")
            .eq("order_id", order.id)
            .maybeSingle()
            .then((r: any) => r.data || null)
            .catch(() => null)
        : Promise.resolve(null);

      // ── Situação do pedido na Expedição: separação, envio e rastreio.
      // Fonte única: pos_sales — primeiro pelo vínculo direto (source_order_id),
      // depois pelo telefone da cliente dentro da mesma live.
      const fulfillmentP = (async () => {
        if (!order?.id) return null;
        const sel =
          "expedition_stage, expedition_finished_at, tracking_code, tracking_carrier, tracking_url";
        const bySource = await supabase
          .from("pos_sales")
          .select(sel)
          .eq("source_order_id", order.id)
          .not("expedition_stage", "is", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (bySource?.data) return bySource.data;
        if (!order.event_id) return null;
        const suf = suffix8(session.phone || "");
        if (!suf) return null;
        const byPhone = await supabase
          .from("pos_sales")
          .select(sel)
          .eq("event_id", order.event_id)
          .like("customer_phone", `%${suf}`)
          .not("expedition_stage", "is", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        return byPhone?.data || null;
      })().catch(() => null);

      const [history, prizeRows, pixPct, raffleRows, regLoaded, fulfillment] = await Promise.all([
        historyP,
        prizesP,
        pixP,
        raffleRowsP,
        regP,
        fulfillmentP,
      ]);

      // Ofertas por tamanho (chave do evento): Pix por item pela conta única. Pedido sem item de oferta não consulta nada.
      let offerPixMA: OfferPixResult | null = null;
      let offerPixUnknown = false;
      if (order && !order.is_paid && pixPct && hasSizeOfferItem(order.products)) {
        try {
          const offerRule = await loadOfferPixRule(supabase, order);
          if (offerRule) offerPixMA = offerPixTotals({
            products: order.products, discountType: order.discount_type, discountValue: order.discount_value,
            shipping: orderShipping(order), pixPct,
            noPix: !!(order.cashback_id || Number(order.cashback_amount || 0) > 0 || order.voucher_id || Number(order.voucher_amount || 0) > 0),
            rule: offerRule,
          });
        } catch (e) { offerPixUnknown = true; console.error("[member-area] regra do Pix da oferta", e); }
      }

      // ── Prêmios ativos da roleta (não usados e dentro da validade).
      const prizes = (prizeRows || []).map((p: any) => ({
        id: p.id,
        label: p.prize_label,
        type: p.prize_type,
        value: Number(p.prize_value || 0),
        coupon_code: p.coupon_code,
        expires_at: p.expires_at,
        days_left: Number(p.days_left || 0),
        is_physical: p.prize_type === "product",
        // ciclo de vida do prêmio físico: available | reserved | shipped | forfeited | expired
        fulfillment_status: p.fulfillment_status || "available",
        reserved_order_id: p.applied_order_id,
        shipped_at: p.shipped_at,
        forfeited_at: p.forfeited_at,
        forfeit_reason: p.forfeit_reason,
      }));

      // ── Sorteios do evento: mostra à cliente se ela está concorrendo e o que
      // precisa fazer para entrar (confirmar pedido / pagar). Só leitura.
      const raffles: any[] = [];
      try {
        if (event?.id && raffleRows.length) {
          const rows = raffleRows;
          const last8 = suffix8(session.phone || "");
          const [leadRes, winRes] = await Promise.all([
            supabase
              .from("event_leads")
              .select("id")
              .eq("event_id", event.id)
              .eq("phone_suffix", last8)
              .limit(1),
            supabase
              .from("event_raffle_winners")
              .select("raffle_id, voided_at, phone")
              .in("raffle_id", rows.map((r: any) => r.id)),
          ]);
          const leadRow = leadRes.data;
          const winRows = winRes.data;

          const excluded = ["pre_sale", "incomplete_order", "awaiting_confirmation", "cancelled"];
          const stage = String(order?.stage || "");
          const hasConfirmedOrder = !!order && !excluded.includes(stage);
          const isPayer = !!order && Boolean(order.is_paid || order.paid_externally);
          const orderValue = order ? Math.max(0, orderSubtotal(order) - orderDiscount(order)) : 0;
          const isLiveLead = !!leadRow?.length && !order;

          for (const r of rows) {
            const min = Number(r.min_purchase_value || 0);
            let eligible = false;
            let hint = "";
            if (r.audience === "confirmed_orders") {
              eligible = hasConfirmedOrder && (min <= 0 || orderValue >= min);
              hint = hasConfirmedOrder
                ? min > 0 && orderValue < min
                  ? `Compre a partir de R$ ${min.toFixed(2)} para concorrer`
                  : ""
                : "Confirme seu pedido para concorrer";
            } else if (r.audience === "payers") {
              eligible = isPayer && (min <= 0 || orderValue >= min);
              hint = isPayer
                ? min > 0 && orderValue < min
                  ? `Pedidos a partir de R$ ${min.toFixed(2)} concorrem`
                  : ""
                : "Finalize o pagamento para concorrer";
            } else if (r.audience === "live_leads") {
              eligible = isLiveLead;
              hint = eligible ? "" : "Sorteio exclusivo para quem se cadastrou nesta live e ainda não fez pedido";
            }

            const won = (winRows || []).some(
              (w: any) => !w.voided_at && suffix8(String(w.phone || "")) === last8 && w.raffle_id === r.id,
            );

            raffles.push({
              id: r.id,
              name: r.name,
              prize_label: r.prize_label,
              prize_type: r.prize_type,
              winners_count: Number(r.winners_count || 1),
              audience: r.audience,
              status: r.status,
              eligible,
              won,
              hint,
            });
          }
        }
      } catch (e) {
        console.error("[member-area] falha ao montar sorteios:", e);
      }

      let reg: any = regLoaded;
      if (order?.id) {


        // ── Cadastro salvo: herda o que ela já informou em pedidos anteriores.
        const missing = !reg?.cep || !reg?.address || !reg?.address_number || !reg?.cpf || !reg?.email;
        if (missing) {
          const prev = await previousRegistration(session.phone, order.id);
          if (prev) {
            const fields = [
              "full_name", "cpf", "email", "cep", "address", "address_number",
              "complement", "neighborhood", "city", "state",
            ];
            const patch: Record<string, unknown> = {};
            for (const f of fields) {
              if (!reg?.[f] && prev[f]) patch[f] = prev[f];
            }
            if (Object.keys(patch).length) {
              if (reg?.id) {
                await supabase.from("customer_registrations").update(patch).eq("id", reg.id);
                reg = { ...reg, ...patch };
              } else {
                const { data: created } = await supabase
                  .from("customer_registrations")
                  .insert(withRegDefaults({ order_id: order.id, whatsapp: session.phone, ...patch }))
                  .select()
                  .maybeSingle();
                reg = created || { order_id: order.id, ...patch };

              }
            }
          }
        }

        // ── Envio salvo: reaplica a forma de envio escolhida antes (mesmo CEP).
        if (
          !order.is_paid &&
          order.free_shipping !== true && // nunca derrubar frete grátis marcado pela equipe
          (order.shipping_info as any)?.source !== "member_area" &&
          reg?.cep
        ) {
          const prevShip = await previousShipping(session.phone, order.id);
          if (prevShip?.method && String(prevShip.cep || "") === String(reg.cep)) {
            const cost = Number(prevShip.price || 0);
            const info = { ...prevShip, inherited: true, applied_at: new Date().toISOString() };
            await supabase
              .from("orders")
              .update({ shipping_cost: cost, free_shipping: cost === 0, shipping_info: info })
              .eq("id", order.id);
            order.shipping_cost = cost;
            order.free_shipping = cost === 0;
            order.shipping_info = info;
          }
        }
      }


      const otpUnlocked =
        !!session.otp_verified_until && new Date(session.otp_verified_until) > new Date();
      const hasDetails = !!(reg && (reg.cpf || reg.cep || reg.email));
      const shippingMethod = (order?.shipping_info as any)?.method || null;
      // Retirada na loja / mototaxista não exigem endereço completo.
      const noAddressNeeded = ["pickup", "local", "motoboy", "delivery_local"].includes(
        String(shippingMethod || ""),
      );
      /** Onboarding pós-confirmação: nome + endereço + envio + CPF + e-mail. */
      const onboarding = {
        // Nome real é pré-requisito do pagamento (antifraude do gateway).
        name: isRealFullName(reg?.full_name),
        address: noAddressNeeded
          ? !!reg?.cep
          : !!(reg?.cep && reg?.address && reg?.address_number),
        shipping: !!shippingMethod || shippingChosen(order),
        cpf: !!reg?.cpf,
        email: isUsableEmail(reg?.email),
      };

      const onboardingComplete =
        onboarding.name &&
        onboarding.address &&
        onboarding.shipping &&
        onboarding.cpf &&
        onboarding.email;

      /**
       * Pedido PRONTO: a equipe já preencheu tudo no modal da Live (nome, CPF,
       * e-mail, endereço e forma de envio). Nesse caso a cliente não passa pela
       * confirmação do pedido nem pelo passo a passo de dados — cai direto no
       * pagamento.
       */
      const orderReady =
        !!order && !order.is_paid && (order.products || []).length > 0 && !!onboardingComplete;

      // Auto-confirmação: evita que o pedido pronto fique pendente no Kanban.
      if (orderReady && !order.customer_confirmed_at) {
        const nowIso = new Date().toISOString();
        const expires = new Date(Date.now() + PAYMENT_WINDOW_MIN * 60_000).toISOString();
        await supabase
          .from("orders")
          .update({
            customer_confirmed_at: nowIso,
            confirmed_items_signature: itemsSignature(order),
            payment_window_expires_at: order.payment_window_expires_at || expires,
          })
          .eq("id", order.id);
        order.customer_confirmed_at = nowIso;
        order.confirmed_items_signature = itemsSignature(order);
        order.payment_window_expires_at = order.payment_window_expires_at || expires;
      }

      return {
        ok: true,
        token: session.token,
        event,
        onboarding,
        onboardingComplete,
        order_ready: orderReady,



        name: session.name || customer?.instagram_handle || null,
        phone: session.phone,
        otpUnlocked,
        hasDetails,
        details: hasDetails && !otpUnlocked
          ? {
              masked: true,
              full_name: reg?.full_name || null,
              cpf: maskCpf(reg?.cpf),
              email: maskEmail(reg?.email),
              cep: maskText(reg?.cep),
              address: maskText(reg?.address),
              city: reg?.city || null,
              state: reg?.state || null,
            }
          : hasDetails
          ? {
              masked: false,
              full_name: reg?.full_name || null,
              cpf: reg?.cpf || null,
              email: reg?.email || null,
              cep: reg?.cep || null,
              address: reg?.address || null,
              address_number: reg?.address_number || null,
              complement: reg?.complement || null,
              neighborhood: reg?.neighborhood || null,
              city: reg?.city || null,
              state: reg?.state || null,
            }
          : { masked: false, empty: true },
        // Dados completos usados APENAS para preencher o pagamento (gateway).
        // Não são exibidos na tela — a visualização/edição continua exigindo OTP.
        payDetails: hasDetails
          ? {
              full_name: reg?.full_name || null,
              cpf: reg?.cpf || null,
              email: reg?.email || null,
              cep: reg?.cep || null,
              address: reg?.address || null,
              address_number: reg?.address_number || null,
              complement: reg?.complement || null,
              neighborhood: reg?.neighborhood || null,
              city: reg?.city || null,
              state: reg?.state || null,
            }
          : null,
        order: order
          ? (() => {
              const st = orderSubtotal(order);
              const disc = orderDiscount(order);
              const ratio = st > 0 ? Math.max(0, st - disc) / st : 1;
              const chosen = shippingChosen(order);
              const ship = orderShipping(order);
              const tot = Math.round(orderTotal(order) * 100) / 100;
              return {
                id: order.id,
                event_id: order.event_id || null,
                stage: order.stage,
                products: (order.products || []).map((p: any) => {
                  const full = Number(p.price || 0);
                  const eff = Math.round(full * ratio * 100) / 100;
                  return {
                    ...p,
                    price: full,
                    full_price: full,
                    effective_price: eff,
                    has_discount: disc > 0 && eff < full,
                  };
                }),
                subtotal: Math.round(st * 100) / 100,
                discount: disc,
                shipping_pending: !chosen,
                shipping_cost: ship,
                shipping_method: shippingMethod,
                shipping_label: chosen ? (order.shipping_info as any)?.carrier || null : null,
                free_shipping: chosen && !!order.free_shipping,

                total: tot,
                // Pedido com cashback não ganha o desconto extra de Pix (desconto em dobro).
                pix_discount_percent: offerPixMA ? Math.round(offerPixMA.effectivePct * 10) / 10 : offerPixUnknown ? 0 : ((order.cashback_id || Number(order.cashback_amount || 0) > 0 || order.voucher_id || Number(order.voucher_amount || 0) > 0) ? 0 : pixPct),
                pix_discount: offerPixMA ? offerPixMA.pixDiscount : offerPixUnknown ? 0 : ((order.cashback_id || Number(order.cashback_amount || 0) > 0 || order.voucher_id || Number(order.voucher_amount || 0) > 0) ? 0 : (pixPct ? Math.round(tot * (pixPct / 100) * 100) / 100 : 0)),
                pix_total: offerPixMA ? offerPixMA.pixTotal : offerPixUnknown ? tot : ((order.cashback_id || Number(order.cashback_amount || 0) > 0 || order.voucher_id || Number(order.voucher_amount || 0) > 0) ? tot : (pixPct ? Math.round(tot * (1 - pixPct / 100) * 100) / 100 : tot)),
                is_paid: !!order.is_paid,
                confirmed_at: order.customer_confirmed_at,
                items_signature: itemsSignature(order),
                // Só volta a pedir confirmação se os itens mudaram depois do "sim".
                needs_confirm:
                  !order.is_paid &&
                  (order.products || []).length > 0 &&
                  (!order.customer_confirmed_at ||
                    (!!order.confirmed_items_signature &&
                      order.confirmed_items_signature !== itemsSignature(order))),
                payment_window_expires_at: order.payment_window_expires_at,
                checkout_url: `/checkout/order/${order.id}`,
                preselected_installments: order.preselected_installments ?? null,
                // Situação na Expedição (separação/envio/rastreio) — alimenta o
                // painel "ACOMPANHAMENTO DO PEDIDO" da área de membros.
                fulfillment: fulfillment
                  ? {
                      expedition_stage: fulfillment.expedition_stage || null,
                      expedition_finished_at: fulfillment.expedition_finished_at || null,
                      tracking_code: fulfillment.tracking_code || null,
                      tracking_carrier: fulfillment.tracking_carrier || null,
                      tracking_url: fulfillment.tracking_url || null,
                    }
                  : null,
              };
            })()
          : null,


        prizes,
        raffles,
        history: history ?? undefined,
      };
    }

    // ---------- actions ----------
    if (action === "bootstrap") {
      const event = await resolveCurrentEvent();
      // Telefone público do botão "Falar com uma vendedora".
      // Prioridade: instância NÃO-API (uazapi) da mensagem inicial, quando a live está
      // configurada nesse modo; senão, a instância de template API do evento.
      let supportPhone: string | null = null;
      const candidateIds = [
        (event as any)?.wa_initial_enabled ? (event as any)?.wa_initial_number_id : null,
        (event as any)?.whatsapp_number_id || null,
        (event as any)?.wa_initial_number_id || null,
      ].filter(Boolean) as string[];
      for (const nid of candidateIds) {
        const { data: num } = await supabase
          .from("whatsapp_numbers")
          .select("phone_display, is_active")
          .eq("id", nid)
          .maybeSingle();
        if ((num as any)?.is_active === false) continue;
        const digits = String((num as any)?.phone_display || "").replace(/\D/g, "");
        if (digits.length >= 10) {
          supportPhone = digits.startsWith("55") ? digits : `55${digits}`;
          break;
        }
      }
      return json({
        ok: true,
        event: event
          ? {
              id: event.id,
              name: event.name,
              is_live: !!event.is_live_broadcasting,
              instagram_live_url: event.instagram_live_url,
              support_phone: supportPhone,
            }
          : null,
      });
    }

    /**
     * OTP só é exigido de quem NUNCA se identificou: sem pedido no evento,
     * sem pedido antigo, sem cadastro e sem verificação anterior de WhatsApp.
     */
    async function isKnownCustomer(phone: string) {
      const suf = suffix8(phone);
      const customers = await loadCustomers(phone);
      const ids = customers.map((c: any) => c.id);
      if (ids.length) {
        const { count } = await supabase
          .from("orders")
          .select("id", { count: "exact", head: true })
          .in("customer_id", ids);
        if ((count || 0) > 0) return true;
      }
      const { data: reg } = await supabase
        .from("customer_registrations")
        .select("id")
        .ilike("whatsapp", `%${suf}`)
        .limit(1)
        .maybeSingle();
      if (reg) return true;
      const { data: ver } = await supabase
        .from("live_phone_verifications")
        .select("id")
        .eq("phone", phone)
        .eq("verified", true)
        .limit(1)
        .maybeSingle();
      return !!ver;
    }

    // Envio de código ANTES da sessão (cadastro novo sem pedidos).
    if (action === "send_otp" && !body.token) {
      const ph = normalizePhone(body.phone);
      if (!ph) return json({ ok: false, error: "Telefone inválido" }, 400);
      if (!(await allow(`otp:${ph}`, 3, 600))) {
        return await blocked("rate_limit_otp", "Você já pediu vários códigos. Aguarde alguns minutos.");
      }
      if (!(await allow(`otp-ip:${ip}`, 10, 3600))) {
        return await blocked("rate_limit_otp_ip", "Muitas solicitações de código. Tente mais tarde.");
      }
      const r = await sendAccessCode(supabase, ph);
      if (!r.ok) return json({ ok: false, error: r.error || "Falha ao enviar código" }, 500);
      return json({ ok: true });
    }

    /**
     * Reconhecimento do telefone ANTES do acesso: quando a cliente não tem
     * pedido e escolhe se cadastrar, checamos se o WhatsApp já existe na base
     * (chave = DDD + 8 últimos dígitos) só para perguntar "você é a Fulana?".
     * Nenhum dado sensível é devolvido — apenas o nome para confirmação.
     */
    if (action === "phone_lookup") {
      if (!(await allow(`lookup-ip:${ip}`, 60, 600))) {
        return await blocked("rate_limit_lookup_ip", "Muitas tentativas. Aguarde alguns minutos.");
      }
      const ph = normalizePhone(body.phone);
      if (!ph) return json({ ok: false, error: "Telefone inválido" }, 400);
      const suf = suffix8(ph);
      const ddd = ph.slice(2, 4);
      const sameDdd = (raw: unknown) => {
        const d = String(raw || "").replace(/\D/g, "");
        if (!d) return false;
        const local = d.startsWith("55") ? d.slice(2) : d;
        return local.slice(0, 2) === ddd;
      };
      let name: string | null = null;

      const { data: unified } = await supabase
        .from("customers_unified")
        .select("name, ddd, phone_e164")
        .eq("phone_suffix8", suf)
        .limit(5);
      name =
        (unified || []).find((r: any) => r.name && (r.ddd === ddd || sameDdd(r.phone_e164)))?.name ||
        null;

      if (!name) {
        const { data: cus } = await supabase
          .from("customers")
          .select("full_name, instagram_handle, whatsapp")
          .not("whatsapp", "is", null)
          .ilike("whatsapp", `%${suf}`)
          .limit(5);
        const hit = (cus || []).find((c: any) => sameDdd(c.whatsapp) && (c.full_name || c.instagram_handle));
        name = hit?.full_name || hit?.instagram_handle || null;
      }

      const known = !!name || (await isKnownCustomer(ph));
      // Só o primeiro nome: confirma "é você?" sem expor nome completo/@ a quem testa telefones.
      const first = name ? String(name).replace(/^@/, "").trim().split(/\s+/)[0] : null;
      return json({ ok: true, known, name: first });
    }

    /**

     * Identificação SEM telefone: a cliente informa o @ do Instagram ou o nome
     * completo. Nada do pedido é devolvido aqui — apenas se existe pedido
     * aguardando ela. O acesso continua exigindo WhatsApp + código (OTP),
     * evitando que golpistas abram pedidos só com um nome público.
     */
    if (action === "identify") {
      if (!(await allow(`identify-ip:${ip}`, 60, 600))) {
        return await blocked("rate_limit_identify_ip", "Muitas tentativas. Aguarde alguns minutos.");
      }
      const value = String(body.value || "").trim();
      const kind = body.kind === "instagram" ? "instagram" : "name";
      if (value.length < 3) return json({ ok: false, error: "Informe seu nome completo ou @ do Instagram" }, 400);
      const event = await resolveCurrentEvent();
      const lookup = async (eventId: string | null) => {
        const { data, error } = await supabase.rpc("member_area_find_by_identity", {
          p_event_id: eventId,
          p_kind: kind,
          p_value: value,
        });
        if (error) console.error("[member-area] identify falhou:", error);
        return Array.isArray(data) ? data[0] : data;
      };
      // Primeiro no evento atual; se não achar, procura em qualquer pedido
      // aberto dela (pedido montado numa live anterior).
      let row = await lookup(event?.id || null);
      if (!row && event?.id) row = await lookup(null);
      if (!row) return json({ ok: true, found: false });
      if ((row.matches || 1) > 1) {
        return json({ ok: true, found: true, ambiguous: true });
      }
      return json({ ok: true, found: true, ambiguous: false });
    }

    if (action === "enter") {

      // Anti-abuso brando: operadoras móveis compartilham o mesmo IP (CGNAT) e a
      // cliente costuma recarregar a página várias vezes, então a cota precisa ser
      // alta o bastante para não bloquear gente real.
      if (!(await allow(`enter-ip:${ip}`, 120, 600))) {
        return await blocked("rate_limit_enter_ip", "Muitas tentativas de acesso. Aguarde alguns minutos.");
      }
      const phoneKey = normalizePhone(body.phone);
      if (phoneKey && !(await allow(`enter:${phoneKey}`, 60, 3600))) {
        return await blocked("rate_limit_enter_phone", "Muitas tentativas com este número. Tente mais tarde.");
      }


      const event = await resolveCurrentEvent();


      const phone = normalizePhone(body.phone);
      if (!phone) return json({ ok: false, error: "Telefone inválido" }, 400);

      const providedName = String(body.name || "").trim();
      let { customer, order: boundOrder } = await loadOrder(event?.id || null, phone, body.magicOrderId || null);
      if (body.magicOrderId && !boundOrder) {
        return json({ ok: false, error: "magic_order_mismatch" }, 200);
      }
      let name = customer?.instagram_handle || null;

      if (!name && !providedName && !body.magicVerified) return json({ ok: true, needsName: true });
      if (!name) name = providedName || "Cliente";

      // OTP apenas para cadastro NOVO sem nenhum pedido/histórico.
      // Se o telefone digitado bate com o pedido montado na Live (4 últimos
      // dígitos), ela já está identificada: entra direto, sem código.
      if (!body.magicVerified && !boundOrder && !(await isKnownCustomer(phone))) {

        const code = String(body.otp || "").replace(/\D/g, "");
        if (!code) return json({ ok: false, error: "otp_required", needsOtp: true });
        if (!(await allow(`otpv:${phone}`, 8, 600))) {
          return await blocked("rate_limit_otp_verify", "Muitas tentativas. Aguarde alguns minutos.");
        }
        if (!(await verifyAccessCode(supabase, phone, code))) {
          return json({ ok: false, error: "Código incorreto.", needsOtp: true });
        }
        await supabase.from("live_phone_verifications").insert({ phone, code, verified: true });
      }

      // Pedido achado pelos 4 últimos dígitos: agora o telefone está verificado
      // (OTP ou link mágico), então grava no cadastro e marca o pedido vinculado.
      if (customer?.id && !customer.whatsapp) {
        const { error: bindErr } = await supabase
          .from("customers")
          .update({ whatsapp: phone })
          .eq("id", customer.id)
          .is("whatsapp", null);
        if (bindErr) console.error("[live-member-area] bind phone", bindErr);
        else {
          customer = { ...customer, whatsapp: phone } as any;
          customersMemo.clear();
          if (boundOrder?.id) {
            await supabase.from("orders").update({ link_status: "linked" }).eq("id", boundOrder.id);
          }
        }
      }


      // Telefone verificado: vincula a IDENTIDADE informada na entrada (@ do
      // Instagram ou nome completo) ao telefone. Isso vale também para cliente
      // que JÁ tem cadastro com esse número: o pedido montado na live só com o
      // nome nasce num cadastro separado (sem WhatsApp) e, sem esse merge, a
      // área de membros abria o pedido antigo em vez do pedido de hoje.
      if (providedName) {
        const handle = providedName.replace(/^@/, "").trim().toLowerCase();
        if (handle) {
          const noPhone = (c: any) => !c.whatsapp || !String(c.whatsapp).trim();
          const { data: byHandle } = await supabase
            .from("customers")
            .select("id, instagram_handle, whatsapp, full_name")
            .or(`instagram_handle.ilike.${handle},instagram_handle.ilike.@${handle}`)
            .limit(5);
          let pool = (byHandle || []).filter(noPhone);
          if (pool.length === 0) {
            const { data: byName } = await supabase
              .from("customers")
              .select("id, instagram_handle, whatsapp, full_name")
              .ilike("full_name", providedName.trim())
              .limit(5);
            pool = (byName || []).filter(noPhone);
            // Nome ambíguo (duas clientes com o mesmo nome): não vincula sozinho.
            if (pool.length > 1) pool = [];
          }
          const target = pool[0];
          if (target && (!customer || target.id !== customer.id)) {
            if (!customer) {
              await supabase.from("customers").update({ whatsapp: phone }).eq("id", target.id);
              customer = { ...target, whatsapp: phone } as any;
            } else {
              // Cadastro duplicado "só nome": traz os pedidos dele para o
              // cadastro real (o do telefone) e completa os dados que faltam.
              await supabase.from("orders").update({ customer_id: customer.id }).eq("customer_id", target.id);
              const patch: Record<string, unknown> = {};
              if (target.full_name) patch.full_name = target.full_name;
              if (!customer.instagram_handle && target.instagram_handle) {
                patch.instagram_handle = target.instagram_handle;
              }
              if (Object.keys(patch).length) {
                await supabase.from("customers").update(patch).eq("id", customer.id);
              }
            }
            // Pedido que estava incompleto por falta do WhatsApp já pode seguir
            await supabase
              .from("orders")
              .update({ stage: "awaiting_confirmation" })
              .eq("customer_id", customer!.id)
              .eq("stage", "incomplete_order");
            // Invalida o memo: o pedido de hoje passou a pertencer a este telefone.
            customersMemo.clear();
          }
        }
      }





      // Garante cadastro do contato + lead da live
      if (!customer) {
        await supabase.from("customers").insert({ instagram_handle: name, whatsapp: phone });
      } else if (providedName && !customer.instagram_handle) {
        await supabase.from("customers").update({ instagram_handle: name }).eq("id", customer.id);
      }


      if (event?.id) {
        const { data: existingLead } = await supabase
          .from("event_leads")
          .select("id")
          .eq("event_id", event.id)
          .eq("phone", phone)
          .maybeSingle();
        if (!existingLead) {
          // O erro precisa aparecer: já perdemos cadastros do evento por falhas
          // silenciosas (constraint de `source` e coluna gerada `phone_suffix`).
          const { error: leadErr } = await supabase.from("event_leads").insert({
            event_id: event.id,
            name,
            phone,
            source: "member_area",
          });
          if (leadErr) console.error("[member-area] falha ao criar event_lead:", leadErr);
        }
      }

      // Lead da área de membros só é criado quando a pessoa é REALMENTE nova.
      // A área de membros é ponto de confirmação de pedido: se a cliente já era
      // lead de outro canal (typebot, LP, orgânico…) ou já era cliente com
      // compra anterior, criar um lead "area_membros" aqui canibalizava o canal
      // de aquisição real e inflava a conversão do painel Marketing > Leads.
      // O caso legítimo (sorteio anunciado na live para quem se cadastrar sem
      // pedido) continua sendo captado normalmente.
      background((async () => {
        try {
          const last8 = suffix8(phone);

          // (a) já existe lead em qualquer origem?
          const { data: anyLead } = await supabase
            .from("lp_leads")
            .select("id, source")
            .ilike("phone", `%${last8}`)
            .limit(1);
          if (anyLead?.length) {
            console.log(`[member-area] lead já existe (origem ${anyLead[0].source}) — não cria area_membros`);
            return;
          }

          // (b) já existe lead de evento por outra origem?
          const { data: evLead } = await supabase
            .from("event_leads")
            .select("id, source")
            .eq("phone_suffix", last8)
            .neq("source", "member_area")
            .limit(1);
          if (evLead?.length) {
            console.log(`[member-area] event_lead prévio (origem ${evLead[0].source}) — não cria area_membros`);
            return;
          }

          // (c) já é cliente com compra anterior?
          const { data: cust } = await supabase
            .from("customers_unified")
            .select("id, total_orders")
            .eq("phone_suffix8", last8)
            .gt("total_orders", 0)
            .limit(1);
          if (cust?.length) {
            console.log("[member-area] já é cliente com compra — não cria lead area_membros");
            return;
          }

          await supabase.from("lp_leads").insert({
            name,
            phone,
            source: "area_membros",
            campaign_tag: event?.name || "Área de Membros",
            metadata: { event_id: event?.id || null, origin: "minha-area" },
          });
        } catch (e) {
          console.error("[member-area] falha ao registrar lead no Marketing:", e);
        }
      })());

      // Ponto 5 — lead entra no CRM unificado (RFM/disparos)
      background(upsertUnified({ phone, name }));

      const token = newToken();

      // Link mágico = identidade já provada (enviamos o link no WhatsApp dela).
      // Nesse caso a sessão nasce desbloqueada: nada de pedir código de novo.
      const magicUnlockUntil = body.magicVerified
        ? new Date(Date.now() + 24 * 60 * 60_000).toISOString()
        : null;

      const { data: session } = await supabase
        .from("live_member_sessions")
        .insert({
          token,
          event_id: event?.id || null,
          phone,
          name,
          order_id: body.magicOrderId || null,
          ...(magicUnlockUntil ? { otp_verified_until: magicUnlockUntil } : {}),
        })


        .select()
        .single();

      const state = await buildState(await inheritUnlock(session));

      // Rastro do caso mais comum de "não consegui pagar": a cliente entra na
      // área de membros e nenhum pedido do evento casa com o telefone dela
      // (telefone anotado errado na live, número diferente do usado no login).
      if (!(state as any)?.order) {
        flow.phone = phone;
        flow.name = name;
        await logFriction(
          "entrou_sem_pedido",
          "Cliente entrou na área de membros e nenhum pedido do evento foi localizado pelo telefone",
          { event_id: event?.id || null, event_name: event?.name || null },
        );
      }

      return json(state);
    }

    const session = await loadSession(String(body.token || ""));
    if (!session) return json({ ok: false, error: "session_expired" }, 401);
    flow.phone = session.phone || flow.phone;
    flow.name = session.name || flow.name;


    if (action === "state") {
      // Heartbeat não segura a resposta (era 1 UPDATE bloqueante a cada polling).
      background(
        supabase
          .from("live_member_sessions")
          .update({ last_seen_at: new Date().toISOString() })
          .eq("id", session.id) as unknown as Promise<unknown>,
      );
      // Polling leve: o histórico de lives passadas não muda durante a live.
      return json(await buildState(session, { skipHistory: body?.light === true }));
    }


    // Auditoria dos passos de pagamento na Área de Membros.
    // Best-effort e sempre 200: nunca pode atrapalhar o pagamento da cliente.
    if (action === "track_payment_step") {
      try {
        const { order } = await loadOrder((await resolveCurrentEvent())?.id || null, session.phone, session.order_id || null);
        await supabase.from("order_payment_events").insert({
          order_id: String(body?.orderId || order?.id || `member-area:${session.phone}`),
          customer_phone: session.phone,
          event_type: String(body?.eventType || "unknown").slice(0, 60),
          method: body?.method ? String(body.method).slice(0, 30) : null,
          gateway: body?.gateway ? String(body.gateway).slice(0, 40) : null,
          amount: Number.isFinite(Number(body?.amount)) ? Number(body.amount) : null,
          detail: body?.detail ? String(body.detail).slice(0, 500) : null,
          source: "member_area",
          metadata: {
            name: session.name || null,
            ...(body?.metadata && typeof body.metadata === "object" ? body.metadata : {}),
          },
        });
      } catch (e) {
        console.error("[track_payment_step] ignorado:", e);
      }
      return json({ ok: true });
    }

    /**
     * Sinais de atribuição da Meta capturados no navegador da cliente
     * (_fbp, _fbc/fbclid, user-agent, IP, URL de origem).
     *
     * Grava em dois lugares:
     *  1) `customer_registrations` do pedido atual — é de onde a `meta-capi-event`
     *     reidrata os sinais quando o Purchase é disparado pelo servidor;
     *  2) memória de atribuição por telefone (90 dias) — serve para conversões
     *     futuras dela no PDV/loja física.
     *
     * Best-effort e sempre 200: nunca pode atrapalhar a área de membros.
     */
    if (action === "meta_signals") {
      try {
        const fbp = typeof body?.fbp === "string" && body.fbp ? body.fbp.slice(0, 200) : null;
        const fbc =
          (typeof body?.fbc === "string" && body.fbc ? body.fbc.slice(0, 300) : null) ||
          buildFbc(typeof body?.fbclid === "string" ? body.fbclid : null);
        const ua = typeof body?.user_agent === "string" ? body.user_agent.slice(0, 500) : null;
        const sourceUrl =
          typeof body?.event_source_url === "string" ? body.event_source_url.slice(0, 500) : null;
        const ip =
          req.headers.get("cf-connecting-ip") ||
          (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
          null;

        if (fbp || fbc || ua) {
          const { order } = await loadOrder((await resolveCurrentEvent())?.id || null, session.phone, session.order_id || null);
          if (order?.id) {
            const { data: reg } = await supabase
              .from("customer_registrations")
              .select("id, fbp, fbc")
              .eq("order_id", order.id)
              .maybeSingle();
            if (reg?.id) {
              const patch: Record<string, unknown> = {};
              if (fbp && !reg.fbp) patch.fbp = fbp;
              if (fbc && !reg.fbc) patch.fbc = fbc;
              if (ua) patch.client_user_agent = ua;
              if (ip) patch.client_ip = ip;
              if (sourceUrl) patch.event_source_url = sourceUrl;
              if (Object.keys(patch).length) {
                await supabase.from("customer_registrations").update(patch).eq("id", reg.id);
              }
            }
          }

          await saveMetaAttribution(supabase, {
            phone: session.phone,
            fbc,
            fbp,
            fbclid: typeof body?.fbclid === "string" ? body.fbclid : null,
            source_url: sourceUrl,
            origin: "member_area",
          });
        }
      } catch (e) {
        console.error("[meta_signals] ignorado:", e);
      }
      return json({ ok: true });
    }




    if (action === "confirm_order") {
      const { order } = await loadOrder((await resolveCurrentEvent())?.id || null, session.phone, session.order_id || null);
      if (!order) {
        await logFriction("pedido_nao_localizado", "Cliente na área de membros sem pedido vinculado ao telefone informado");
        return json({ ok: false, error: "Nenhum pedido encontrado" }, 404);
      }
      if (order.is_paid) return json(await buildState(session));

      const expires = new Date(Date.now() + PAYMENT_WINDOW_MIN * 60_000).toISOString();
      const { error: confErr } = await supabase
        .from("orders")
        .update({
          stage: "new",
          customer_confirmed_at: new Date().toISOString(),
          confirmed_items_signature: itemsSignature(order),
          payment_window_expires_at: expires,
        })
        .eq("id", order.id);
      if (confErr) return json({ ok: false, error: confErr.message }, 500);

      // Dispara o template Meta configurado na etapa MENSAGEM do evento (com link do carrinho).
      // Best-effort: falha no envio nunca bloqueia a confirmação.
      try {
        await supabase.functions.invoke("event-order-template-send", {
          body: { orderId: order.id },
        });
      } catch (e) {
        console.error("[confirm_order] falha ao enviar template:", e);
      }

      return json(await buildState(session));
    }


    if (action === "reject_item") {
      const { order } = await loadOrder((await resolveCurrentEvent())?.id || null, session.phone, session.order_id || null);
      if (!order) {
        await logFriction("pedido_nao_localizado", "Cliente na área de membros sem pedido vinculado ao telefone informado");
        return json({ ok: false, error: "Nenhum pedido encontrado" }, 404);
      }
      if (order.is_paid) return json({ ok: false, error: "Pedido já pago" }, 400);

      const idx = Number(body.index);
      const items = Array.isArray(order.products) ? [...order.products] : [];
      if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) {
        return json({ ok: false, error: "Item inválido" }, 400);
      }
      items.splice(idx, 1);

      // Ao remover o ÚLTIMO item o pedido é cancelado, mas os produtos originais
      // são preservados para que a equipe consiga ver o que a cliente recusou.
      await supabase
        .from("orders")
        .update(
          items.length
            ? { products: items }
            : { stage: "cancelled", payment_window_expires_at: null },
        )
        .eq("id", order.id);


      return json(await buildState(session));
    }

    if (action === "send_otp") {
      // Anti-spam de OTP: 3 envios por telefone a cada 10 min e 10 por IP/hora.
      if (!(await allow(`otp:${session.phone}`, 3, 600))) {
        return await blocked("rate_limit_otp", "Você já pediu vários códigos. Aguarde alguns minutos.");
      }
      if (!(await allow(`otp-ip:${ip}`, 10, 3600))) {
        return await blocked("rate_limit_otp_ip", "Muitas solicitações de código. Tente mais tarde.");
      }
      const r = await sendAccessCode(supabase, session.phone);
      if (!r.ok) return json({ ok: false, error: r.error || "Falha ao enviar código" }, 500);
      return json({ ok: true });
    }

    if (action === "verify_otp") {
      // Anti-força bruta: 8 tentativas por telefone a cada 10 min.
      if (!(await allow(`otpv:${session.phone}`, 8, 600))) {
        return await blocked("rate_limit_otp_verify", "Muitas tentativas. Aguarde alguns minutos.");
      }
      const code = String(body.code || "").replace(/\D/g, "");
      const ok = await verifyAccessCode(supabase, session.phone, code);
      if (!ok) return json({ ok: false, error: "Código incorreto." });

      const until = new Date(Date.now() + OTP_SESSION_MIN * 60_000).toISOString();
      const { data: updated } = await supabase
        .from("live_member_sessions")
        .update({ otp_verified_until: until })
        .eq("id", session.id)
        .select()
        .single();

      return json(await buildState(updated));
    }


    if (action === "save_details") {
      const { order } = await loadOrder((await resolveCurrentEvent())?.id || null, session.phone, session.order_id || null);
      if (!order) {
        // Cadastro SEM pedido (cliente que entrou só para se cadastrar/sorteio):
        // `customer_registrations` exige `order_id`, então os dados dela vão
        // direto para o CRM unificado. Antes isso devolvia erro 400 e a cliente
        // via "Nenhum pedido para vincular os dados" ao salvar.
        const d0 = body.details || {};
        const clean = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max) || null;
        const fullName = clean(d0.full_name, 120);
        if ("full_name" in d0 && fullName && !isRealFullName(fullName)) {
          return json(
            { ok: false, error: "Informe seu nome completo (nome e sobrenome), sem @ e sem números." },
            400,
          );
        }
        const emailRaw = clean(d0.email, 160);
        if (emailRaw && !isUsableEmail(emailRaw)) {
          return json({ ok: false, error: "E-mail inválido. Use um e-mail real." }, 400);
        }

        await upsertUnified({
          phone: session.phone,
          name: fullName || session.name,
          cpf: String(d0.cpf ?? "").replace(/\D/g, "").slice(0, 11) || null,
          email: emailRaw,
        });

        const addr: Record<string, unknown> = {};
        const addrMap: [string, number][] = [
          ["cep", 8],
          ["address", 200],
          ["address_number", 20],
          ["complement", 120],
          ["neighborhood", 120],
          ["city", 120],
          ["state", 2],
        ];
        for (const [key, max] of addrMap) {
          if (!(key in d0)) continue;
          const v = key === "cep"
            ? String(d0[key] ?? "").replace(/\D/g, "").slice(0, 8) || null
            : clean(d0[key], max);
          if (v) addr[key] = key === "state" ? String(v).toUpperCase() : v;
        }
        if (Object.keys(addr).length) {
          const { error: addrErr } = await supabase
            .from("customers_unified")
            .update(addr)
            .eq("phone_suffix8", suffix8(session.phone));
          if (addrErr) console.error("[live-member-area] save_details CRM address", addrErr);
        }

        return json(await buildState(session, { skipHistory: true }));
      }


      const { data: reg } = await supabase
        .from("customer_registrations")
        .select("*")
        .eq("order_id", order.id)
        .maybeSingle();

      const otpUnlocked =
        !!session.otp_verified_until && new Date(session.otp_verified_until) > new Date();

      const d = body.details || {};
      const sanitize: Record<string, (v: unknown) => string | null> = {
        cpf: (v) => String(v || "").replace(/\D/g, "").slice(0, 11) || null,
        email: (v) => String(v || "").trim().slice(0, 160) || null,
        cep: (v) => String(v || "").replace(/\D/g, "").slice(0, 8) || null,
        address: (v) => String(v || "").slice(0, 200) || null,
        address_number: (v) => String(v || "").slice(0, 20) || null,
        complement: (v) => String(v || "").slice(0, 120) || null,
        neighborhood: (v) => String(v || "").slice(0, 120) || null,
        city: (v) => String(v || "").slice(0, 120) || null,
        state: (v) => String(v || "").slice(0, 2).toUpperCase() || null,
      };

      const changes: Record<string, unknown> = {};
      for (const [key, fn] of Object.entries(sanitize)) {
        if (!(key in d)) continue;
        changes[key] = fn((d as any)[key]);
      }

      // E-mail entra no `payer` do gateway: recusa lixo antes de gravar.
      if ("email" in changes && changes.email && !isUsableEmail(String(changes.email))) {
        return json({ ok: false, error: "E-mail inválido. Use um e-mail real para a cobrança." }, 400);
      }

      // Sem OTP a cliente só PREENCHE campos vazios (onboarding). Alterar um dado
      // SENSÍVEL já existente (CPF/e-mail) continua exigindo o código do WhatsApp.
      // Os campos de ENDEREÇO ficam livres: o rascunho automático já grava CEP/rua/
      // bairro/cidade enquanto ela digita, e bloquear a edição seguinte jogava a
      // cliente de volta para a etapa de endereço em loop.
      const OTP_PROTECTED = new Set(["cpf", "email"]);
      if (!otpUnlocked && reg) {
        for (const [key, value] of Object.entries(changes)) {
          if (!OTP_PROTECTED.has(key)) continue;
          const current = (reg as any)[key];
          if (current && String(current).trim() && String(current) !== String(value ?? "")) {
            return json({ ok: false, error: "otp_required" });
          }
        }
      }

      const payload: Record<string, unknown> = {
        order_id: order.id,
        whatsapp: session.phone,
        ...changes,
      };
      // Nome do pagador: só nome real (nome + sobrenome). NUNCA o @ do Instagram
      // da sessão — era o que subia o score de antifraude nos gateways.
      if ("full_name" in d) {
        const candidate = String(d.full_name || "").trim().slice(0, 120);
        if (!isRealFullName(candidate)) {
          return json(
            { ok: false, error: "Informe seu nome completo (nome e sobrenome), sem @ e sem números." },
            400,
          );
        }
        if (!isRealFullName(reg?.full_name) || otpUnlocked) payload.full_name = candidate;
      }


      if (reg?.id) {
        const { error: upErr } = await supabase
          .from("customer_registrations")
          .update(nonNullReg(payload))
          .eq("id", reg.id);
        if (upErr) {
          console.error("[live-member-area] save_details update", upErr);
          return json({ ok: false, error: `Erro ao salvar dados: ${upErr.message}` });
        }
      } else {
        const { error: insErr } = await supabase
          .from("customer_registrations")
          .insert(withRegDefaults(payload));
        if (insErr) {
          console.error("[live-member-area] save_details insert", insErr);
          return json({ ok: false, error: `Erro ao salvar dados: ${insErr.message}` });
        }
      }


      // Ponto 5 — enriquece o CRM unificado (em segundo plano, não trava a etapa)
      background(
        upsertUnified({
          phone: session.phone,
          name: (payload.full_name as string) || session.name,
          cpf: (payload.cpf as string) ?? null,
          email: (payload.email as string) ?? null,
        }),
      );

      return json(await buildState(session, { skipHistory: true }));
    }


    /**
     * Opções de envio da área de membros — as MESMAS do link de checkout:
     * usa a edge function `checkout-quote-freight` (regras de evento, frete fixo,
     * retirada e mototaxista só em Governador Valadares) e devolve o prazo.
     */
    async function shippingChoices(rawCep: string) {
      const cep = String(rawCep || "").replace(/\D/g, "").slice(0, 8);
      const event = await resolveCurrentEvent();
      const { order } = await loadOrder(event?.id || null, session.phone, session.order_id || null);
      const subtotal = order ? Math.max(0, orderSubtotal(order) - orderDiscount(order)) : 0;
      const itemsCount = (order?.products || []).reduce(
        (s: number, p: any) => s + Number(p.quantity || 1),
        0,
      );

      // A opção de entrega deve refletir exatamente o pedido/evento, e não o
      // menor preço bruto devolvido pela transportadora.
      let eventFixed = 0;
      let eventFreeAbove = 0;
      const shippingEventId = order?.event_id || event?.id || null;
      if (shippingEventId) {
        const { data: shippingEvent } = await supabase
          .from("events")
          .select("default_shipping_cost, free_shipping_threshold")
          .eq("id", shippingEventId)
          .maybeSingle();
        eventFixed = Number(shippingEvent?.default_shipping_cost || 0);
        eventFreeAbove = Number(shippingEvent?.free_shipping_threshold || 0);
      }
      const orderHasFreeShipping = order?.free_shipping === true;
      const eventThresholdReached = eventFreeAbove > 0 && subtotal >= eventFreeAbove;
      const forceFreeDelivery = orderHasFreeShipping || eventThresholdReached;

      let quotes: any[] = [];
      if (cep.length === 8) {
        try {
          const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/checkout-quote-freight`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
            },
            body: JSON.stringify({
              recipient_cep: cep,
              total_value: subtotal,
              items_count: itemsCount || 1,
              order_id: order?.id || null,
               event_id: shippingEventId,
               free_shipping: orderHasFreeShipping,
            }),
          });
          const j = await r.json().catch(() => null);
          if (r.ok && j?.success) quotes = j.quotes || [];
          else console.warn("[live-member-area] quote-freight falhou", r.status, JSON.stringify(j)?.slice(0, 300));
        } catch (e) {
          console.warn("[live-member-area] quote-freight erro", String((e as Error).message));
        }
      }

      const isGV = quotes.some((q) => q.type === "pickup" || q.type === "local");
      const eta = (days: number | null | undefined) =>
        days && days > 0 ? `Prazo de ${days} dia${days > 1 ? "s" : ""} úte${days > 1 ? "is" : "l"}` : null;

      const options: {
        id: string;
        label: string;
        description: string;
        cost: number;
        delivery_days: number | null;
      }[] = [];

      // 1) Envio para o endereço. Prioridade obrigatória:
      //    grátis no pedido > grátis por faixa do evento > fixo do evento > cotação.
      const deliveryQuotes = quotes.filter(
        (q) => !["pickup", "local"].includes(q.type),
      );
      if (deliveryQuotes.length) {
        const eventQuote = deliveryQuotes.find((q) => ["event_free", "event_fixed"].includes(q.type));
        const best = eventQuote || deliveryQuotes.reduce((a, c) => (Number(c.price) < Number(a.price) ? c : a));
        const days = best.delivery_days ?? null;
        const cost = forceFreeDelivery
          ? 0
          : eventFixed > 0
            ? eventFixed
            : Math.max(0, Number(best.price) || 0);
        options.push({
          id: "delivery",
          label: "Envio para o meu endereço",
          description:
            cost > 0
              ? [best.carrier, eta(days)].filter(Boolean).join(" · ")
              : ["Frete grátis nesta compra", eta(days)].filter(Boolean).join(" · "),
          cost: Math.round(cost * 100) / 100,
          delivery_days: days,
        });
      } else {
        // Fallback seguro quando a transportadora não responde.
        const cost = forceFreeDelivery ? 0 : eventFixed;
        options.push({
          id: "delivery",
          label: "Envio para o meu endereço",
          description: cost > 0 ? "Transportadora / Correios" : "Frete grátis nesta compra",
          cost,
          delivery_days: null,
        });
      }

      // 2) Retirada e mototaxista (somente Governador Valadares).
      const pickup = quotes.find((q) => q.type === "pickup");
      if (pickup) {
        options.push({
          id: "pickup",
          label: "Retirada na loja",
          description: "Você retira na loja em Governador Valadares",
          cost: 0,
          delivery_days: 0,
        });
      }
      const moto = quotes.find((q) => q.type === "local");
      if (moto) {
        options.push({
          id: "mototaxi",
          label: "Entrega por mototaxista",
          description: "Somente Governador Valadares — entrega no mesmo dia",
          cost: Math.round(Number(moto.price) * 100) / 100,
          delivery_days: 0,
        });
      }

      return { isGV, options };
    }

    if (action === "shipping_options") {
      const r = await shippingChoices(String(body.cep || ""));
      // Guarda a cotação na sessão: a escolha seguinte não precisa cotar de novo
      // (a cotação com transportadora é o que deixava a etapa lenta).
      background(
        supabase
          .from("live_member_sessions")
          .update({
            shipping_quote: {
              cep: String(body.cep || "").replace(/\D/g, "").slice(0, 8),
              options: r.options,
              at: new Date().toISOString(),
            },
          })
          .eq("id", session.id) as unknown as Promise<unknown>,
      );
      return json({ ok: true, ...r });
    }

    if (action === "set_shipping") {
      const event = await resolveCurrentEvent();
      const { order } = await loadOrder(event?.id || null, session.phone, session.order_id || null);
      if (!order) {
        await logFriction("pedido_nao_localizado", "Cliente tentou escolher o envio sem pedido vinculado ao telefone informado");
        return json({ ok: false, error: "Nenhum pedido encontrado" });
      }
      if (order.is_paid) return json({ ok: false, error: "Pedido já pago" });

      const cepDigits = String(body.cep || "").replace(/\D/g, "").slice(0, 8);
      const cached = (session as any).shipping_quote;
      const cacheFresh =
        order.free_shipping !== true && // cotação antiga pode ser de antes do frete grátis
        cached?.cep === cepDigits &&
        Array.isArray(cached?.options) &&
        Date.now() - new Date(cached.at || 0).getTime() < 15 * 60_000;

      const options = cacheFresh
        ? (cached.options as any[])
        : (await shippingChoices(cepDigits)).options;
      const chosen = options.find((o: any) => o.id === String(body.method || ""));
      if (!chosen) return json({ ok: false, error: "Forma de envio indisponível" });
      // Frete grátis marcado pela equipe vale sempre para o envio ao endereço.
      if (order.free_shipping === true && chosen.id === "delivery") chosen.cost = 0;

      const { error: upErr } = await supabase
        .from("orders")
        .update({
          shipping_cost: chosen.cost,
          free_shipping: chosen.cost === 0,
          shipping_info: {
            source: "member_area",
            method: chosen.id,
            carrier: chosen.label,
            description: chosen.description,
            price: chosen.cost,
            delivery_days: chosen.delivery_days,
            cep: cepDigits,
            applied_at: new Date().toISOString(),
          },
        })
        .eq("id", order.id);

      if (upErr) {
        console.error("[live-member-area] set_shipping update", upErr);
        return json({ ok: false, error: `Erro ao salvar envio: ${upErr.message}` });
      }

      return json(await buildState(session, { skipHistory: true }));
    }



    return json({ ok: false, error: "unknown_action" }, 400);

  } catch (e) {
    console.error("[live-member-area]", e);
    await logFriction("erro_inesperado", String((e as Error)?.message || e));
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
}));
