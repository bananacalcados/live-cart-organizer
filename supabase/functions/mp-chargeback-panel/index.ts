// Aba Chargeback (PDV > Expedição): detalhe do caso, documentos prontos para o Mercado Pago,
// vínculo manual de venda, número do caso e atualização. Só admin ou módulo "estornos".
// A lista e o contador são lidos direto pela tela (paginados no servidor); aqui fica o que
// precisa de dados de venda, nota, rastreio ou da API do Mercado Pago.
import { withAccessLog, verifiedIdentity } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { syncMpChargeback } from "../_shared/mp-chargeback.ts";
import { loadChargebackContext, loadDanfePdf, fetchCorreiosAr } from "../_shared/chargeback-context.ts";
import { buildOrderPdf, buildTrackingPdf, defaultDisputeText, addressLine } from "../_shared/chargeback-pdf.ts";
import { MP_DOC_MAX_BYTES, MP_DOC_MAX_FILES } from "../_shared/mp-chargeback-dispute.ts";
import { CB_BUCKET, listDisputeFiles } from "../_shared/chargeback-files.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "https://esm.sh/zod@3.25.76";

const uuid = z.string().uuid();
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("detail"), id: uuid }),
  z.object({ action: z.literal("document"), id: uuid, kind: z.enum(["order", "danfe", "tracking", "proof"]) }),
  z.object({ action: z.literal("search_sales"), q: z.string().trim().min(3).max(80) }),
  z.object({ action: z.literal("link_sale"), id: uuid, sale_id: uuid }),
  z.object({ action: z.literal("set_case"), id: uuid, case_id: z.string().regex(/^\d{5,30}$/) }),
  z.object({ action: z.literal("refresh"), id: uuid }),
]);

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const fail = (error: string, status = 400) => reply({ ok: false, error }, status);
const toB64 = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const slug = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "caso";

Deno.serve(withAccessLog("mp-chargeback-panel", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return fail("Método não permitido", 405);
  const denied = await requireStaffOrInternal(req, ["estornos"]);
  if (denied) return denied;
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return reply({ ok: false, error: "Pedido inválido", fields: parsed.error.flatten().fieldErrors }, 400);
    const input = parsed.data;
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const actor = (await verifiedIdentity(req))?.userId ?? null;

    if (input.action === "search_sales") {
      const q = input.q;
      const digits = q.replace(/\D/g, "");
      const cols = "id, customer_name, customer_phone, total, created_at, sale_type, payment_method, tiny_order_number, tracking_code, status";
      let query = db.from("pos_sales").select(cols).order("created_at", { ascending: false }).limit(20);
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q)) {
        query = query.or(`id.eq.${q},source_order_id.eq.${q}`);
      } else if (digits.length >= 8 && digits.length === q.replace(/[\s().+-]/g, "").length) {
        const filters = [`phone_suffix8.eq.${digits.slice(-8)}`];
        if (digits.length === 11) {
          const { data: cu } = await db.from("customers_unified").select("id").eq("cpf", digits).limit(3);
          const ids = (cu || []).map((c: any) => c.id);
          if (ids.length) filters.push(`customer_unified_id.in.(${ids.join(",")})`);
        }
        query = query.or(filters.join(","));
      } else if (digits.length >= 1 && digits.length === q.length) {
        query = query.eq("tiny_order_number", digits);
      } else {
        const safe = q.replace(/[%_,()\\]/g, " ").trim();
        if (safe.length < 3) return reply({ ok: true, rows: [] });
        query = query.ilike("customer_name", `%${safe}%`);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      return reply({ ok: true, rows: data || [] });
    }

    if (input.action === "link_sale") {
      const { data: row } = await db.from("chargebacks").select("id, mp_case_id, mp_payment_id, pos_sale_id, order_id, customer_name, source_order_name").eq("id", input.id).maybeSingle();
      if (!row) return fail("Chargeback não encontrado", 404);
      if (row.pos_sale_id || row.order_id) return fail("Este chargeback já tem venda vinculada.");
      const { data: sale } = await db.from("pos_sales").select("id, source_order_id").eq("id", input.sale_id).maybeSingle();
      if (!sale) return fail("Venda não encontrada", 404);
      // Já existe um lançamento à mão para esta venda? Une os dois em vez de criar duplicidade.
      const twinFilter = [`pos_sale_id.eq.${sale.id}`, sale.source_order_id ? `order_id.eq.${sale.source_order_id}` : ""].filter(Boolean).join(",");
      const { data: twins } = await db.from("chargebacks").select("id, mp_case_id, mp_payment_id").or(twinFilter).neq("id", row.id).order("created_at").limit(5);
      const manualTwin = (twins || []).find((t: any) => !t.mp_case_id && !t.mp_payment_id);
      if ((twins || []).length && !manualTwin) return fail("Esta venda já tem outro chargeback do Mercado Pago registrado.");
      if (manualTwin) {
        const { data: kept, error } = await db.rpc("chargeback_merge_into", { p_keep: manualTwin.id, p_drop: row.id, p_actor: actor });
        if (error) return fail(error.message);
        // Os arquivos já anexados acompanham o registro que ficou.
        let filesLeft = 0;
        const store = db.storage.from(CB_BUCKET);
        const { data: old } = await store.list(row.id, { limit: 100 });
        for (const f of old || []) {
          if (!f?.name || !f.metadata) continue;
          const { error: moveError } = await store.move(`${row.id}/${f.name}`, `${manualTwin.id}/${f.name}`);
          if (moveError) { filesLeft++; console.error("mp-chargeback-panel move", moveError.message); }
        }
        return reply({ ok: true, id: kept, merged: true, banned: false, files_left: filesLeft });
      }
      if (row.mp_case_id || row.mp_payment_id) {
        // Mesma função da Parte 1: preenche os dados da venda e aplica o bloqueio automático uma única vez.
        const { data, error } = await db.rpc("mp_chargeback_register", { p: { case_id: row.mp_case_id, payment_id: row.mp_payment_id, force_sale_id: sale.id } });
        if (error) return fail(error.message);
        await db.from("chargeback_events").insert({ chargeback_id: row.id, action: "linked", note: "Venda vinculada pela equipe", actor_id: actor, customer_name_snapshot: row.customer_name, order_name_snapshot: row.source_order_name });
        return reply({ ok: true, id: row.id, merged: false, banned: !!data?.banned, ban_error: data?.ban_error ?? null });
      }
      // Lançamento manual sem dados do Mercado Pago: só registra o vínculo (bloqueio segue decisão da equipe).
      const { error } = await db.from("chargebacks").update({ pos_sale_id: sale.id, order_id: sale.source_order_id, match_status: "matched" }).eq("id", row.id);
      if (error) return fail(error.message);
      await db.from("chargeback_events").insert({ chargeback_id: row.id, action: "linked", note: "Venda vinculada pela equipe", actor_id: actor, customer_name_snapshot: row.customer_name, order_name_snapshot: row.source_order_name });
      return reply({ ok: true, id: row.id, merged: false, banned: false });
    }

    if (input.action === "set_case" || input.action === "refresh") {
      const { data: row } = await db.from("chargebacks").select("id, mp_case_id, mp_payment_id, dispute_status, dispute_claimed_at").eq("id", input.id).maybeSingle();
      if (!row) return fail("Chargeback não encontrado", 404);
      let caseId = row.mp_case_id as string | null;
      if (input.action === "set_case") {
        if (row.mp_case_id) return fail("Este chargeback já tem número de caso.");
        const { data: other } = await db.from("chargebacks").select("id").eq("mp_case_id", input.case_id).neq("id", row.id).maybeSingle();
        if (other) return fail("Esse número de caso já está em outro chargeback.");
        caseId = input.case_id;
      }
      if (!caseId && !row.mp_payment_id) return fail("Este lançamento não tem número de caso nem de pagamento do Mercado Pago para consultar.");
      const result = await syncMpChargeback(db, {
        caseId: caseId || undefined, paymentId: row.mp_payment_id || undefined,
        expectPaymentId: input.action === "set_case" ? row.mp_payment_id || undefined : undefined,
      });
      if (!result.ok) {
        const msg = result.error === "caso_de_outro_pagamento" ? "Esse caso é de outro pagamento. Confira o número no Mercado Pago."
          : result.error === "caso_nao_encontrado" ? "O Mercado Pago não encontrou esse número de caso nas contas da loja."
          : "Não foi possível consultar o Mercado Pago agora.";
        return fail(msg, result.error?.startsWith("caso_") ? 400 : 502);
      }
      if (result.skipped === "caso_nao_encontrado") return fail("O Mercado Pago não encontrou esse número de caso nas contas da loja.");
      if (input.action === "set_case") {
        await db.from("chargeback_events").insert({ chargeback_id: row.id, action: "case_set", to_value: caseId, note: "Número do caso informado pela equipe", actor_id: actor });
      }
      // Envio que ficou sem resposta: o próprio Mercado Pago diz se recebeu.
      if (row.dispute_status === "sending") {
        const { data: now } = await db.from("chargebacks").select("documentation_status").eq("id", row.id).maybeSingle();
        // Só estes estados provam que o Mercado Pago recebeu documentos.
        const received = ["review_pending", "valid", "invalid"].includes(String(now?.documentation_status || ""));
        const stale = !row.dispute_claimed_at || Date.now() - new Date(row.dispute_claimed_at).getTime() > 120_000;
        if (received) {
          await db.from("chargebacks").update({ dispute_status: "sent", dispute_sent_at: row.dispute_claimed_at || new Date().toISOString() }).eq("id", row.id).eq("dispute_status", "sending");
          await db.from("chargeback_events").insert({ chargeback_id: row.id, action: "dispute_sent", note: "Mercado Pago confirmou o recebimento da documentação", actor_id: actor });
        } else if (stale) {
          await db.from("chargebacks").update({ dispute_status: "failed" }).eq("id", row.id).eq("dispute_status", "sending");
          await db.from("chargeback_events").insert({ chargeback_id: row.id, action: "dispute_failed", note: now?.documentation_status === "pending" ? "Mercado Pago não recebeu a documentação; envio liberado para nova tentativa" : "Mercado Pago não registrou documentação recebida neste caso", actor_id: actor });
        }
      }
      return reply({ ok: true, changed: !!result.changed, skipped: result.skipped ?? null });
    }

    if (input.action === "document") {
      const ctx = await loadChargebackContext(db, input.id, { freshTracking: input.kind === "tracking" || input.kind === "proof" });
      if (!ctx) return fail("Chargeback não encontrado", 404);
      if (!ctx.sale && !ctx.cb.order_id) return fail("Vincule a venda antes de gerar os documentos.");
      const base = `${slug(ctx.doc.order_number)}-${slug(ctx.doc.customer.name)}`;
      if (input.kind === "order") return reply({ ok: true, filename: `pedido-${base}.pdf`, content_type: "application/pdf", base64: toB64(await buildOrderPdf(ctx.doc)) });
      if (input.kind === "danfe") {
        const danfe = await loadDanfePdf(db, ctx);
        if ("error" in danfe) return fail(danfe.error);
        return reply({ ok: true, filename: `nota-fiscal-${slug(danfe.numero)}-${slug(ctx.doc.customer.name)}.pdf`, content_type: "application/pdf", base64: toB64(danfe.bytes) });
      }
      if (input.kind === "tracking") {
        if (!ctx.doc.shipment) return fail("Esta venda não tem envio registrado no sistema.");
        return reply({ ok: true, filename: `rastreio-${base}.pdf`, content_type: "application/pdf", base64: toB64(await buildTrackingPdf(ctx.doc)), note: ctx.trackingNote });
      }
      const code = ctx.doc.shipment?.code?.toUpperCase() || "";
      if (!ctx.correiosNative || !code) return fail("Comprovante de recebimento só existe para envios feitos pelo contrato dos Correios da loja.");
      const ar = await fetchCorreiosAr(db, code);
      if (!ar.image) return reply({ ok: false, error: ar.note, receiver: ctx.doc.shipment?.receiver ?? null });
      const ext = /png/i.test(ar.image.contentType) ? "png" : /pdf/i.test(ar.image.contentType) ? "pdf" : "jpg";
      return reply({ ok: true, filename: `comprovante-recebimento-${code}.${ext}`, content_type: ar.image.contentType, base64: ar.image.base64, receiver: ctx.doc.shipment?.receiver ?? null });
    }

    // detail
    const ctx = await loadChargebackContext(db, input.id);
    if (!ctx) return fail("Chargeback não encontrado", 404);
    const banQuery = ctx.cb.auto_ban_id
      ? db.from("customer_purchase_bans").select("id, reason_category, reason, active, banned_at, banned_by_name, origin").eq("id", ctx.cb.auto_ban_id).maybeSingle()
      : ctx.cb.customer_unified_id
        ? db.from("customer_purchase_bans").select("id, reason_category, reason, active, banned_at, banned_by_name, origin").eq("customer_unified_id", ctx.cb.customer_unified_id).eq("active", true).order("banned_at", { ascending: false }).limit(1).maybeSingle()
        : Promise.resolve({ data: null });
    const [ban, events, files, isAdmin] = await Promise.all([
      banQuery,
      db.from("chargeback_events").select("id, action, from_value, to_value, note, actor_id, created_at").eq("chargeback_id", input.id).order("created_at", { ascending: false }).limit(100),
      listDisputeFiles(db, input.id),
      actor ? db.rpc("has_role", { _user_id: actor, _role: "admin" }) : Promise.resolve({ data: false }),
    ]);
    const actorIds = [...new Set([...(events.data || []).map((e: any) => e.actor_id), ctx.cb.dispute_sent_by].filter(Boolean))];
    const names: Record<string, string> = {};
    if (actorIds.length) {
      const { data: profiles } = await db.from("profiles").select("user_id, display_name").in("user_id", actorIds);
      for (const p of profiles || []) names[p.user_id] = p.display_name || "";
    }
    const { dispute_response: _r, ...cb } = ctx.cb;
    return reply({
      ok: true,
      is_admin: isAdmin.data === true,
      chargeback: cb,
      order: {
        number: ctx.doc.order_number, date: ctx.doc.order_date, origin: ctx.doc.origin, seller: ctx.doc.seller, store: ctx.doc.store,
        items: ctx.doc.items, subtotal: ctx.doc.subtotal, discount: ctx.doc.discount, shipping: ctx.doc.shipping, total: ctx.doc.total,
        payment: ctx.doc.payment, customer: ctx.doc.customer, address: ctx.doc.address, address_line: addressLine(ctx.doc.address),
        has_sale: !!ctx.sale, sale_id: ctx.sale?.id ?? null,
      },
      invoices: ctx.invoices.map((i) => ({ modelo: i.modelo, numero: i.numero, serie: i.serie, chave: i.chave, data: i.data })),
      shipment: ctx.doc.shipment ? { ...ctx.doc.shipment, correios_native: ctx.correiosNative } : null,
      account: ctx.doc.account,
      ban: ban.data ?? null,
      events: (events.data || []).map((e: any) => ({ ...e, actor_name: e.actor_id ? names[e.actor_id] || null : null })),
      dispute: {
        status: ctx.cb.dispute_status, text: ctx.cb.dispute_text, customer: ctx.cb.dispute_customer, sent_at: ctx.cb.dispute_sent_at,
        sent_by_name: ctx.cb.dispute_sent_by ? names[ctx.cb.dispute_sent_by] || null : null,
        sent_files: ctx.cb.dispute_files ?? null, files,
        default_text: defaultDisputeText(ctx.doc),
        default_customer: { ...ctx.doc.customer, address: addressLine(ctx.doc.address) },
        limits: { max_files: MP_DOC_MAX_FILES, max_bytes: MP_DOC_MAX_BYTES },
      },
    });
  } catch (error) {
    console.error("mp-chargeback-panel", error instanceof Error ? error.message : "erro");
    return fail("Não foi possível concluir. Tente de novo em instantes.", 500);
  }
}));
