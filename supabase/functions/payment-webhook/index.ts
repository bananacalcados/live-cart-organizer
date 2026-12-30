import { withAccessLog } from "../_shared/withAccessLog.ts";
import { approveSplitPart, SPLIT_REF_PREFIX } from "../_shared/split-payment.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { notifyPaymentConfirmed } from "../_shared/payment-confirmed.ts";
import { normalizeGatewayPaymentLabel, syncOrderPaymentToPosSale } from "../_shared/payment-method-sync.ts";
import { mpGetPayment } from "../_shared/mp-http.ts";
import { isChargebackNotification, rawDataId, syncMpChargeback } from "../_shared/mp-chargeback.ts";
import { type Decision, exactAmountOk, posAmountOk, expectedOrderAmounts, flagReview, isStrictMode, logVerification, observeSignature, orderAmountOk, requestIp, securityEvent } from "../_shared/webhook-verification.ts";
import { applyMercadoPagoOrderPayment } from "../_shared/mercadopago-order-payment.ts";
import { processDeletedMercadoPagoPayment } from "../_shared/orphan-payment.ts";
import { persistPosCheckoutCustomer } from "../_shared/pos-checkout-customer.ts";

// REGRA DE NEGÓCIO (NÃO REATIVAR SEM AUTORIZAÇÃO DO USUÁRIO):
// Criação automática de pedidos na Shopify está DESABILITADA em TODAS as situações.
async function autoCreateShopifyOrder(_supabase: any, orderId: string, source: string, _supabaseUrl: string, _supabaseKey: string) {
  console.log(`[AUTO-SHOPIFY] DISABLED — skip ${source} ${orderId}`);
  return;
}

const ALLOWED_ORIGINS = [
  "https://www.bananacalcados.com.br",
  "https://bananacalcados.com.br",
  "https://live-cart-organizer.lovable.app",
  "https://checkout.bananacalcados.com.br",
  "https://tqxhcyuxgqbzqwoidpie.supabase.co",
];

function getCorsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  };
}

// VINDI/Yapay status mapping
const VINDI_PAID_STATUSES = [6]; // Somente "Aprovada" é pagamento confirmado
const VINDI_FAILED_STATUSES = [7, 13, 14, 88, 89]; // Cancelada, Cancel.Manual, Estornada, Rejeitada, Fraude

// Tiny ERP desativado — criação automática de pedido no Tiny removida (no-op).
async function autoCreateTinyOrder(_supabase: any, _saleId: string, _supabaseUrl: string, _supabaseKey: string) {
  return;
}

serve(withAccessLog("payment-webhook", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: getCorsHeaders(req) });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  const url = new URL(req.url);
  const gateway = url.searchParams.get("gateway") || "unknown";

  const ALLOWED_GATEWAYS = ["mercadopago", "pagarme", "vindi", "appmax"];
  if (!ALLOWED_GATEWAYS.includes(gateway)) {
    return new Response(JSON.stringify({ error: "Invalid gateway" }), {
      status: 400,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  try {
    console.log(`payment-webhook received for gateway: ${gateway}`);

    if (gateway === "vindi") {
      return await handleVindi(req, supabase, supabaseUrl, supabaseKey);
    }
    if (gateway === "mercadopago") {
      return await handleMercadoPago(req, supabase, supabaseUrl, supabaseKey);
    }
    // For pagarme/appmax, just acknowledge — they have dedicated webhooks
    console.log(`Gateway "${gateway}" has its own webhook. Acknowledging.`);
    return new Response(JSON.stringify({ ok: true, routed: false }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("payment-webhook error:", error);
    return new Response(
      JSON.stringify({ ok: true, error: error.message }),
      { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
    );
  }
}));

async function validateMercadoPagoSignature(req: Request, body: string): Promise<boolean> {
  const webhookSecret = Deno.env.get("MERCADOPAGO_WEBHOOK_SECRET");
  if (!webhookSecret) {
    console.log("[mercadopago] MERCADOPAGO_WEBHOOK_SECRET not set, skipping signature validation");
    return true; // Allow if secret not configured (graceful degradation)
  }

  const xSignature = req.headers.get("x-signature");
  const xRequestId = req.headers.get("x-request-id");

  if (!xSignature || !xRequestId) {
    console.warn("[mercadopago] Missing x-signature or x-request-id headers");
    return false;
  }

  try {
    // Parse x-signature: "ts=...,v1=..."
    const parts: Record<string, string> = {};
    for (const part of xSignature.split(",")) {
      const [key, ...vals] = part.split("=");
      parts[key.trim()] = vals.join("=").trim();
    }

    const ts = parts["ts"];
    const v1 = parts["v1"];
    if (!ts || !v1) {
      console.warn("[mercadopago] Invalid x-signature format");
      return false;
    }

    // Extract data.id from body
    const parsed = JSON.parse(body);
    // Id de caso de chargeback passa de 2^53: usa os dígitos exatos do corpo. Pagamentos (até 15 dígitos) não mudam.
    const bigId = /"data"\s*:\s*\{[^{}]*?"id"\s*:\s*"?(\d{16,})"?/.exec(body)?.[1];
    const dataId = bigId ?? parsed?.data?.id;

    // Build the manifest string as per MP docs
    const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`;

    // Compute HMAC-SHA256
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(webhookSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(manifest));
    const computed = Array.from(new Uint8Array(signature)).map(b => b.toString(16).padStart(2, "0")).join("");

    if (computed !== v1) {
      console.error(`[mercadopago] Signature mismatch: computed=${computed.substring(0, 16)}... expected=${v1.substring(0, 16)}...`);
      return false;
    }

    console.log("[mercadopago] Signature validated successfully");
    return true;
  } catch (err) {
    console.error("[mercadopago] Signature validation error:", err);
    return false;
  }
}

async function handleMercadoPago(req: Request, supabase: any, supabaseUrl: string, supabaseKey: string) {
  const rawBody = await req.text();
  const url = new URL(req.url);

  // MercadoPago sends notifications in TWO formats:
  // 1) IPN modern: JSON body { type: "payment", data: { id } }
  // 2) IPN legacy: query string ?topic=payment&id=XXX (body may be empty)
  let body: any = {};
  try { if (rawBody) body = JSON.parse(rawBody); } catch { body = {}; }

  const qsTopic = url.searchParams.get("topic") || url.searchParams.get("type");
  const qsId = url.searchParams.get("id") || url.searchParams.get("data.id");

  const notificationType = body.type || qsTopic;
  const paymentId = body.data?.id || qsId;

  console.log("MercadoPago webhook:", JSON.stringify({ body, qsTopic, qsId, notificationType, paymentId }).substring(0, 500));

  // Validate webhook signature ONLY for JSON body (legacy topic format doesn't sign).
  // IMPORTANT: a assinatura é só anti-fraude. A verdadeira garantia é a reconsulta do
  // status real na API do Mercado Pago (mais abaixo), usando NOSSO token. Por isso, se a
  // assinatura falhar (ex.: segredo da conta trocou), NÃO descartamos o webhook — apenas
  // registramos um alerta e seguimos. Assim o pagamento não fica preso "pendente" no kanban.
  const whIp = requestIp(req);
  const strict = await isStrictMode(supabase);
  if (rawBody && body?.data?.id) {
    const hasSig = !!req.headers.get("x-signature") && !!Deno.env.get("MERCADOPAGO_WEBHOOK_SECRET");
    const isValid = await validateMercadoPagoSignature(req, rawBody);
    if (Deno.env.get("MERCADOPAGO_WEBHOOK_SECRET")) {
      const reject = await observeSignature(supabase, "mercadopago", isValid && hasSig, whIp, { payment_id: body?.data?.id });
      if (reject) {
        return new Response(JSON.stringify({ ok: false, error: "bad_signature" }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
    }
    if (!isValid) {
      console.error(
        "[mercadopago] ⚠️ ALERTA: assinatura inválida (segredo do webhook pode estar desatualizado para a conta ativa). " +
        "Prosseguindo mesmo assim porque o status será reconfirmado direto na API do Mercado Pago. " +
        "Atualize MERCADOPAGO_WEBHOOK_SECRET com a assinatura secreta da conta ativa para silenciar este alerta.",
      );
    }
  }

  // Chargeback (contestação): registra, casa com a venda e bloqueia. Fica fora do fluxo de pagamento.
  {
    if (isChargebackNotification(notificationType, body)) {
      try {
        const caseId = rawDataId(rawBody) || String(qsId || "");
        const cbPaymentId = /^\d+$/.test(String(body?.data?.payment_id ?? "")) ? String(body.data.payment_id) : undefined;
        if (/^\d+$/.test(caseId)) {
          const out = await syncMpChargeback(supabase, { caseId, paymentId: cbPaymentId });
          console.log("[mercadopago] chargeback", JSON.stringify({ caseId, ...out }).substring(0, 400));
        } else {
          console.log("[mercadopago] chargeback sem id de caso, ignorado.");
        }
      } catch (e) {
        console.error("[mercadopago] chargeback error:", e instanceof Error ? e.message : e);
      }
      return new Response(JSON.stringify({ ok: true, chargeback: true }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }
  }

  if (!paymentId) {
    console.log("No payment ID in MercadoPago webhook, skipping.");
    return new Response(JSON.stringify({ ok: true, skipped: true }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  // Only process payment notifications (ignore merchant_order, etc.)
  if (notificationType && notificationType !== "payment") {
    console.log(`MercadoPago webhook type=${notificationType}, not payment. Skipping.`);
    return new Response(JSON.stringify({ ok: true, skipped: true }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  // Resolve a conta MP correta a partir do payment_id (suporte multi-conta)
  const { getMpAccountByPaymentId } = await import("../_shared/mp-account.ts");
  const mpAccount = await getMpAccountByPaymentId(supabase, String(paymentId));
  if (!mpAccount) {
    console.error("[mercadopago] No MP account resolved for payment", paymentId);
    return new Response(JSON.stringify({ ok: true, error: "no_token" }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }
  const accessToken = mpAccount.access_token;
  console.log(`[mercadopago] webhook using account: ${mpAccount.account_name} (${mpAccount.source})`);

  const mpRes = await mpGetPayment(accessToken, paymentId);

  if (!mpRes.ok) {
    console.error(`MercadoPago API error ${mpRes.status} for payment ${paymentId}`);
    return new Response(JSON.stringify({ ok: true, error: "api_error" }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  const mpPayment = await mpRes.json();
  const status = mpPayment.status; // approved, pending, rejected, etc.
  const mpIdStr = String(paymentId);

  console.log(`MercadoPago payment ${paymentId} status=${status}`);

  // Pagamento que virou chargeback: registra pelo id do pagamento. O restante do fluxo segue igual.
  if (status === "charged_back") {
    try {
      const out = await syncMpChargeback(supabase, {
        paymentId: mpIdStr, payment: mpPayment,
        account: { account_id: mpAccount.account_id, access_token: accessToken, account_name: mpAccount.account_name },
      });
      console.log("[mercadopago] chargeback (pagamento)", JSON.stringify(out).substring(0, 400));
    } catch (e) {
      console.error("[mercadopago] chargeback (pagamento) error:", e instanceof Error ? e.message : e);
    }
  }

  // Boleto sob demanda (PDV chat): external_reference = "boleto:<uuid>"
  const extRefStr = String(mpPayment?.external_reference || "");
  // Pagamento dividido: external_reference = "split:<uuid>" — nunca marca o pedido inteiro por uma parte.
  if (extRefStr.startsWith(SPLIT_REF_PREFIX)) {
    const splitId = extRefStr.slice(SPLIT_REF_PREFIX.length);
    if (status === "approved") {
      const { data: part } = await supabase.from("payment_splits").select("charge_amount, amount, order_id, sale_id").eq("id", splitId).maybeSingle();
      const expectedPart = Number(part?.charge_amount ?? part?.amount ?? 0);
      const apiAmt = Number(mpPayment.transaction_amount || 0);
      const okPart = !!part && exactAmountOk(apiAmt, expectedPart);
      await logVerification(supabase, {
        provider: "mercadopago", event_type: "split", external_id: extRefStr, transaction_id: mpIdStr,
        order_id: part?.order_id ?? null, sale_id: part?.sale_id ?? null, verified: true, api_status: status,
        api_amount: apiAmt, expected_amount: expectedPart, old_decision: "confirm", new_decision: okPart ? "confirm" : "reject_amount",
        reason: okPart ? "" : `parte=${expectedPart} api=${apiAmt}`, strict_mode: strict, applied: strict ? okPart : true, details: { ip: whIp },
      });
      if (!okPart) {
        await securityEvent(supabase, "amount_mismatch", whIp, { provider: "mercadopago", split_id: splitId, api_amount: apiAmt, expected: expectedPart, strict });
        if (strict) {
          if (part?.order_id) await flagReview(supabase, "orders", part.order_id); else if (part?.sale_id) await flagReview(supabase, "pos_sales", part.sale_id);
          return new Response(JSON.stringify({ ok: true, verified: false, reason: "reject_amount" }), { headers: { "Content-Type": "application/json" } });
        }
      }
      try {
        const out = await approveSplitPart(supabase, splitId, "mercadopago", mpIdStr);
        console.log(`[mercadopago] split ${splitId} aprovado`, out);
      } catch (e) { console.error("[mercadopago] split approve error:", e); }
    }
    return new Response(JSON.stringify({ ok: true, split: splitId }), { headers: { "Content-Type": "application/json" } });
  }
  if (extRefStr.startsWith("boleto:")) {
    const boletoId = extRefStr.slice("boleto:".length);
    const newStatus = status === "approved" ? "paid"
      : status === "cancelled" || status === "refunded" ? "cancelled"
      : status === "expired" ? "expired"
      : "pending";
    const patch: Record<string, unknown> = { status: newStatus };
    if (newStatus === "paid") patch.paid_at = new Date().toISOString();
    const { data: bol } = await supabase
      .from("pos_boletos")
      .update(patch)
      .eq("id", boletoId)
      .select("id, status, customer_phone, amount, customer_name")
      .maybeSingle();
    console.log(`[mercadopago] boleto ${boletoId} -> ${newStatus} (row=${!!bol})`);

    // Pedido do PDV vinculado ao boleto: ao pagar, vira venda paga (entra na Expedição).
    if (newStatus === "paid") {
      const { data: linkedSales } = await supabase
        .from("pos_sales")
        .select("id, status")
        .eq("mercadopago_payment_id", mpIdStr)
        .limit(1);
      const linked = linkedSales?.[0];
      if (linked && linked.status !== "paid" && linked.status !== "completed") {
        const { error: saleErr } = await supabase
          .from("pos_sales")
          .update({
            status: "paid",
            paid_at: new Date().toISOString(),
            payment_gateway: "mercadopago",
            payment_method: "Boleto",
            notes: `🔔 Boleto pago (MP ${mpIdStr})`,
          })
          .eq("id", linked.id);
        if (saleErr) console.error("[mercadopago] falha ao marcar venda do boleto como paga:", saleErr);
        else console.log(`[mercadopago] pos_sale ${linked.id} paga via boleto`);
      }
    }

    // 🎡 Baixa o prêmio da roleta reservado para este boleto.
    if (newStatus === "paid") {
      try {
        const { redeemPrizesForOrder } = await import("../_shared/prize-discount.ts");
        await redeemPrizesForOrder(supabase, boletoId);
      } catch (e) {
        console.error("[mercadopago] falha ao baixar prêmio do boleto:", e);
      }
    }


    if (newStatus === "paid" && bol?.customer_phone) {
      try {
        await supabase.functions.invoke("blocked-buyer-sale-alert", {
          body: {
            adminPhone: "5533991955003",
            message: `✅ Boleto pago!\nCliente: ${bol.customer_name || "(sem nome)"}\nTelefone: ${bol.customer_phone || "-"}\nValor: R$ ${Number(bol.amount).toFixed(2).replace(".", ",")}\nBoleto: ${boletoId}`,
          },
        }).catch(() => {});
      } catch { /* opcional */ }
    }
    return new Response(JSON.stringify({ ok: true, boleto: boletoId, status: newStatus }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  if (status !== "approved") {
    console.log(`MercadoPago status ${status} not actionable, skipping.`);
    return new Response(JSON.stringify({ ok: true, skipped: true, status }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  // Find the order by mercadopago_payment_id.
  // Safety net: Mercado Pago also stores our internal order id in external_reference.
  // If the webhook arrives while the mp_id update is stale/raced, reconcile by external_reference
  // so paid event orders never stay stuck in "contacted".
  let updated = false;
  let orderId: string | null = null;
  let mergedFromId: string | null = null;

  // Try orders first — use .filter() with raw SQL-like syntax to avoid PostgREST cache quirks
  console.log(`[mercadopago] Searching for order with mercadopago_payment_id=${mpIdStr}`);
  const { data: orders, error: orderSearchErr } = await supabase
    .from("orders")
    .select("id, is_paid, pickup_store_id, products, discount_type, discount_value, shipping_cost, free_shipping")
    .filter("mercadopago_payment_id", "eq", mpIdStr)
    .limit(1);
  if (orderSearchErr) console.error("[mercadopago] order search error:", orderSearchErr);
  console.log(`[mercadopago] Found ${orders?.length || 0} order(s)`);
  let order = orders && orders.length > 0 ? orders[0] : null;
  const foundByMpId = !!order;

  if (!order && mpPayment?.external_reference) {
    const externalRef = String(mpPayment.external_reference);
    console.log(`[mercadopago] No order by mp_id. Trying external_reference=${externalRef}`);
    const { data: refOrder, error: refOrderErr } = await supabase
      .from("orders")
      .select("id, is_paid, pickup_store_id, products, discount_type, discount_value, shipping_cost, free_shipping, merged_into_order_id")
      .eq("id", externalRef)
      .maybeSingle();

    if (refOrderErr) console.error("[mercadopago] external_reference order search error:", refOrderErr);
    if (refOrder?.merged_into_order_id) {
      const { data: mergedTarget } = await supabase.from("orders")
        .select("id, is_paid, pickup_store_id, products, discount_type, discount_value, shipping_cost, free_shipping")
        .eq("id", refOrder.merged_into_order_id).maybeSingle();
      if (mergedTarget) {
        mergedFromId = refOrder.id;
        order = mergedTarget;
        await supabase.from("orders").update({ mercadopago_payment_id: mpIdStr }).eq("id", mergedTarget.id);
        console.log(`[mercadopago] Reconciled merged order ${refOrder.id} -> ${mergedTarget.id} for mp_id=${mpIdStr}`);
      }
    } else if (refOrder) {
      order = refOrder;
      await supabase
        .from("orders")
        .update({ mercadopago_payment_id: mpIdStr })
        .eq("id", refOrder.id);
      console.log(`[mercadopago] Reconciled order ${refOrder.id} via external_reference for mp_id=${mpIdStr}`);
    }
  }

  if (order) {
    orderId = order.id;
    if (order.is_paid) {
      console.log(`[mercadopago] Order ${order.id} already paid, skipping.`);
      return new Response(JSON.stringify({ ok: true, skipped: true, reason: "already_paid" }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    // ── Guard anti-ID-órfão: exige match de valor OU external_reference ──
    const prods = (order as any).products || [];
    const subtotal = prods.reduce((s: number, p: any) => s + (Number(p.price) || 0) * (Number(p.quantity) || 0), 0);
    const disc = (order as any).discount_type && (order as any).discount_value
      ? (order as any).discount_type === "percentage"
        ? subtotal * (Number((order as any).discount_value) / 100)
        : Number((order as any).discount_value)
      : 0;
    const shipping = (order as any).free_shipping ? 0 : Number((order as any).shipping_cost || 0);
    const expected = Math.max(0, subtotal - disc + shipping);
    const mpAmount = Number(mpPayment.transaction_amount || 0);
    const extRef = String(mpPayment.external_reference || "");
    let amountOk = expected > 0 && Math.abs(mpAmount - expected) < 0.01;
    const refOk = extRef === order.id || (!!mergedFromId && extRef === mergedFromId);

    // Regra nova: valor (tolerância do pedido) E referência/ID.
    const idOk = refOk || foundByMpId;
    const exp = await expectedOrderAmounts(supabase, order.id, mpIdStr);
    if (exp?.snapshot && orderAmountOk(mpAmount, exp)) amountOk = true;
    const newAmountOk = !!exp && orderAmountOk(mpAmount, exp);
    const newDecision: Decision = idOk && newAmountOk ? "confirm" : (idOk ? "reject_amount" : "reject_unverified");
    const oldDecision = amountOk || refOk ? "confirm" : "reject";
    await logVerification(supabase, {
      provider: "mercadopago", event_type: "order", external_id: extRef, transaction_id: mpIdStr, order_id: order.id,
      verified: true, api_status: status, api_amount: mpAmount, expected_amount: exp?.min ?? expected,
      old_decision: oldDecision, new_decision: newDecision,
      reason: newDecision === "confirm" ? "" : `api=${mpAmount} esperado>=${exp?.min} idOk=${idOk}`,
      strict_mode: strict, applied: strict ? newDecision === "confirm" : oldDecision === "confirm", details: { ip: whIp, foundByMpId },
    });
    // Pago pelo valor da cobrança, mas a equipe adicionou itens depois: confirma e marca para conferir a diferença.
    if (newDecision === "confirm" && exp?.cartGrew) await flagReview(supabase, "orders", order.id);
    if (newDecision !== "confirm") {
      await securityEvent(supabase, newDecision === "reject_amount" ? "amount_mismatch" : "webhook_unverified", whIp, {
        provider: "mercadopago", order_id: order.id, payment_id: mpIdStr, api_amount: mpAmount, expected: exp?.min, strict,
      });
      if (strict) {
        if (newDecision === "reject_amount") await flagReview(supabase, "orders", order.id);
        return new Response(JSON.stringify({ ok: true, verified: false, reason: newDecision }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      }
    }

    if (!amountOk && !refOk) {
      const reason = `mp_amount=${mpAmount} vs order_total=${expected} | external_ref='${extRef}' vs order.id='${order.id}'`;
      console.warn(`[mercadopago] REJEITADO — ID órfão suspeito. ${reason}`);
      await supabase.from("ai_error_logs").insert({
        source: "payment-webhook",
        error_type: "orphan_mp_payment_id",
        error_message: `Pagamento MP ${mpIdStr} rejeitado para order ${order.id}: ${reason}`,
        context: { orderId: order.id, mpPaymentId: mpIdStr, mpAmount, expected, extRef },
      }).catch(() => {});
      // Limpa a associação órfã para não travar futuras tentativas
      await supabase.from("orders").update({ mercadopago_payment_id: null }).eq("id", order.id);
      return new Response(JSON.stringify({ ok: true, skipped: true, reason: "amount_or_ref_mismatch", detail: reason }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }


    const applied = await applyMercadoPagoOrderPayment(supabase, supabaseUrl, supabaseKey, order, mpPayment);
    updated = applied.updated;

    // Auto-create Shopify order DISABLED — user wants manual control
    // await autoCreateShopifyOrder(supabase, order.id, "orders", supabaseUrl, supabaseKey);
  }
  let sale: any = null;
  if (!order) {
    // Try pos_sales — same .filter() approach
    const { data: sales, error: saleSearchErr } = await supabase
      .from("pos_sales")
        .select("id, status, store_id, total, customer_id, customer_name, customer_phone, customer_cpf, customer_email, customer_cep, customer_city, customer_state, shipping_address, payment_details, payment_method")
      .filter("mercadopago_payment_id", "eq", mpIdStr)
      .limit(1);
    if (saleSearchErr) console.error("[mercadopago] sale search error:", saleSearchErr);
    sale = sales && sales.length > 0 ? sales[0] : null;

    if (sale) {
      orderId = sale.id;
      if (sale.status === "paid" || sale.status === "completed") {
        console.log(`[mercadopago] pos_sale ${sale.id} already paid, skipping.`);
        return new Response(JSON.stringify({ ok: true, skipped: true, reason: "already_paid" }), {
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
        });
      }

      // Regra nova PDV: valor exato (±R$0,05) com o total da venda ou da tentativa.
      const apiAmt = Number(mpPayment.transaction_amount || 0);
      let posOk = posAmountOk(apiAmt, Number(sale.total || 0));
      let attemptAmt: number | null = null;
      if (!posOk) {
        const { data: att } = await supabase.from("pos_checkout_attempts").select("amount")
          .eq("sale_id", sale.id).eq("transaction_id", mpIdStr).not("amount", "is", null).limit(1);
        attemptAmt = att?.[0]?.amount != null ? Number(att[0].amount) : null;
        if (attemptAmt != null) posOk = posAmountOk(apiAmt, attemptAmt);
      }
      await logVerification(supabase, {
        provider: "mercadopago", event_type: "pos_sale", transaction_id: mpIdStr, sale_id: sale.id, verified: true,
        api_status: status, api_amount: apiAmt, expected_amount: Number(sale.total || 0), old_decision: "confirm",
        new_decision: posOk ? "confirm" : "reject_amount", reason: posOk ? "" : `api=${apiAmt} total=${sale.total} tentativa=${attemptAmt}`,
        strict_mode: strict, applied: strict ? posOk : true, details: { ip: whIp },
      });
      if (!posOk) {
        await securityEvent(supabase, "amount_mismatch", whIp, { provider: "mercadopago", sale_id: sale.id, payment_id: mpIdStr, api_amount: apiAmt, expected: sale.total, strict });
        if (strict) {
          await flagReview(supabase, "pos_sales", sale.id);
          return new Response(JSON.stringify({ ok: true, verified: false, reason: "reject_amount" }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
        }
      }

      const mpTypeId = String(mpPayment.payment_type_id || "");
      const mpMethodId = String(mpPayment.payment_method_id || "");
      const installments = Number(mpPayment.installments || 1);
      const paymentLabel = normalizeGatewayPaymentLabel({
        gateway: "mercadopago",
        paymentTypeId: mpTypeId,
        paymentMethodId: mpMethodId,
        installments,
      }) || sale.payment_method || "Cartão de Crédito";

      const { error } = await supabase
        .from("pos_sales")
        .update({
          status: "paid",
          paid_at: new Date().toISOString(),
          payment_gateway: "mercadopago",
          payment_method: paymentLabel,
          notes: `🔔 Webhook MercadoPago: pagamento aprovado (${mpIdStr})`,
        })
        .eq("id", sale.id);

      if (error) {
        console.error("Error updating pos_sales:", error);
      } else {
        console.log(`[mercadopago] pos_sale ${sale.id} marked as paid via webhook`);
        updated = true;
        // A cliente pode fechar a página logo após pagar. O webhook espelha os
        // dados já salvos no checkout para a ficha, sem alterar valor ou status.
        try {
          await persistPosCheckoutCustomer(supabase, sale);
        } catch (customerError) {
          console.error(`[mercadopago] pos_sale ${sale.id} paga; falha ao espelhar cadastro:`, customerError);
        }
        // Tiny order creation is now MANUAL ONLY (via the "Enviar/Reenviar ao Tiny" button).
      }
    } else {
      const recovered = await processDeletedMercadoPagoPayment(supabase, supabaseUrl, supabaseKey, mpPayment);
      if (recovered.reconciled && recovered.orderId) {
        orderId = recovered.orderId;
        order = { id: recovered.orderId, is_paid: true, pickup_store_id: null };
        updated = true;
        console.log(`[mercadopago] Deleted/merged payment reconciled to order ${orderId}`);
      } else {
        console.warn(`[mercadopago] Payment kept for manual reconciliation: mp_id=${mpIdStr} orphan=${recovered.orphanId || "unknown"} reason=${recovered.reason || "resolved"}`);
      }
    }
  }

  // Log to pos_checkout_attempts — enrich with customer data from order/sale
  if (orderId) {
    let logAmount: number | null = null;
    let logCustomerName: string | null = null;
    let logCustomerPhone: string | null = null;
    let logCustomerEmail: string | null = null;
    let logStoreId: string | null = null;

    if (order) {
      // CRM order — fetch customer data
      const { data: fullOrder } = await supabase
        .from("orders")
        .select("pickup_store_id, customer:customers(instagram_handle, whatsapp)")
        .eq("id", orderId)
        .maybeSingle();
      logAmount = mpPayment?.transaction_amount ? Number(mpPayment.transaction_amount) : null;
      if (fullOrder) {
        logStoreId = fullOrder.pickup_store_id;
        const cust = fullOrder.customer as any;
        logCustomerName = cust?.instagram_handle || null;
        logCustomerPhone = cust?.whatsapp || null;
      }
    } else if (sale) {
      const pd = (sale.payment_details || {}) as Record<string, any>;
      logAmount = sale.total ? Number(sale.total) : null;
      logCustomerName = pd.customer_name || sale.customer_name || null;
      logCustomerPhone = pd.customer_phone || sale.customer_phone || null;
      logCustomerEmail = pd.customer_email || null;
      logStoreId = sale.store_id;
    }

    // Skip if a success record already exists for this sale+pix
    const { data: existingPix } = await supabase
      .from("pos_checkout_attempts")
      .select("id")
      .eq("sale_id", orderId)
      .eq("status", "success")
      .eq("payment_method", "pix")
      .limit(1);

    if (!existingPix || existingPix.length === 0) {
      await supabase.from("pos_checkout_attempts").insert({
        sale_id: orderId,
        store_id: logStoreId,
        payment_method: "pix",
        status: "success",
        amount: logAmount,
        customer_name: logCustomerName,
        customer_phone: logCustomerPhone,
        customer_email: logCustomerEmail,
        error_message: `Webhook MercadoPago: PIX aprovado (${mpIdStr})`,
        gateway: "mercadopago",
        transaction_id: mpIdStr,
        metadata: { source: "webhook", status, gateway: "mercadopago" },
      });
    } else {
      console.log(`Skipping duplicate PIX checkout attempt for sale ${orderId} - success already logged`);
    }
  }

  return new Response(
    JSON.stringify({ ok: true, updated, order_id: orderId }),
    { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
  );
}

async function handleVindi(req: Request, supabase: any, supabaseUrl: string, supabaseKey: string) {
  // Yapay can send JSON or form-urlencoded
  let tokenTransaction: string | null = null;
  let statusId: number | null = null;
  let rawPayload: any = {};

  const contentType = req.headers.get("content-type") || "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const formData = await req.formData();
    tokenTransaction = formData.get("token_transaction") as string;
    statusId = Number(formData.get("status_id")) || null;
    rawPayload = Object.fromEntries(formData.entries());
  } else {
    const body = await req.text();
    try {
      rawPayload = JSON.parse(body);
      tokenTransaction = rawPayload.token_transaction || rawPayload.transaction?.token_transaction;
      statusId = Number(rawPayload.status_id || rawPayload.transaction?.status_id) || null;
    } catch {
      const params = new URLSearchParams(body);
      tokenTransaction = params.get("token_transaction");
      statusId = Number(params.get("status_id")) || null;
      rawPayload = Object.fromEntries(params.entries());
    }
  }

  console.log(`VINDI webhook: token=${tokenTransaction}, status_id=${statusId}`);
  console.log("VINDI payload:", JSON.stringify(rawPayload).substring(0, 1000));

  if (!tokenTransaction) {
    console.log("No token_transaction in payload. Skipping.");
    return new Response(JSON.stringify({ ok: true, skipped: true }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  // Validate against Yapay API to confirm real status
  const vindiKey = Deno.env.get("VINDI_API_KEY");
  if (vindiKey) {
    try {
      const validateRes = await fetch(
        `https://api.intermediador.yapay.com.br/api/v3/transactions/get_by_token?token_account=${vindiKey}&token_transaction=${tokenTransaction}`,
        { method: "GET" }
      );
      const validateData = await validateRes.json();
      if (validateData?.message_response?.message === "success") {
        const tx = validateData?.data_response?.transaction;
        statusId = tx?.status_id || statusId;
        console.log(`VINDI API confirmed status_id=${statusId} (${tx?.status_name})`);
      } else {
        console.log("VINDI API validation failed, using webhook status_id");
      }
    } catch (e) {
      console.error("Error validating with VINDI API:", e);
    }
  }

  if (!statusId) {
    console.log("No status_id resolved. Skipping.");
    return new Response(JSON.stringify({ ok: true, skipped: true }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  const isPaid = VINDI_PAID_STATUSES.includes(statusId);
  const isFailed = VINDI_FAILED_STATUSES.includes(statusId);

  // Status 87 = "Em Monitoramento" (análise antifraude) — apenas logar, sem atualizar banco
  if (statusId === 87) {
    console.log(`VINDI: pedido em monitoramento (análise antifraude). Aguardando resultado. token=${tokenTransaction}`);
    return new Response(JSON.stringify({ ok: true, skipped: true, reason: "under_review" }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  if (!isPaid && !isFailed) {
    console.log(`VINDI status_id ${statusId} not actionable, skipping.`);
    return new Response(JSON.stringify({ ok: true, skipped: true }), {
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  const orderNumber = rawPayload.order_number || rawPayload.transaction?.order_number;
  let ourOrderId: string | null = orderNumber || null;
  let orderSource: string | null = null;
  let updated = false;
  let order: any = null;
  let sale: any = null;

  // Strategy 1: Search by vindi_transaction_id (gateway link field)
  {
    const { data: orderByGateway } = await supabase
      .from("orders")
      .select("id, is_paid, notes, pickup_store_id")
      .eq("vindi_transaction_id", String(tokenTransaction))
      .maybeSingle();

    if (orderByGateway) {
      order = orderByGateway;
      ourOrderId = order.id;
      orderSource = "orders";
      console.log(`[vindi] Found order ${order.id} via vindi_transaction_id`);
    } else {
      const { data: saleByGateway } = await supabase
        .from("pos_sales")
        .select("id, status, notes")
        .eq("vindi_transaction_id", String(tokenTransaction))
        .maybeSingle();

      if (saleByGateway) {
        sale = saleByGateway;
        ourOrderId = sale.id;
        orderSource = "pos_sales";
        console.log(`[vindi] Found pos_sale ${sale.id} via vindi_transaction_id`);
      }
    }
  }

  // Strategy 2 (fallback): Use order_number (our orderId) directly
  if (!orderSource && ourOrderId) {
    const { data: orderById } = await supabase
      .from("orders")
      .select("id, is_paid, notes, pickup_store_id")
      .eq("id", ourOrderId)
      .maybeSingle();

    if (orderById) {
      order = orderById;
      orderSource = "orders";
      console.log(`[vindi] Found order ${order.id} via internal id`);
    } else {
      const { data: saleById } = await supabase
        .from("pos_sales")
        .select("id, status, notes")
        .eq("id", ourOrderId)
        .maybeSingle();

      if (saleById) {
        sale = saleById;
        orderSource = "pos_sales";
        console.log(`[vindi] Found pos_sale ${sale.id} via internal id`);
      }
    }
  }

  // NOTE: Removed old ILIKE notes fallback — replaced by vindi_transaction_id search above

  if (orderSource === "orders" && order) {
    // Guard: already paid
    if (isPaid && order.is_paid === true) {
      console.log(`[vindi] Pedido ${order.id} já confirmado — ignorando.`);
      return new Response(JSON.stringify({ ok: true, skipped: true, reason: "already_paid" }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }
    updated = await updateOrder(supabase, order, order.id, isPaid, isFailed, tokenTransaction, statusId);
  } else if (orderSource === "pos_sales" && sale) {
    // Guard: already paid
    if (isPaid && (sale.status === "paid" || sale.status === "completed")) {
      console.log(`[vindi] pos_sale ${sale.id} já confirmado — ignorando.`);
      return new Response(JSON.stringify({ ok: true, skipped: true, reason: "already_paid" }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }
    updated = await updateSale(supabase, sale, sale.id, isPaid, isFailed, tokenTransaction, statusId, supabaseUrl, supabaseKey);
  }

  if (!orderSource) {
    console.log(`Order not found for token_transaction=${tokenTransaction}`);
  }

  // Log to pos_checkout_attempts
  const resolvedId = ourOrderId || tokenTransaction;
  if (resolvedId) {
    const logStatus = isPaid ? "success" : "error";
    const statusLabel = isPaid ? "aprovado" : `status ${statusId}`;
    const logMessage = `Webhook VINDI: ${statusLabel} (token: ${tokenTransaction})`;

    await supabase.from("pos_checkout_attempts").insert({
      sale_id: resolvedId,
      payment_method: "credit_card",
      status: logStatus,
      error_message: logMessage,
      gateway: "vindi",
      transaction_id: String(tokenTransaction),
      metadata: { source: "webhook", status_id: statusId, gateway: "vindi" },
    });
  }

  return new Response(
    JSON.stringify({ ok: true, updated, order_id: ourOrderId }),
    { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
  );
}

async function updateOrder(
  supabase: any,
  order: any,
  orderId: string,
  isPaid: boolean,
  isFailed: boolean,
  tokenTransaction: string,
  statusId: number
): Promise<boolean> {
  if (isPaid && !order.is_paid) {
    const payLabel = normalizeGatewayPaymentLabel({ gateway: "vindi", paymentMethodId: "credit_card" });
    const paidAt = new Date().toISOString();
    const { error } = await supabase
      .from("orders")
      .update({
        is_paid: true, payment_confirmed_source: 'gateway_webhook',
        paid_at: paidAt,
        stage: "paid",
        ...(payLabel ? { payment_method_label: payLabel } : {}),
        notes: `${order.notes || ""}\n🔔 Webhook VINDI: aprovado (${tokenTransaction})`.trim(),
        vindi_transaction_id: String(tokenTransaction),
      })
      .eq("id", orderId);
    if (error) { console.error("Error updating orders:", error); return false; }
    console.log(`orders ${orderId} marked as paid via VINDI webhook`);
    console.log(`[vindi] Vinculado vindi_transaction_id=${tokenTransaction} ao pedido ${orderId}`);
    await syncOrderPaymentToPosSale(supabase, {
      orderId,
      paymentMethodLabel: payLabel,
      paymentGateway: "vindi",
      transactionField: "vindi_transaction_id",
      transactionValue: String(tokenTransaction),
      paidAt,
    });
    // Busca store_id real do pedido (orders usa pickup_store_id)
    let lojaName = 'centro'; // fallback
    if (order?.pickup_store_id) {
      const { data: storeData } = await supabase
        .from('pos_stores')
        .select('name')
        .eq('id', order.pickup_store_id)
        .single();
      if (storeData?.name) lojaName = storeData.name.toLowerCase();
    }
    await notifyPaymentConfirmed({
      pedido_id: orderId,
      loja: lojaName,
      gateway: 'vindi',
      transaction_id: String(tokenTransaction),
      source: 'vindi-webhook',
    });
    // Auto-create Shopify order DISABLED — user wants manual control
    // await autoCreateShopifyOrder(supabase, orderId, "orders", supabaseUrl, supabaseKey);
    return true;
  }
  if (isFailed) {
    // A falha da VINDI/Yapay descreve somente essa tentativa. Nunca revertemos o
    // pedido agregado, pois outra etapa da cascata pode ter sido aprovada.
    console.log(`[vindi] Falha ${statusId} registrada sem reverter o pedido ${orderId}.`);
  }
  return false;
}

async function updateSale(
  supabase: any,
  sale: any,
  saleId: string,
  isPaid: boolean,
  isFailed: boolean,
  tokenTransaction: string,
  statusId: number,
  supabaseUrl: string,
  supabaseKey: string
): Promise<boolean> {
  if (isPaid && sale.status !== "paid" && sale.status !== "completed") {
    const { error } = await supabase
      .from("pos_sales")
      .update({
        status: "paid",
        paid_at: new Date().toISOString(),
        payment_gateway: "vindi",
        // Only set when not already classified, so we don't clobber a more
        // specific method recorded at checkout.
        payment_method: sale.payment_method || "Cartão de Crédito",
        notes: `🔔 Webhook VINDI: aprovado (${tokenTransaction})`,
        vindi_transaction_id: String(tokenTransaction),
      } as any)
      .eq("id", saleId);
    if (error) { console.error("Error updating pos_sales:", error); return false; }
    console.log(`pos_sales ${saleId} marked as paid via VINDI webhook`);
    console.log(`[vindi] Vinculado vindi_transaction_id=${tokenTransaction} ao pedido ${saleId}`);
    // Tiny order creation is now MANUAL ONLY (via the "Enviar/Reenviar ao Tiny" button).
    return true;
  } else if (isFailed) {
    // O status final da venda é monotônico: webhook negativo de uma tentativa
    // não pode apagar uma aprovação recebida de qualquer outro gateway.
    console.log(`[vindi] Falha ${statusId} registrada sem rebaixar a venda ${saleId}.`);
  }
  return false;
}