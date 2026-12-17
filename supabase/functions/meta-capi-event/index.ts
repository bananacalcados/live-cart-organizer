import { withAccessLog } from "../_shared/withAccessLog.ts";
// Meta Conversions API — Generic event dispatcher
// Sends standard events (InitiateCheckout, AddPaymentInfo, AddShippingInfo, Purchase, Lead, etc.)
// to the ONLINE Meta Pixel via server-side API.
//
// Required env:
//   - VITE_META_PIXEL_ID                  (Online pixel id, e.g. 722468550447865)
//   - META_CAPI_ACCESS_TOKEN              (Pixel system user token, preferred)
//     fallback: META_PAGE_ACCESS_TOKEN
//   - META_TEST_EVENT_CODE (optional)     (for Meta Events Manager test mode)
//
// All PII is hashed SHA-256 (lowercased, trimmed). fbc/fbp/UA/IP are sent in plain text.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { selfserviceAdvertisingRefused } from "../_shared/selfservice-advertising.ts";
import { grantSelfserviceCashback } from "../_shared/selfservice-cashback.ts";
import { offerHoldActive } from "../_shared/size-offer-pix.ts";
import { normalizeMetaPhone } from "../_shared/meta-phone.ts";
import { getMetaAttribution } from "../_shared/meta-attribution-memory.ts";
import {
  resolveCrmIdentity,
  getMetaAttributionForPhones,
  normalizeBirthDate,
  normalizeGender,
} from "../_shared/crm-identity.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-internal-secret",
};

// ============ Hashing & normalization helpers ============
async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function normalizePhone(raw: string): string {
  // Padrão único do projeto: E.164 BR com DDI 55 e 9º dígito garantido.
  return normalizeMetaPhone(raw);
}
function normalizeEmail(raw: string): string {
  return (raw || "").trim().toLowerCase();
}
function normalizeName(raw: string): string {
  return stripAccents((raw || "").trim().toLowerCase());
}
function normalizeCity(raw: string): string {
  return stripAccents((raw || "").toLowerCase()).replace(/[^a-z0-9]/g, "");
}
function normalizeState(raw: string): string {
  return stripAccents((raw || "").trim().toLowerCase()).replace(/[^a-z]/g, "");
}
function normalizeCountry(raw: string): string {
  const c = (raw || "br").trim().toLowerCase();
  return c.length === 2 ? c : "br";
}
function normalizeZip(raw: string): string {
  return (raw || "").replace(/[^0-9]/g, "");
}
async function hashIfPresent(raw: string | null | undefined): Promise<string | undefined> {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return await sha256Hex(trimmed);
}
function splitName(full: string | null | undefined): { first?: string; last?: string } {
  if (!full) return {};
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { first: parts[0] };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}
function extractClientIp(req: Request): string | undefined {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const xreal = req.headers.get("x-real-ip");
  if (xreal) return xreal.trim();
  return undefined;
}

// Meta standard events we explicitly support
const STANDARD_EVENTS = new Set([
  "InitiateCheckout",
  "AddPaymentInfo",
  "AddShippingInfo",
  "Purchase",
  "Lead",
  "CompleteRegistration",
  "AddToCart",
  "ViewContent",
  "Search",
  "Contact",
]);

Deno.serve(withAccessLog("meta-capi-event", async (req) => {
  let failBody: any = null;
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    failBody = body;
    const {
      event_name,
      event_id: eventIdFromClient,
      order_id,
      value,
      currency = "BRL",
      content_ids,
      content_type,
      num_items,
      // PII (raw — will be hashed)
      phone,
      email,
      full_name,
      cpf, // optional external_id
      instagram, // opcional: @ do Instagram (etapa 5 — identidade unificada)

      city,
      state,
      zip,
      country,
      // Browser cookies / client signals (raw — sent as-is)
      fbc,
      fbp,
      client_user_agent,
      client_ip_address,
      // true quando a chamada vem de um trigger/edge function (não do navegador):
      // nesse caso os headers da request são do servidor e NÃO devem virar sinais do cliente.
      from_server,
      // Meta config
      action_source: actionSourceFromClient,
      event_source_url,
      test_event_code: testCodeFromClient,
    } = body || {};

    if (!event_name || typeof event_name !== "string") {
      return new Response(
        JSON.stringify({ error: "event_name is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Purchase REQUIRES value
    if (event_name === "Purchase" && (!value || Number(value) <= 0)) {
      return new Response(
        JSON.stringify({ error: "Purchase requires a positive value" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const PIXEL_ID = Deno.env.get("VITE_META_PIXEL_ID");
    const TOKEN =
      Deno.env.get("META_CAPI_ACCESS_TOKEN") ??
      Deno.env.get("META_PAGE_ACCESS_TOKEN");
    const TEST_CODE =
      (typeof testCodeFromClient === "string" && testCodeFromClient.trim())
        ? testCodeFromClient.trim()
        : Deno.env.get("META_TEST_EVENT_CODE");

    if (!PIXEL_ID || !TOKEN) {
      return new Response(
        JSON.stringify({ ok: false, skipped: true, reason: "missing pixel id or access token" }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // ============ Optional enrichment from CRM (best-effort, only when phone is present) ============
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    let selfservice = false;
    let selfserviceOrdinary = false;
    let selfserviceOrder: any = null;
    let selfserviceCashbackError: string | null = null;
    let selfserviceSplitValue: number | null = null;
    let selfserviceSignalsSource: string | null = null;
    if (order_id) {
      const { data: linked, error: linkedError } = await supabase.from("orders").select("id,event_id,customer_id,is_paid,paid_externally,paid_at,selfservice_cashback_receipt,size_offer_hold,events(operation_mode,capi_advanced_matching)").eq("id", order_id).maybeSingle();
      if (linkedError) throw linkedError;
      // Ofertas por tamanho: pedido "pago após lote esgotado" ainda sem decisão da equipe não é compra para a Meta.
      // Quando a equipe libera, o próprio banco reenvia este mesmo evento.
      if (event_name === "Purchase" && offerHoldActive((linked as any)?.size_offer_hold)) {
        return new Response(JSON.stringify({ ok: true, skipped: true, reason: "size_offer_hold" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      selfserviceOrder = linked;
      selfservice = linked?.events?.operation_mode === "whatsapp_autoatendimento";
      if (selfservice) {
        // Base legal validada pelo controlador: matching avançado (dados hasheados) é o padrão.
        // O flag capi_advanced_matching do evento desliga o matching; a recusa registrada
        // pela cliente bloqueia o envio por completo.
        const { data: registration } = await supabase.from("customer_registrations").select("selfservice_advertising_consent_id").eq("order_id", order_id).maybeSingle();
        if (await selfserviceAdvertisingRefused(supabase, registration?.selfservice_advertising_consent_id)) {
          return new Response(JSON.stringify({ ok: true, skipped: true, reason: "advertising_refused" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        selfserviceOrdinary = (linked?.events as any)?.capi_advanced_matching === false;
        if (event_name === "Purchase" && !(linked.is_paid || linked.paid_externally)) return new Response(JSON.stringify({ error: "purchase_not_paid" }), { status: 409, headers: corsHeaders });
        if (event_name === "Purchase" && !linked.selfservice_cashback_receipt) {
          // Cashback não verificado NÃO bloqueia a compra na Meta (ex.: Appmax não informa horário de aprovação).
          try {
            await grantSelfserviceCashback(supabase, order_id);
            const { data: refreshed } = await supabase.from("orders").select("selfservice_cashback_receipt").eq("id", order_id).maybeSingle();
            selfserviceOrder.selfservice_cashback_receipt = refreshed?.selfservice_cashback_receipt;
          } catch (e) {
            selfserviceCashbackError = e instanceof Error ? e.message : String(e);
            console.warn("[meta-capi-event] cashback pendente, Purchase segue:", selfserviceCashbackError);
          }
        }
        if (event_name === "Purchase" && !selfserviceOrder?.selfservice_cashback_receipt?.amount_paid) {
          // Divisão de pagamento (ex.: VPS): conta só as partes aprovadas em dinheiro/cartão.
          const { data: parts } = await supabase.from("payment_splits").select("method,status,charge_amount").eq("order_id", order_id).limit(20);
          const paidParts = (parts || []).filter((p: any) => p.status === "approved" && p.method !== "vps");
          if (paidParts.length) selfserviceSplitValue = paidParts.reduce((s: number, p: any) => s + Number(p.charge_amount || 0), 0);
        }
      }
    }

    let _email = email as string | undefined;
    let _fullName = full_name as string | undefined;
    let _city = city as string | undefined;
    let _state = state as string | undefined;
    let _zip = zip as string | undefined;
    let _phone = phone as string | undefined;
    let _cpf = cpf as string | undefined;
    let _clientUaStored: string | undefined;
    let _clientIpStored: string | undefined;
    let _sourceUrlStored: string | undefined;
    let _fbp = fbp as string | undefined;
    let _fbc = fbc as string | undefined;

    if (selfservice) { _email = _fullName = _city = _state = _zip = _phone = _cpf = _fbp = _fbc = undefined; }
    // If order_id is provided, enrich PII from customer_registrations (gold source for checkout)
    if (order_id) {
      try {
        const { data: cr } = await supabase
          .from("customer_registrations")
          .select("full_name, email, whatsapp, city, state, cep, cpf, fbp, fbc, client_user_agent, client_ip, event_source_url")
          .eq("order_id", order_id)
          .maybeSingle();
        if (cr) {
          _phone = _phone ?? (cr.whatsapp as string | undefined) ?? undefined;
          _email = _email ?? (cr.email as string | undefined) ?? undefined;
          _fullName = _fullName ?? (cr.full_name as string | undefined) ?? undefined;
          _city = _city ?? (cr.city as string | undefined) ?? undefined;
          _state = _state ?? (cr.state as string | undefined) ?? undefined;
          _zip = _zip ?? (cr.cep as string | undefined) ?? undefined;
          _cpf = _cpf ?? (cr.cpf as string | undefined) ?? undefined;
          _fbp = _fbp ?? (cr.fbp as string | undefined) ?? undefined;
          _fbc = _fbc ?? (cr.fbc as string | undefined) ?? undefined;
          _clientUaStored = (cr.client_user_agent as string | undefined) ?? undefined;
          _clientIpStored = (cr.client_ip as string | undefined) ?? undefined;
          _sourceUrlStored = (cr.event_source_url as string | undefined) ?? undefined;
        }
      } catch (e) {
        console.warn("[meta-capi-event] order enrichment failed:", e);
      }
    }

    // Autoatendimento: sinais capturados na primeira página (/pedido/<slug>) completam o que a ficha não tem.
    // Só acesso exato do pedido; se não houver, o acesso único do MESMO evento pelo telefone da ficha.
    if (selfservice && order_id && (!_fbc || !_fbp || !_clientIpStored || !_clientUaStored)) {
      try {
        let { data: accs } = await supabase.from("live_selfservice_accesses")
          .select("advertising_signals").contains("order_ids", [order_id]).not("advertising_signals", "is", null)
          .order("updated_at", { ascending: false }).limit(1);
        let source = "access_order";
        if (!accs?.length && _phone && selfserviceOrder?.event_id) {
          const key = normalizePhone(_phone).slice(-10);
          if (key.length === 10) {
            const { data: byPhone } = await supabase.from("live_selfservice_accesses")
              .select("advertising_signals").eq("event_id", selfserviceOrder.event_id)
              .or(`confirmed_phone_key.eq.${key},phone_key.eq.${key}`).not("advertising_signals", "is", null).limit(2);
            if (byPhone?.length === 1) { accs = byPhone; source = "access_phone"; }
          }
        }
        const sig: any = accs?.[0]?.advertising_signals;
        if (sig) {
          _fbc = _fbc || sig.fbc || undefined;
          _fbp = _fbp || sig.fbp || undefined;
          _clientIpStored = _clientIpStored || sig.client_ip || undefined;
          _clientUaStored = _clientUaStored || sig.client_user_agent || undefined;
          _sourceUrlStored = _sourceUrlStored || sig.event_source_url || undefined;
          selfserviceSignalsSource = source;
        }
      } catch (e) {
        console.warn("[meta-capi-event] access signals lookup failed:", e);
      }
    }

    // ---- Ponto 1: dados dos produtos do pedido (content_ids / contents / num_items) ----
    // Sem isso a Meta recebe a compra "vazia" e a qualidade do match cai.
    let _contentIds: string[] | undefined =
      Array.isArray(content_ids) && content_ids.length > 0 ? content_ids.map(String) : undefined;
    let _contents: Array<Record<string, unknown>> | undefined;
    let _numItems: number | undefined = typeof num_items === "number" ? num_items : undefined;

    if (order_id && (!_contentIds || _numItems === undefined)) {
      try {
        const { data: ord } = await supabase
          .from("orders")
          .select("products")
          .eq("id", order_id)
          .maybeSingle();
        const products = Array.isArray(ord?.products) ? (ord.products as Array<Record<string, unknown>>) : [];
        if (products.length > 0) {
          const items = products.map((p) => {
            const id = String(p.sku ?? p.shopifyId ?? p.id ?? "").trim() || "sem-sku";
            const qty = Number(p.quantity ?? 1) || 1;
            const price = Number(p.price ?? 0) || 0;
            return { id, quantity: qty, item_price: price, title: String(p.title ?? "") };
          });
          if (!_contentIds) _contentIds = items.map((i) => i.id);
          _contents = items.map((i) => ({
            id: i.id,
            quantity: i.quantity,
            item_price: i.item_price,
            ...(i.title ? { title: i.title } : {}),
          }));
          if (_numItems === undefined) {
            _numItems = items.reduce((sum, i) => sum + i.quantity, 0);
          }
        }
      } catch (e) {
        console.warn("[meta-capi-event] product enrichment failed:", e);
      }
    }

    const phoneDigits = _phone ? normalizePhone(_phone) : "";
    const phoneSuffix = phoneDigits.slice(-8);

    // ---- Ponto 2: IP / User-Agent — fallback pelo telefone quando o pedido não tem cadastro próprio ----
    if (!selfservice && phoneSuffix && (!_clientIpStored || !_clientUaStored)) {
      try {
        const { data: cri } = await supabase
          .from("customer_registrations")
          .select("client_ip, client_user_agent, event_source_url")
          .ilike("whatsapp", `%${phoneSuffix}`)
          .not("client_ip", "is", null)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (cri) {
          _clientIpStored = _clientIpStored ?? (cri.client_ip as string | undefined) ?? undefined;
          _clientUaStored = _clientUaStored ?? (cri.client_user_agent as string | undefined) ?? undefined;
          _sourceUrlStored = _sourceUrlStored ?? (cri.event_source_url as string | undefined) ?? undefined;
        }
      } catch (e) {
        console.warn("[meta-capi-event] ip/ua fallback failed:", e);
      }
    }


    // Fallback enrichment via phone suffix if still missing
    if (!selfservice && phoneSuffix && (!_email || !_fullName || !_city || !_state)) {
      try {
        const { data: zc } = await supabase
          .from("crm_customers_v")
          .select("first_name, last_name, email, city, state")
          .or(`phone.ilike.%${phoneSuffix}`)
          .limit(1)
          .maybeSingle();
        if (zc) {
          _email = _email ?? (zc.email as string | undefined) ?? undefined;
          if (!_fullName) {
            const composed = [zc.first_name, zc.last_name].filter(Boolean).join(" ").trim();
            if (composed) _fullName = composed;
          }
          _city = _city ?? (zc.city as string | undefined) ?? undefined;
          _state = _state ?? (zc.state as string | undefined) ?? undefined;
        }
      } catch (e) {
        console.warn("[meta-capi-event] phone enrichment failed:", e);
      }
    }

    // ============ Etapa 5: identidade unificada no CRM ============
    // Resolve a pessoa por telefone / CPF / e-mail / Instagram para (a) completar
    // PII faltante e (b) permitir buscar a memória de atribuição em TODOS os
    // telefones já usados por ela.
    let _birthDate: string | undefined;
    let _gender: string | undefined;
    let _customerRef: string | undefined;
    const identity = selfservice ? null : await resolveCrmIdentity(supabase, {
      phone: phoneDigits || _phone,
      email: _email,
      cpf: _cpf,
      instagram: (instagram as string | undefined) ?? undefined,
    });
    if (identity) {
      _email = _email ?? identity.email ?? undefined;
      _fullName = _fullName ?? identity.name ?? undefined;
      _city = _city ?? identity.city ?? undefined;
      _state = _state ?? identity.state ?? undefined;
      _zip = _zip ?? identity.cep ?? undefined;
      _cpf = _cpf ?? identity.cpf ?? undefined;
      _birthDate = identity.birth_date ?? undefined;
      _gender = identity.gender ?? undefined;
      _customerRef = identity.customer_code ?? identity.customer_id ?? undefined;
    }

    // ============ Etapa 4 + 5: memória de atribuição (90 dias, multi-telefone) ============
    // Quando o evento não traz fbc/fbp (link de live, checkout compartilhado no
    // WhatsApp, conversão dias depois do clique), recupera os sinais gravados
    // para qualquer telefone conhecido da cliente.
    let _attrOrigin: string | null = null;
    let _attrMatchedPhone: string | null = null;
    if (!selfservice && (!_fbc || !_fbp)) {
      try {
        const candidates = identity?.phones?.length ? identity.phones : (phoneDigits ? [phoneDigits] : []);
        const stored = await getMetaAttributionForPhones(supabase, candidates);
        if (stored) {
          if (!_fbc && stored.fbc) _fbc = stored.fbc;
          if (!_fbp && stored.fbp) _fbp = stored.fbp;
          _attrOrigin = stored.origin;
          _attrMatchedPhone = stored.matched_phone;
        } else if (phoneDigits) {
          const legacy = await getMetaAttribution(supabase, phoneDigits);
          if (legacy) {
            if (!_fbc && legacy.fbc) _fbc = legacy.fbc;
            if (!_fbp && legacy.fbp) _fbp = legacy.fbp;
            _attrOrigin = legacy.origin;
            _attrMatchedPhone = phoneDigits;
          }
        }
      } catch (e) {
        console.warn("[meta-capi-event] attribution memory lookup failed:", e);
      }
    }



    // Sem aceite explícito: só clique no anúncio, IP, navegador e valor — nada de dado pessoal.
    if (selfserviceOrdinary) { _email = _fullName = _city = _state = _zip = _cpf = _birthDate = _gender = _customerRef = undefined; }
    // ============ Build hashed user_data ============
    const ph = phoneDigits && !selfserviceOrdinary ? await sha256Hex(phoneDigits) : undefined;
    const em = _email ? await hashIfPresent(normalizeEmail(_email)) : undefined;

    const { first: firstRaw, last: lastRaw } = splitName(_fullName);
    const fn = firstRaw ? await hashIfPresent(normalizeName(firstRaw)) : undefined;
    const ln = lastRaw ? await hashIfPresent(normalizeName(lastRaw)) : undefined;

    const ct = _city ? await hashIfPresent(normalizeCity(_city)) : undefined;
    const st = _state ? await hashIfPresent(normalizeState(_state)) : undefined;
    const zp = _zip ? await hashIfPresent(normalizeZip(_zip)) : undefined;
    const co = await hashIfPresent(normalizeCountry(country || "BR"));

    // Optional external_id: CPF (mais forte) ou o código do cliente no CRM
    let externalId: string | undefined;
    if (!selfservice && _cpf) {
      const cpfDigits = (_cpf as string).replace(/\D/g, "");
      if (cpfDigits.length >= 11) externalId = await sha256Hex(cpfDigits);
    }
    if (selfservice && !selfserviceOrdinary && order_id) {
      // external_id = identificador do cliente no CRM (código BC-XXXXXX ou id); fallback: pedido.
      let custRef: string | undefined;
      if (selfserviceOrder?.customer_id) {
        const { data: cu } = await supabase.from("customers_unified").select("id, customer_code").eq("id", selfserviceOrder.customer_id).maybeSingle();
        custRef = (cu?.customer_code as string | undefined) || (cu?.id as string | undefined);
      }
      externalId = await sha256Hex(String(custRef || `selfservice_order_${order_id}`).trim().toLowerCase());
    }
    if (!externalId && _customerRef) {
      externalId = await sha256Hex(String(_customerRef).trim().toLowerCase());
    }

    // Etapa 5: nascimento e gênero vindos do CRM
    const db = await hashIfPresent(normalizeBirthDate(_birthDate));
    const ge = await hashIfPresent(normalizeGender(_gender));

    // Sinais do navegador: prioridade para o que veio do cliente, depois o que foi
    // persistido no checkout. Só cai nos headers da request quando a chamada é do
    // próprio navegador — em chamadas server-side (trigger/edge) os headers são do
    // servidor e poluiriam o match da Meta.
    const isServerCall = from_server === true;
    const clientIp = (selfservice ? undefined : client_ip_address) || _clientIpStored ||
      (isServerCall ? undefined : extractClientIp(req));
    const clientUa = (selfservice ? undefined : client_user_agent) || _clientUaStored ||
      (isServerCall ? undefined : (req.headers.get("user-agent") || undefined));

    const userData: Record<string, unknown> = {
      ph: ph ? [ph] : undefined,
      em: em ? [em] : undefined,
      fn: fn ? [fn] : undefined,
      ln: ln ? [ln] : undefined,
      ct: ct ? [ct] : undefined,
      st: st ? [st] : undefined,
      zp: zp ? [zp] : undefined,
      db: db ? [db] : undefined,
      ge: ge ? [ge] : undefined,
      country: co ? [co] : undefined,
      external_id: externalId ? [externalId] : undefined,
      fbc: _fbc || undefined,
      fbp: _fbp || undefined,
      client_user_agent: clientUa,
      client_ip_address: clientIp,
    };

    Object.keys(userData).forEach((k) => userData[k] === undefined && delete userData[k]);

    // event_id: prefer client-provided (browser dedupe). Otherwise build deterministic for Purchase.
    const eventId =
      (selfservice && event_name === "Purchase" ? `purchase_order_${order_id}` : eventIdFromClient) ||
      (event_name === "Purchase" && order_id
        ? `purchase_order_${order_id}`
        : `${event_name.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

    const eventTime = selfservice && event_name === "Purchase" ? Math.floor(Date.parse(selfserviceOrder.selfservice_cashback_receipt?.paid_at || selfserviceOrder.paid_at) / 1000) : Math.floor(Date.now() / 1000);
    if (!Number.isFinite(eventTime)) throw new Error("Horário do pagamento indisponível");
    const actionSource = (actionSourceFromClient as string) || "website";

    const customData: Record<string, unknown> = {
      currency,
    };
    if (value !== undefined && value !== null) customData.value = Number(selfservice && (selfserviceOrder?.selfservice_cashback_receipt?.amount_paid || selfserviceSplitValue) || value);
    if (_contentIds && _contentIds.length > 0) {
      customData.content_ids = _contentIds;
      customData.content_type = content_type || "product";
    }
    if (_contents && _contents.length > 0) customData.contents = _contents;
    if (typeof _numItems === "number") customData.num_items = _numItems;
    if (order_id) customData.order_id = String(order_id);


    const eventData: Record<string, unknown> = {
      event_name,
      event_time: eventTime,
      event_id: eventId,
      action_source: actionSource,
      user_data: userData,
      custom_data: customData,
    };
    const sourceUrl = (selfservice ? undefined : event_source_url) || _sourceUrlStored;
    if (sourceUrl) eventData.event_source_url = sourceUrl;

    const payload: Record<string, unknown> = { data: [eventData], partner_agent: "lovable" };
    if (TEST_CODE) (payload as any).test_event_code = TEST_CODE;

    // Pre-log: insert pending row for Purchase events tied to an order_id (idempotent)
    const shouldLog = event_name === "Purchase" && !!order_id;
    if (shouldLog) {
      try {
        await supabase.from("meta_capi_purchase_log").upsert({
          order_id: String(order_id),
          event_name: "Purchase",
          event_id: eventId,
          pixel_id: PIXEL_ID,
          test_event_code: TEST_CODE || null,
          status: "pending",
          payload_summary: {
            value: Number(customData.value ?? value),
            currency,
            num_items: typeof _numItems === "number" ? _numItems : null,
            content_ids: _contentIds ?? null,

            enriched: {
              has_phone: !!ph, has_email: !!em, has_name: !!fn,
              has_city: !!ct, has_state: !!st, has_zip: !!zp,
              has_external_id: !!externalId, has_fbc: !!_fbc, has_fbp: !!_fbp,
              has_ip: !!clientIp,
              attribution_origin: _attrOrigin,
              selfservice_signals: selfserviceSignalsSource,
            },
            selfservice_cashback_error: selfserviceCashbackError,
            action_source: actionSource,
          },
        }, { onConflict: "order_id,event_name" });
      } catch (e) {
        console.warn("[meta-capi-event] pre-log failed:", e);
      }
    }

    const url = `https://graph.facebook.com/v21.0/${PIXEL_ID}/events?access_token=${encodeURIComponent(TOKEN)}`;

    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const respJson = await resp.json().catch(() => ({}));

    // Post-log: update result for Purchase events
    if (shouldLog) {
      try {
        await supabase
          .from("meta_capi_purchase_log")
          .update({
            status: resp.ok ? "sent" : "error",
            http_status: resp.status,
            meta_response: respJson,
            error_message: resp.ok ? null : (respJson?.error?.message || `HTTP ${resp.status}`),
            sent_at: new Date().toISOString(),
          })
          .eq("order_id", String(order_id))
          .eq("event_name", "Purchase");
      } catch (e) {
        console.warn("[meta-capi-event] post-log failed:", e);
      }
    }

    // Best-effort: persist Purchase send timestamp on the order
    if (event_name === "Purchase" && order_id && resp.ok) {
      try {
        await supabase
          .from("orders")
          .update({ meta_capi_purchase_sent_at: new Date().toISOString() })
          .eq("id", order_id);
      } catch (e) {
        console.warn("[meta-capi-event] failed to mark order as sent:", e);
      }
    }


    return new Response(
      JSON.stringify({
        ok: resp.ok,
        status: resp.status,
        event_name,
        event_id: eventId,
        standard_event: STANDARD_EVENTS.has(event_name),
        test_event_code_applied: !!TEST_CODE,
        enriched: {
          has_phone: !!ph,
          has_email: !!em,
          has_name: !!fn,
          has_city: !!ct,
          has_state: !!st,
          has_zip: !!zp,
          has_external_id: !!externalId,
          has_fbc: !!_fbc,
          has_fbp: !!_fbp,
          has_ip: !!clientIp,
          attribution_origin: _attrOrigin,
        },
        meta_response: respJson,
      }),
      {
        status: resp.ok ? 200 : 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[meta-capi-event] error:", message);
    // Purchase que falhou antes do envio também fica registrado (antes sumia sem log).
    try {
      if (failBody?.event_name === "Purchase" && failBody?.order_id) {
        const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
        const { data: existing } = await sb.from("meta_capi_purchase_log").select("status").eq("order_id", String(failBody.order_id)).eq("event_name", "Purchase").maybeSingle();
        if (existing?.status !== "sent") {
          await sb.from("meta_capi_purchase_log").upsert({ order_id: String(failBody.order_id), event_name: "Purchase", event_id: `purchase_order_${failBody.order_id}`, pixel_id: Deno.env.get("VITE_META_PIXEL_ID") || null, status: "error", error_message: message.slice(0, 500), sent_at: new Date().toISOString() }, { onConflict: "order_id,event_name" });
        }
      }
    } catch (_) { /* best-effort */ }
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}));
