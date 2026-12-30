import { withAccessLog } from "../_shared/withAccessLog.ts";
import { guardPurchaseRequest } from '../_shared/purchase-ban.ts';
// Public checkout proxy — runs all anonymous checkout DB operations server-side
// with the service_role key, so the underlying tables (pos_sales, pos_sale_items,
// pos_customers, pos_checkout_attempts) no longer need public/anon access.
//
// The saleId / orderId UUID in the checkout URL acts as the capability token,
// exactly like before — but now the table privileges are locked down and every
// write is field-whitelisted and validated here.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { saveMetaAttribution } from "../_shared/meta-attribution-memory.ts";
import { checkoutCustomerFromSale, checkoutCustomerSalePatch, loadPosSaleProgression, posSaleTotalWithShipping } from "../_shared/pos-checkout-customer.ts";

const ALLOWED_ORIGINS = [
  "https://www.bananacalcados.com.br",
  "https://bananacalcados.com.br",
  "https://live-cart-organizer.lovable.app",
  "https://checkout.bananacalcados.com.br",
  "https://tqxhcyuxgqbzqwoidpie.supabase.co",
];

function getCorsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "";
  const allow = ALLOWED_ORIGINS.includes(origin)
    ? origin
    // Allow Lovable preview/sandbox subdomains
    : /\.lovable\.(app|dev)$/.test((() => { try { return new URL(origin).hostname; } catch { return ""; } })())
      ? origin
      : "*";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");

// Whitelisted fields the public checkout may write to pos_sales
const SALE_PATCH_KEYS = new Set([
  "customer_name",
  "customer_phone",
  "customer_id",
  "checkout_step",
  "payment_details",
  "shipping_address",
]);

const ATTEMPT_KEYS = new Set([
  "sale_id",
  "store_id",
  "payment_method",
  "status",
  "error_message",
  "amount",
  "customer_name",
  "customer_phone",
  "customer_email",
  "gateway",
  "transaction_id",
  "metadata",
]);

const CUSTOMER_KEYS = new Set([
  "name",
  "cpf",
  "email",
  "whatsapp",
  "address",
  "address_number",
  "complement",
  "neighborhood",
  "city",
  "state",
  "cep",
]);

// Whitelisted fields the public checkout may write to the legacy `orders` table
const ORDER_PATCH_KEYS = new Set([
  "checkout_started_at",
  "eligible_for_prize",
  "notes",
  "shipping_cost",
  "free_shipping",
  "shipping_info",
  "cart_link",
]);

const ORDER_CREATE_KEYS = new Set([
  "customer_id",
  "products",
  "stage",
  "free_shipping",
  "shipping_cost",
  "checkout_started_at",
  "notes",
]);

// Whitelisted fields for customer_registrations (checkout PII)
const REGISTRATION_KEYS = new Set([
  "order_id",
  "customer_id",
  "full_name",
  "cpf",
  "email",
  "whatsapp",
  "cep",
  "address",
  "address_number",
  "complement",
  "neighborhood",
  "city",
  "state",
  // Meta browser signals captured at checkout (for server-side CAPI match)
  "fbp",
  "fbc",
  "client_user_agent",
  "event_source_url",

]);

const LIVE_VIEWER_KEYS = new Set([
  "name",
  "is_online",
  "last_seen_at",
  "cart_items",
  "cart_value",
  "checkout_completed",
  "checkout_completed_at",
  "payment_platform",
  "payment_method",
  "messages_count",
]);

function pick(obj: Record<string, unknown>, allowed: Set<string>) {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj || {})) {
    if (allowed.has(k)) out[k] = obj[k];
  }
  return out;
}

serve(withAccessLog("checkout-public", async (req) => {
  const banDenied = await guardPurchaseRequest(req, 'checkout'); if (banDenied) return banDenied;
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    switch (action) {
      // ── Load a sale + store name + items (StoreCheckout / CatalogLeadPage) ──
      case "get_sale": {
        const { saleId, storeId } = body;
        if (!isUuid(saleId)) return json({ error: "invalid saleId" }, 400);

        let q = supabase.from("pos_sales").select("*").eq("id", saleId);
        if (isUuid(storeId)) q = q.eq("store_id", storeId);
        const { data: sale, error } = await q.maybeSingle();
        if (error) return json({ error: error.message }, 500);
        if (!sale) return json({ sale: null });

        let store_name = "Loja";
        if (sale.store_id) {
          const { data: store } = await supabase
            .from("pos_stores").select("name").eq("id", sale.store_id).maybeSingle();
          if (store?.name) store_name = store.name;
        }

        const { data: items } = await supabase
          .from("pos_sale_items").select("*").eq("sale_id", saleId);

        return json({ sale, store_name, items: items || [] });
      }

      // ── Lightweight status poll ──
      case "get_sale_status": {
        const { saleId } = body;
        if (!isUuid(saleId)) return json({ error: "invalid saleId" }, 400);
        const { data } = await supabase
          .from("pos_sales").select("status, payment_gateway").eq("id", saleId).maybeSingle();
        return json({ status: data?.status ?? null, payment_gateway: data?.payment_gateway ?? null });
      }

      // ── Progressive customer/address/step saves ──
      case "update_sale": {
        const { saleId, storeId, patch } = body;
        if (!isUuid(saleId)) return json({ error: "invalid saleId" }, 400);
        const clean = pick(patch || {}, SALE_PATCH_KEYS);
        if (Object.keys(clean).length === 0) return json({ error: "empty patch" }, 400);
        if (clean.customer_id !== undefined && clean.customer_id !== null && !isUuid(clean.customer_id)) {
          delete clean.customer_id;
        }
        // payment_details é MESCLADO (nunca sobrescrito): o checkout envia
        // patches parciais e não pode apagar frete grátis / dados da vendedora.
        if (clean.payment_details && typeof clean.payment_details === "object") {
          const { data: existing } = await supabase
            .from("pos_sales")
            .select("payment_details")
            .eq("id", saleId)
            .maybeSingle();
          const prev = (existing?.payment_details as Record<string, unknown> | null) || {};
          clean.payment_details = { ...prev, ...(clean.payment_details as Record<string, unknown>) };
        }
        // Fase 4: venda paga não muda; total/status nunca vêm do navegador.
        // A coluna real é `discount`; `discount_amount` não existe e fazia toda
        // gravação progressiva responder 404 antes de salvar os dados da cliente.
        const { data: cur, error: curError } = await loadPosSaleProgression(supabase, saleId);
        if (curError) return json({ error: curError.message }, 500);
        if (!cur) return json({ error: "not found" }, 404);
        if (["paid", "completed", "cancelled"].includes(String(cur.status))) return json({ error: "sale locked" }, 409);
        const shipChanged = clean.payment_details && (clean.payment_details as any).shipping_amount !== undefined
          && Number((clean.payment_details as any).shipping_amount) !== Number(((cur.payment_details || {}) as any).shipping_amount);
        if (shipChanged) {
          const { data: its, error: itemsError } = await supabase.from("pos_sale_items").select("unit_price, quantity").eq("sale_id", saleId);
          if (itemsError) return json({ error: itemsError.message }, 500);
          clean.total = posSaleTotalWithShipping(cur, its || [], (clean.payment_details as any).shipping_amount);
        }
        if (clean.payment_details && typeof clean.payment_details === "object") {
          const customer = checkoutCustomerFromSale({
            customer_name: clean.customer_name,
            customer_phone: clean.customer_phone,
            payment_details: clean.payment_details,
            shipping_address: clean.shipping_address,
          });
          Object.assign(clean, checkoutCustomerSalePatch(customer));
        }
        let q = supabase.from("pos_sales").update(clean).eq("id", saleId).not("status", "in", "(paid,completed,cancelled)");
        if (isUuid(storeId)) q = q.eq("store_id", storeId);
        const { error } = await q;
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      // ── Checkout attempt logging ──
      case "log_attempt": {
        const attempt = pick(body?.attempt || {}, ATTEMPT_KEYS);
        if (!isUuid(attempt.sale_id)) return json({ error: "invalid sale_id" }, 400);
        const { error } = await supabase.from("pos_checkout_attempts").insert(attempt);
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      case "get_attempt_status": {
        const { transactionId } = body;
        if (typeof transactionId !== "string" || transactionId.length === 0)
          return json({ error: "invalid transactionId" }, 400);
        const { data } = await supabase
          .from("pos_checkout_attempts")
          .select("status, error_message")
          .eq("transaction_id", transactionId)
          .maybeSingle();
        return json({ status: data?.status ?? null, error_message: data?.error_message ?? null });
      }

      // ── Customer prefill by CPF (safe subset only) ──
      case "lookup_customer_cpf": {
        // Fase 4: exige CPF + telefone da própria cliente; devolve só o necessário para preencher.
        const cpf = digits(body?.cpf);
        const phone = digits(body?.phone);
        if (cpf.length !== 11 || phone.length < 10) return json({ customer: null });
        const { data } = await supabase
          .from("pos_customers")
          .select("name, whatsapp, cep, address, address_number, complement, neighborhood, city, state")
          .eq("cpf", cpf)
          .limit(1);
        const c = data?.[0];
        if (!c || digits(c.whatsapp).slice(-8) !== phone.slice(-8)) return json({ customer: null });
        const { whatsapp: _w, ...min } = c as any;
        return json({ customer: { ...min, name: String(min.name || "").split(" ")[0] || null } });
      }

      // ── Upsert customer by CPF/phone (CustomerRegister) ──
      case "upsert_customer": {
        const customer = pick(body?.customer || {}, CUSTOMER_KEYS);
        customer.cpf = digits(customer.cpf) || null;
        customer.whatsapp = digits(customer.whatsapp) || null;
        customer.cep = digits(customer.cep) || null;

        let customerId: string | null = null;
        if (customer.cpf) {
          const { data } = await supabase
            .from("pos_customers").select("id").eq("cpf", customer.cpf).maybeSingle();
          if (data) customerId = data.id;
        }
        if (!customerId && customer.whatsapp) {
          const { data } = await supabase
            .from("pos_customers").select("id").eq("whatsapp", customer.whatsapp).maybeSingle();
          if (data) customerId = data.id;
        }
        if (customerId) {
          await supabase.from("pos_customers").update(customer).eq("id", customerId);
        } else {
          const { data } = await supabase
            .from("pos_customers").insert(customer).select("id").single();
          customerId = data?.id || null;
        }
        return json({ ok: true, customerId });
      }


      // ── Finalize a sale: upsert customer + mark sale completed ──
      case "complete_sale": {
        const { saleId } = body;
        if (!isUuid(saleId)) return json({ error: "invalid saleId" }, 400);
        const { data: sale } = await supabase
          .from("pos_sales")
          .select("payment_method, payment_details")
          .eq("id", saleId)
          .maybeSingle();
        const customer = pick(body?.customer || {}, CUSTOMER_KEYS);
        customer.cpf = digits(customer.cpf) || null;
        customer.whatsapp = digits(customer.whatsapp) || null;
        customer.cep = digits(customer.cep) || null;

        let customerId: string | null = null;
        if (customer.cpf) {
          const { data } = await supabase
            .from("pos_customers").select("id").eq("cpf", customer.cpf).maybeSingle();
          if (data) customerId = data.id;
        }
        if (!customerId && customer.whatsapp) {
          const { data } = await supabase
            .from("pos_customers").select("id").eq("whatsapp", customer.whatsapp).maybeSingle();
          if (data) customerId = data.id;
        }
        if (customerId) {
          await supabase.from("pos_customers").update(customer).eq("id", customerId);
        } else {
          const { data } = await supabase
            .from("pos_customers").insert(customer).select("id").single();
          customerId = data?.id || null;
        }

        const paymentDetails = (sale?.payment_details as Record<string, unknown> | null) || {};
        const rawMethod = String(paymentDetails.payment_method || "").toLowerCase();
        const installments = Number(paymentDetails.installments || 1);
        const paymentMethodLabel = sale?.payment_method || (
          rawMethod === "pix"
            ? "PIX"
            : rawMethod === "credit_card"
              ? (installments > 1 ? `Cartão de Crédito ${installments}x` : "Cartão de Crédito")
              : rawMethod === "debit_card"
                ? "Cartão de Débito"
                : null
        );

        // Fase 4: só conclui venda que o servidor já marcou como paga.
        await supabase.from("pos_sales")
          .update({ status: "completed", customer_id: customerId, ...(paymentMethodLabel ? { payment_method: paymentMethodLabel } : {}) })
          .eq("id", saleId).eq("status", "paid");

        return json({ ok: true, customerId });
      }

      // ── Pickup sale creation (CustomerRegister) ──
      case "create_pickup_sale": {
        const { storeId, sourceOrderId, customerName, customerPhone, subtotal, discount, total, notes, items } = body;
        if (!isUuid(storeId)) return json({ error: "invalid storeId" }, 400);
        if (!Array.isArray(items) || items.length === 0) return json({ error: "no items" }, 400);

        const { data: sale, error: saleError } = await supabase
          .from("pos_sales")
          .insert({
            store_id: storeId,
            subtotal: Number(subtotal) || 0,
            discount: Number(discount) || 0,
            total: Number(total) || 0,
            status: "pending_pickup",
            sale_type: "pickup",
            source_order_id: isUuid(sourceOrderId) ? sourceOrderId : null,
            customer_name: typeof customerName === "string" ? customerName : null,
            customer_phone: digits(customerPhone) || null,
            notes: typeof notes === "string" ? notes : null,
          })
          .select("id")
          .single();
        if (saleError) return json({ error: saleError.message }, 500);

        const saleItems = items.map((p: Record<string, unknown>) => ({
          sale_id: sale.id,
          product_name: p.product_name ?? p.title ?? null,
          variant_name: p.variant_name ?? p.variant ?? null,
          sku: p.sku ?? null,
          unit_price: Number(p.unit_price ?? p.price) || 0,
          quantity: Number(p.quantity) || 1,
          total_price: (Number(p.unit_price ?? p.price) || 0) * (Number(p.quantity) || 1),
        }));
        const { error: itemsError } = await supabase.from("pos_sale_items").insert(saleItems);
        if (itemsError) return json({ error: itemsError.message }, 500);

        return json({ ok: true, saleId: sale.id });
      }

      // ── Store name lookup (CustomerRegister pickup store) ──
      case "get_store_name": {
        const { storeId } = body;
        if (!isUuid(storeId)) return json({ name: null });
        const { data } = await supabase
          .from("pos_stores").select("name").eq("id", storeId).maybeSingle();
        return json({ name: data?.name ?? null });
      }

      // ── Create a legacy order (CatalogLeadPage) ──
      case "order_create": {
        const clean = pick(body?.order || {}, ORDER_CREATE_KEYS);
        if (clean.customer_id !== undefined && clean.customer_id !== null && !isUuid(clean.customer_id)) {
          delete clean.customer_id;
        }
        const { data, error } = await supabase
          .from("orders").insert(clean).select("id").single();
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true, orderId: data?.id ?? null });
      }

      // ── Update whitelisted checkout fields on an UNPAID order ──
      case "order_update": {
        const { orderId, patch } = body;
        if (!isUuid(orderId)) return json({ error: "invalid orderId" }, 400);
        const clean = pick(patch || {}, ORDER_PATCH_KEYS);
        if (Object.keys(clean).length === 0) return json({ error: "empty patch" }, 400);
        const { error } = await supabase
          .from("orders")
          .update(clean)
          .eq("id", orderId)
          .eq("is_paid", false);
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      // ── Upsert checkout PII into customer_registrations for an UNPAID order ──
      case "registration_upsert": {
        const reg = pick(body?.registration || {}, REGISTRATION_KEYS);
        if (!isUuid(reg.order_id)) return json({ error: "invalid order_id" }, 400);
        if (reg.customer_id !== undefined && reg.customer_id !== null && !isUuid(reg.customer_id)) {
          delete reg.customer_id;
        }
        // Only allow writes tied to a real, unpaid order
        const { data: ord } = await supabase
          .from("orders").select("id, is_paid").eq("id", reg.order_id).maybeSingle();
        if (!ord || ord.is_paid) return json({ error: "order not eligible" }, 400);
        // IP do cliente: só o servidor consegue observar (usado no match da CAPI)
        const fwd = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
        if (fwd) reg.client_ip = fwd;
        const { error } = await supabase
          .from("customer_registrations")
          .upsert(reg, { onConflict: "order_id" });
        if (error) return json({ error: error.message }, 500);

        // Etapa 4: alimenta a memória de atribuição (90 dias) com os sinais do
        // navegador. Se a cliente comprar de novo dias depois (live, PDV, loja
        // física), o fbc/fbp continua disponível pelo telefone.
        try {
          if (reg.whatsapp && (reg.fbc || reg.fbp)) {
            await saveMetaAttribution(supabase, {
              phone: String(reg.whatsapp),
              fbc: (reg.fbc as string) || null,
              fbp: (reg.fbp as string) || null,
              source_url: (reg.event_source_url as string) || null,
              origin: "checkout",
            });
          }
        } catch (e) {
          console.warn("[checkout-public] attribution memory save failed:", e);
        }
        return json({ ok: true });

      }

      // ── Public live-commerce helpers (sanitized, no direct anon table access) ──
      case "live_get_state": {
        const { sessionId } = body;
        if (!isUuid(sessionId)) return json({ viewerCount: 0, messages: [] });

        const [{ count }, { data: messages, error: messageError }] = await Promise.all([
          supabase
            .from("live_viewers")
            .select("id", { count: "exact", head: true })
            .eq("session_id", sessionId)
            .eq("is_online", true),
          supabase
            .from("live_chat_messages")
            .select("id, viewer_name, message, message_type, created_at")
            .eq("session_id", sessionId)
            .neq("message_type", "private")
            .order("created_at", { ascending: true })
            .limit(100),
        ]);

        if (messageError) return json({ error: messageError.message }, 500);
        return json({ viewerCount: count ?? 0, messages: messages || [] });
      }

      case "live_upsert_viewer": {
        const { sessionId, viewer } = body;
        if (!isUuid(sessionId)) return json({ error: "invalid sessionId" }, 400);
        const name = typeof viewer?.name === "string" ? viewer.name.trim().slice(0, 120) : "";
        const phone = digits(viewer?.phone);
        if (!name || phone.length < 12) return json({ error: "invalid viewer" }, 400);

        const payload = {
          session_id: sessionId,
          name,
          phone,
          is_online: true,
          last_seen_at: new Date().toISOString(),
        };

        const { error } = await supabase
          .from("live_viewers")
          .upsert(payload, { onConflict: "session_id,phone" });
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      case "live_update_viewer": {
        const { sessionId, phone, patch } = body;
        if (!isUuid(sessionId)) return json({ error: "invalid sessionId" }, 400);
        const normalizedPhone = digits(phone);
        if (normalizedPhone.length < 12) return json({ error: "invalid phone" }, 400);

        const clean = pick(patch || {}, LIVE_VIEWER_KEYS);
        if (typeof clean.name === "string") clean.name = clean.name.trim().slice(0, 120);
        if (Object.keys(clean).length === 0) return json({ error: "empty patch" }, 400);

        const { error } = await supabase
          .from("live_viewers")
          .update(clean)
          .eq("session_id", sessionId)
          .eq("phone", normalizedPhone);
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      case "live_send_message": {
        const { sessionId, viewerName, viewerPhone, message, messageType } = body;
        if (!isUuid(sessionId)) return json({ error: "invalid sessionId" }, 400);
        const normalizedPhone = digits(viewerPhone);
        const normalizedName = typeof viewerName === "string" ? viewerName.trim().slice(0, 120) : "";
        const text = typeof message === "string" ? message.trim().slice(0, 500) : "";
        const type = messageType === "system" ? "system" : "text";
        if (!normalizedName || !text || normalizedPhone.length < 12) {
          return json({ error: "invalid message payload" }, 400);
        }

        const { error } = await supabase.from("live_chat_messages").insert({
          session_id: sessionId,
          viewer_name: normalizedName,
          viewer_phone: normalizedPhone,
          message: text,
          message_type: type,
        });
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true });
      }

      // Auditoria dos passos de pagamento no checkout por link (best-effort).
      case "track_payment_step": {
        try {
          const orderId = typeof body?.orderId === "string" ? body.orderId.slice(0, 100) : "";
          if (!orderId) return json({ ok: true });
          await supabase.from("order_payment_events").insert({
            order_id: orderId,
            customer_phone: digits(body?.phone) || null,
            event_type: String(body?.eventType || "unknown").slice(0, 60),
            method: body?.method ? String(body.method).slice(0, 30) : null,
            gateway: body?.gateway ? String(body.gateway).slice(0, 40) : null,
            amount: Number.isFinite(Number(body?.amount)) ? Number(body.amount) : null,
            detail: body?.detail ? String(body.detail).slice(0, 500) : null,
            source: "checkout_link",
            metadata: body?.metadata && typeof body.metadata === "object" ? body.metadata : {},
          });
        } catch (e) {
          console.error("[checkout-public:track_payment_step] ignorado:", e);
        }
        return json({ ok: true });
      }

      default:
        return json({ error: "unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
}));
