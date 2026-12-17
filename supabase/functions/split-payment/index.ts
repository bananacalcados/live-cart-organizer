import { withAccessLog } from "../_shared/withAccessLog.ts";
import { guardPurchaseRequest } from '../_shared/purchase-ban.ts';
// Pagamento dividido — checkout público paga uma parte de cada vez (Mercado Pago).
// Pedidos sem partes não passam por aqui (fluxo atual intacto).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { getActiveMpAccount, getMpAccountByPaymentId } from "../_shared/mp-account.ts";
import { buildMpHeaders, mpGetPayment } from "../_shared/mp-http.ts";
import { EXACT_TOLERANCE, expectedOrderAmounts, orderTolerance, requestIp, securityEvent } from "../_shared/webhook-verification.ts";
import { requireAuth } from "../_shared/requireAuth.ts";
import { approveSplitPart, splitPaymentEnabled, SPLIT_REF_PREFIX } from "../_shared/split-payment.ts";
import { hasSizeOfferItem, loadOfferPixRule, offerChargeCheck, offerPixTotals } from "../_shared/size-offer-pix.ts";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const UUID = /^[0-9a-f-]{36}$/i;
const MAX_PARTS = 6;
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const PUBLIC_COLS = "id, seq, method, amount, discount_amount, charge_amount, installments, status, paid_at, gateway, gateway_tx_id, vps_reference, vps_confirmed_at";

async function isTargetPaid(sb: any, orderId?: string, saleId?: string) {
  if (orderId) {
    const { data } = await sb.from("orders").select("is_paid, products").eq("id", orderId).maybeSingle();
    return { exists: !!data, paid: !!data?.is_paid, products: data?.products };
  }
  const { data } = await sb.from("pos_sales").select("status").eq("id", saleId).maybeSingle();
  return { exists: !!data, paid: ["paid", "completed"].includes(String(data?.status || "")) };
}

function listParts(sb: any, orderId?: string, saleId?: string) {
  const q = sb.from("payment_splits").select(PUBLIC_COLS).order("seq");
  return orderId ? q.eq("order_id", orderId) : q.eq("sale_id", saleId);
}

async function staffUser(sb: any, req: Request) {
  const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tok) return null;
  // Fase 4: precisa ser funcionário com módulo de PDV/eventos/estornos, não só um login qualquer.
  if (await requireAuth(req, ["pos", "events", "estornos"])) return null;
  const { data } = await sb.auth.getUser(tok);
  return data?.user ?? null;
}

async function loadSplit(sb: any, splitId: string) {
  if (!UUID.test(String(splitId || ""))) throw new Error("Parte inválida");
  const { data } = await sb.from("payment_splits").select("*").eq("id", splitId).maybeSingle();
  if (!data) throw new Error("Parte não encontrada");
  return data;
}

/**
 * Ofertas por tamanho (chave do evento): no pedido com item de oferta o desconto do Pix vale só para os itens com direito,
 * então o percentual das partes vira o percentual efetivo do pedido (conta única de _shared/size-offer-pix.ts).
 * Pedido sem item de oferta: devolve o mesmo percentual, sem nenhuma consulta. Na dúvida, não dá desconto de Pix.
 */
async function offerPixInfo(sb: any, ord: any, pct: number): Promise<{ pct: number; quote?: { total: number; pix_total: number } }> {
  if (!(pct > 0) || !ord || !hasSizeOfferItem(ord.products)) return { pct };
  try {
    const rule = await loadOfferPixRule(sb, ord);
    if (!rule) return { pct };
    const t = offerPixTotals({ products: ord.products, discountType: ord.discount_type, discountValue: ord.discount_value,
      shipping: ord.free_shipping ? 0 : Number(ord.shipping_cost || 0), pixPct: pct, rule });
    return { pct: t.effectivePct, quote: { total: t.total, pix_total: t.pixTotal } };
  } catch (e) { console.error("[split-payment] regra do Pix da oferta", e); return { pct: 0 }; }
}

/**
 * Ofertas por tamanho (chave do evento): confere o lote antes de cobrar uma parte. Pedido sem item de oferta
 * não faz nenhuma consulta. Recusa com parte já paga vira aviso para a equipe (Pagamentos para conferir).
 */
async function offerPartCheck(sb: any, s: any, products: unknown): Promise<Response | null> {
  if (!s.order_id || !hasSizeOfferItem(products)) return null;
  const oc = await offerChargeCheck(sb, String(s.order_id), products);
  if (oc.ok) return null;
  if (oc.reason !== "unavailable") {
    const { data: paid } = await sb.from("payment_splits").select("id").eq("order_id", s.order_id).eq("status", "approved").limit(1).maybeSingle();
    if (paid) await sb.from("orders").update({ payment_review_required: true }).eq("id", s.order_id).eq("payment_review_required", false);
  }
  return json({ error: oc.message, [oc.reason]: true }, 409);
}

Deno.serve(withAccessLog("split-payment", async (req) => {
  const banDenied = await guardPurchaseRequest(req, 'split'); if (banDenied) return banDenied;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const body = await req.json();
    const action = String(body.action || "");
    const orderId = body.orderId && UUID.test(body.orderId) ? String(body.orderId) : undefined;
    const saleId = !orderId && body.saleId && UUID.test(body.saleId) ? String(body.saleId) : undefined;

    // ── get: partes do pedido ──
    if (action === "get") {
      if (!orderId && !saleId) return json({ error: "orderId ou saleId obrigatório" }, 400);
      const enabled = await splitPaymentEnabled(sb);
      let { data } = await listParts(sb, orderId, saleId);
      let pix = 0;
      let offerQuote: { total: number; pix_total: number } | undefined;
      const hasVps = (data || []).some((p: any) => p.method === "vps");
      // VPS + uma única diferença ainda não cobrada: se o valor da venda mudou (ex.: frete),
      // a diferença acompanha o total oficial da venda, lido no servidor.
      if (saleId && hasVps) {
        const { data: sale } = await sb.from("pos_sales").select("total,status").eq("id", saleId).maybeSingle();
        const parts = data || [];
        const vpsSum = r2(parts.filter((p: any) => p.method === "vps").reduce((a: number, p: any) => a + Number(p.amount), 0));
        const others = parts.filter((p: any) => p.method !== "vps" && !["refunded", "canceled"].includes(p.status));
        const t = r2(Number(sale?.total || 0));
        const newAmt = r2(t - vpsSum);
        if (sale && !["paid", "completed"].includes(String(sale.status)) && others.length === 1
          && others[0].status === "pending" && !others[0].gateway_tx_id && newAmt >= 1
          && Math.abs(newAmt - Number(others[0].amount)) > 0.009) {
          await sb.from("payment_splits").update({ amount: newAmt, discount_amount: 0, charge_amount: newAmt })
            .eq("id", others[0].id).eq("status", "pending").is("gateway_tx_id", null);
          ({ data } = await listParts(sb, orderId, saleId));
        }
      }
      if (orderId && !hasVps) {
        // Pedido com cashback não ganha o desconto extra de Pix (desconto em dobro).
        const { data: ord } = await sb.from("orders").select("cashback_id, cashback_amount, voucher_id, voucher_amount, event_id, products, discount_type, discount_value, free_shipping, shipping_cost").eq("id", orderId).maybeSingle();
        const hasCashback = !!ord?.cashback_id || Number(ord?.cashback_amount || 0) > 0 || !!ord?.voucher_id || Number(ord?.voucher_amount || 0) > 0;
        if (!hasCashback) {
          const { data: st } = await sb.from("app_settings").select("value").eq("key", "pix_discount_percent").maybeSingle();
          pix = parseFloat(String(st?.value ?? 0)) || 0;
          const info = await offerPixInfo(sb, ord, pix);
          pix = info.pct; offerQuote = info.quote;
        }
      }
      // offer_pix só existe para pedido com item de oferta e a regra ligada: valor exato do Pix para a tela do checkout.
      return json({ enabled, parts: data || [], pix_discount_pct: pix, ...(offerQuote ? { offer_pix: offerQuote } : {}) });
    }

    // ── setup: define/redefine partes (só enquanto nenhuma foi paga) ──
    if (action === "setup") {
      if (!(await splitPaymentEnabled(sb))) {
        // Equipe logada pode montar a divisão mesmo com a opção pública desligada.
        const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const { data: u } = tok ? await sb.auth.getUser(tok) : { data: null as any };
        if (!u?.user) return json({ error: "Pagamento dividido desativado" }, 403);
      }
      if (!orderId && !saleId) return json({ error: "orderId ou saleId obrigatório" }, 400);
      const tgt = await isTargetPaid(sb, orderId, saleId);
      if (!tgt.exists) return json({ error: "Pedido não encontrado" }, 404);
      if (tgt.paid) return json({ error: "Pedido já pago" }, 409);
      const total = r2(Number(body.total));
      const parts = Array.isArray(body.parts) ? body.parts : [];
      if (!(total > 0 && total < 100000)) return json({ error: "Total inválido" }, 400);
      // Fase 4: o total do navegador só é comparado com o valor do pedido no servidor.
      {
        let serverBase = 0;
        if (orderId) { const exp = await expectedOrderAmounts(sb, orderId); serverBase = exp ? exp.base : 0; }
        else { const { data: sv } = await sb.from("pos_sales").select("total").eq("id", saleId).maybeSingle(); serverBase = r2(Number(sv?.total || 0)); }
        const tol = orderId ? orderTolerance(serverBase) : EXACT_TOLERANCE;
        if (serverBase > 0 && total < serverBase - tol) {
          await securityEvent(sb, "price_manipulation_attempt", requestIp(req), { fn: "split-payment", order_id: orderId ?? null, sale_id: saleId ?? null, client_total: total, server_total: serverBase });
          return json({ error: "valor divergente" }, 400);
        }
      }
      if (parts.length < 2 || parts.length > MAX_PARTS) return json({ error: `Use de 2 a ${MAX_PARTS} formas` }, 400);
      // VPS (moeda digital sem integração): só a equipe lança, e a diferença não ganha desconto Pix.
      const hasVps = parts.some((p: any) => String(p?.method) === "vps");
      if (hasVps && !(await staffUser(sb, req))) return json({ error: "Apenas a equipe pode lançar VPS" }, 403);
      if (hasVps && parts.every((p: any) => String(p?.method) === "vps")) return json({ error: "Inclua ao menos uma forma para a diferença" }, 400);
      // Desconto Pix: mesmo percentual do checkout do pedido (app_settings); links do PDV não têm desconto Pix.
      // Pedido com cashback não ganha o desconto extra de Pix (desconto em dobro).
      let pixPct = 0;
      if (orderId && !hasVps) {
        const { data: ord } = await sb.from("orders").select("cashback_id, cashback_amount, voucher_id, voucher_amount, event_id, products, discount_type, discount_value, free_shipping, shipping_cost").eq("id", orderId).maybeSingle();
        const hasCashback = !!ord?.cashback_id || Number(ord?.cashback_amount || 0) > 0 || !!ord?.voucher_id || Number(ord?.voucher_amount || 0) > 0;
        if (!hasCashback) {
          const { data: st } = await sb.from("app_settings").select("value").eq("key", "pix_discount_percent").maybeSingle();
          pixPct = Math.min(20, Math.max(0, parseFloat(String(st?.value ?? 0)) || 0));
          pixPct = (await offerPixInfo(sb, ord, pixPct)).pct;
        }
      }
      const rows = [];
      let sum = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const method = String(p.method);
        if (!["pix", "credit", "debit", "vps"].includes(method)) return json({ error: `Parte ${i + 1}: forma inválida` }, 400);
        const amount = r2(Number(p.amount));
        if (!(amount >= 1)) return json({ error: `Parte ${i + 1}: valor mínimo R$ 1,00` }, 400);
        const inst = method === "credit" ? Math.floor(Number(p.installments || 1)) : 1;
        if (inst < 1 || inst > 12) return json({ error: `Parte ${i + 1}: parcelas inválidas` }, 400);
        const discount = method === "pix" ? r2(amount * pixPct / 100) : 0;
        sum = r2(sum + amount);
        rows.push({
          order_id: orderId ?? null, sale_id: saleId ?? null, seq: i + 1, method, amount,
          discount_amount: discount, charge_amount: r2(amount - discount), installments: inst,
          vps_reference: method === "vps" ? (String(p.reference || "").trim().slice(0, 120) || null) : null,
        });
      }
      if (Math.abs(sum - total) > 0.009) return json({ error: "A soma das partes precisa ser igual ao total" }, 400);
      const { data: existing } = await listParts(sb, orderId, saleId);
      if ((existing || []).some((p: any) => p.status === "approved")) return json({ error: "Já existe parte paga — divisão travada" }, 409);
      if ((existing || []).some((p: any) => p.method === "vps") && !(await staffUser(sb, req))) return json({ error: "Divisão com VPS só pode ser alterada pela equipe" }, 403);
      const del = sb.from("payment_splits").delete();
      await (orderId ? del.eq("order_id", orderId) : del.eq("sale_id", saleId));
      const { error } = await sb.from("payment_splits").insert(rows);
      if (error) return json({ error: error.message }, 400);
      const { data } = await listParts(sb, orderId, saleId);
      return json({ parts: data || [] });
    }

    // ── clear: volta ao pagamento normal (só sem parte paga) ──
    if (action === "clear") {
      if (!orderId && !saleId) return json({ error: "orderId ou saleId obrigatório" }, 400);
      const { data: existing } = await listParts(sb, orderId, saleId);
      if ((existing || []).some((p: any) => p.status === "approved")) return json({ error: "Já existe parte paga" }, 409);
      if ((existing || []).some((p: any) => p.method === "vps") && !(await staffUser(sb, req))) return json({ error: "Divisão com VPS só pode ser alterada pela equipe" }, 403);
      const del = sb.from("payment_splits").delete();
      await (orderId ? del.eq("order_id", orderId) : del.eq("sale_id", saleId));
      return json({ ok: true });
    }

    // ── create_pix: Pix só desta parte ──
    if (action === "create_pix") {
      const s = await loadSplit(sb, body.splitId);
      if (s.method !== "pix") return json({ error: "Esta parte não é Pix" }, 400);
      if (s.status === "approved") return json({ error: "Parte já paga", already_paid: true }, 409);
      const tgt = await isTargetPaid(sb, s.order_id ?? undefined, s.sale_id ?? undefined);
      if (tgt.paid) return json({ error: "Pedido já pago", already_paid: true }, 409);
      { const refused = await offerPartCheck(sb, s, (tgt as any).products); if (refused) return refused; }
      const acc = await getActiveMpAccount(sb);
      if (!acc) return json({ error: "Mercado Pago indisponível" }, 503);
      const payer = body.payer || {};
      const cpf = String(payer.cpf || "").replace(/\D/g, "");
      const name = String(payer.name || "Cliente").trim().split(/\s+/);
      const mpBody = {
        transaction_amount: Number(s.charge_amount),
        payment_method_id: "pix",
        description: `Banana Calçados — Pedido #${String(s.order_id || s.sale_id).substring(0, 8)} (parte ${s.seq})`,
        external_reference: `${SPLIT_REF_PREFIX}${s.id}`,
        notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/payment-webhook?gateway=mercadopago`,
        date_of_expiration: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        payer: {
          email: acc.is_sandbox ? "test@testuser.com" : (payer.email || `${cpf || "cliente"}@cliente.bananacalcados.com.br`),
          first_name: name[0] || "Cliente",
          last_name: name.slice(1).join(" ") || ".",
          ...(cpf.length === 11 ? { identification: { type: "CPF", number: cpf } } : {}),
        },
      };
      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: buildMpHeaders({ accessToken: acc.access_token, idempotencyKey: `split-pix-${s.id}-${Date.now()}` }),
        body: JSON.stringify(mpBody),
      });
      const mp = await res.json();
      if (!res.ok) return json({ error: mp?.message || "Falha ao gerar Pix" }, 400);
      await sb.from("payment_splits").update({ gateway: "mercadopago", gateway_tx_id: String(mp.id), status: "pending" }).eq("id", s.id);
      const t = mp.point_of_interaction?.transaction_data;
      return json({ paymentId: String(mp.id), qrCode: t?.qr_code || null, qrCodeBase64: t?.qr_code_base64 || null, expirationDate: mp.date_of_expiration || null });
    }

    // ── check: consulta o pagamento da parte ──
    if (action === "check") {
      const s = await loadSplit(sb, body.splitId);
      if (s.status === "approved") return json({ status: "approved" });
      if (!s.gateway_tx_id) return json({ status: "pending" });
      const acc = (await getMpAccountByPaymentId(sb, s.gateway_tx_id)) || (await getActiveMpAccount(sb));
      if (!acc) return json({ status: "pending" });
      const r = await mpGetPayment(acc.access_token, s.gateway_tx_id);
      const mp = await r.json();
      if (mp?.status === "approved" && String(mp.external_reference) === `${SPLIT_REF_PREFIX}${s.id}`) {
        const out = await approveSplitPart(sb, s.id, "mercadopago", String(mp.id));
        return json({ status: "approved", ...out });
      }
      return json({ status: mp?.status || "pending" });
    }

    // ── charge_card: crédito/débito só desta parte (token do MercadoPago.JS) ──
    if (action === "charge_card") {
      const s = await loadSplit(sb, body.splitId);
      if (s.method === "pix" || s.method === "vps") return json({ error: "Esta parte não é cartão" }, 400);
      if (s.status === "approved") return json({ error: "Parte já paga", already_paid: true }, 409);
      const tgt = await isTargetPaid(sb, s.order_id ?? undefined, s.sale_id ?? undefined);
      if (tgt.paid) return json({ error: "Pedido já pago", already_paid: true }, 409);
      if (!body.mpCardToken || !body.mpPaymentMethodId) return json({ error: "Dados do cartão inválidos" }, 400);
      { const refused = await offerPartCheck(sb, s, (tgt as any).products); if (refused) return refused; }
      const acc = await getActiveMpAccount(sb);
      if (!acc) return json({ error: "Mercado Pago indisponível" }, 503);
      const c = body.customer || {};
      const cpf = String(c.cpf || "").replace(/\D/g, "");
      const name = String(c.name || "Cliente").trim().split(/\s+/);
      const isDebit = s.method === "debit";
      const mpBody: Record<string, unknown> = {
        transaction_amount: Number(s.charge_amount),
        token: body.mpCardToken,
        payment_method_id: body.mpPaymentMethodId,
        // Cliente pode escolher de 1x até o teto combinado na divisão.
        installments: isDebit ? 1 : Math.min(Math.max(1, Math.floor(Number(body.installments) || s.installments || 1)), Math.max(Number(s.installments) || 1, 6)),
        binary_mode: true,
        capture: true,
        statement_descriptor: "BANANACALCAD",
        description: `Banana Calçados — Pedido #${String(s.order_id || s.sale_id).substring(0, 8)} (parte ${s.seq})`,
        external_reference: `${SPLIT_REF_PREFIX}${s.id}`,
        notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/payment-webhook?gateway=mercadopago`,
        payer: {
          email: acc.is_sandbox ? "test@testuser.com" : (c.email || `${cpf}@cliente.bananacalcados.com.br`),
          first_name: name[0] || "Cliente",
          last_name: name.slice(1).join(" ") || ".",
          ...(cpf.length === 11 ? { identification: { type: "CPF", number: cpf } } : {}),
        },
        ...(body.mpIssuerId ? { issuer_id: body.mpIssuerId } : {}),
      };
      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: buildMpHeaders({
          accessToken: acc.access_token,
          idempotencyKey: `split-card-${s.id}-${String(body.attemptId || crypto.randomUUID())}`,
          deviceId: body.mpDeviceId,
        }),
        body: JSON.stringify(mpBody),
      });
      const mp = await res.json();
      if (mp?.id) await sb.from("payment_splits").update({ gateway: "mercadopago", gateway_tx_id: String(mp.id) }).eq("id", s.id);
      if (res.ok && mp?.status === "approved") {
        const out = await approveSplitPart(sb, s.id, "mercadopago", String(mp.id));
        return json({ success: true, ...out });
      }
      // parte continua pendente: a cliente pode tentar outro cartão
      return json({ success: false, error: mp?.status_detail || mp?.message || "Pagamento recusado" });
    }

    // ── confirm_vps: equipe confere o voucher VPS recebido (sem integração) ──
    if (action === "confirm_vps") {
      const u = await staffUser(sb, req);
      if (!u) return json({ error: "Apenas a equipe pode conferir VPS" }, 403);
      const s = await loadSplit(sb, body.splitId);
      if (s.method !== "vps") return json({ error: "Esta parte não é VPS" }, 400);
      if (s.status === "approved") return json({ status: "approved", already: true });
      const ref = String(body.reference || s.vps_reference || "").trim().slice(0, 120);
      await sb.from("payment_splits").update({ vps_reference: ref || null, vps_confirmed_by: u.id, vps_confirmed_at: new Date().toISOString() }).eq("id", s.id);
      const out = await approveSplitPart(sb, s.id, "vps", ref || `vps-${s.id}`);
      console.log("[split-payment] vps confirmed", s.id, "by", u.id);
      return json({ status: "approved", ...out });
    }

    // ── refund: equipe estorna uma parte paga (só enquanto o pedido NÃO está 100% pago) ──
    if (action === "refund") {
      const staff = await staffUser(sb, req);
      const u = { user: staff };
      if (!u?.user) return json({ error: "Apenas a equipe pode estornar" }, 403);
      const s = await loadSplit(sb, body.splitId);
      if (s.status !== "approved") return json({ error: "Esta parte não está paga" }, 400);
      const tgt = await isTargetPaid(sb, s.order_id ?? undefined, s.sale_id ?? undefined);
      if (tgt.paid) return json({ error: "Pedido já está pago por completo — use o cancelamento da venda" }, 409);
      if (s.gateway !== "mercadopago" || !s.gateway_tx_id) return json({ error: "Estorno automático só para Mercado Pago" }, 400);
      const acc = (await getMpAccountByPaymentId(sb, s.gateway_tx_id)) || (await getActiveMpAccount(sb));
      if (!acc) return json({ error: "Mercado Pago indisponível" }, 503);
      const res = await fetch(`https://api.mercadopago.com/v1/payments/${s.gateway_tx_id}/refunds`, {
        method: "POST",
        headers: buildMpHeaders({ accessToken: acc.access_token, idempotencyKey: `split-refund-${s.id}` }),
        body: JSON.stringify({}),
      });
      const mp = await res.json().catch(() => ({}));
      if (!res.ok) return json({ error: mp?.message || "Estorno recusado pelo Mercado Pago" }, 400);
      await sb.from("payment_splits").update({ status: "refunded" }).eq("id", s.id);
      console.log("[split-payment] refund", s.id, "by", u.user.id);
      return json({ ok: true });
    }

    return json({ error: "Ação inválida" }, 400);
  } catch (e) {
    console.error("[split-payment]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
}));
