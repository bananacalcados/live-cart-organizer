// Contestação de chargeback do Mercado Pago pelo sistema: arquivos (bucket privado, por caso),
// explicação, dados confirmados do cliente, carta em PDF e o envio — que só pode acontecer UMA vez.
// Só admin ou módulo "estornos". O token do Mercado Pago nunca sai do servidor.
// Envio: reconsulta o caso (precisa estar "pending"), reserva o envio no banco (um só por vez),
// usa chave de idempotência estável e nunca reenvia sozinho quando a resposta é incerta.
import { withAccessLog, verifiedIdentity } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { loadMpCase, syncMpChargeback } from "../_shared/mp-chargeback.ts";
import { loadChargebackContext, loadDanfePdf, fetchCorreiosAr, type CbContext } from "../_shared/chargeback-context.ts";
import { addressLine, buildLetterPdf, buildOrderPdf, buildTrackingPdf, defaultDisputeText } from "../_shared/chargeback-pdf.ts";
import { CB_BUCKET, LETTER_NAME, listDisputeFiles, safeFileName, type StoredFile } from "../_shared/chargeback-files.ts";
import {
  checkDisputeFiles, disputeIdempotencyKey, MP_DOC_MAX_BYTES, MP_DOC_MAX_FILES, MP_DOC_TYPES,
  postDisputeDocumentation, sniffDocType, type DisputeFile,
} from "../_shared/mp-chargeback-dispute.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "https://esm.sh/zod@3.25.76";

const uuid = z.string().uuid();
const fileName = z.string().min(1).max(120).regex(/^[A-Za-z0-9._-]+$/);
const Customer = z.object({
  name: z.string().trim().max(160), cpf: z.string().trim().max(20), phone: z.string().trim().max(30),
  email: z.string().trim().max(160), address: z.string().trim().max(400),
});
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), id: uuid, text: z.string().max(6000).optional(), customer: Customer.optional(), confirm: z.boolean().optional() }),
  z.object({ action: z.literal("add_auto"), id: uuid }),
  z.object({ action: z.literal("upload_url"), id: uuid, name: z.string().min(1).max(200), type: z.enum(MP_DOC_TYPES), size: z.number().int().min(1).max(MP_DOC_MAX_BYTES) }),
  z.object({ action: z.literal("register_file"), id: uuid, name: fileName }),
  z.object({ action: z.literal("remove_file"), id: uuid, name: fileName }),
  z.object({ action: z.literal("file_url"), id: uuid, name: fileName }),
  z.object({ action: z.literal("letter_preview"), id: uuid }),
  z.object({ action: z.literal("send"), id: uuid, confirm: z.literal(true), dry_run: z.boolean().optional() }),
]);

// A carta entra como primeiro arquivo: reserva uma vaga e um pouco de espaço para ela.
const LETTER_RESERVE = 300 * 1024;
const ROOM_FILES = MP_DOC_MAX_FILES - 1;
const ROOM_BYTES = MP_DOC_MAX_BYTES - LETTER_RESERVE;

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});
const fail = (error: string, status = 400, extra: Record<string, unknown> = {}) => reply({ ok: false, error, ...extra }, status);
const toB64 = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const DOC_STATUS_LABEL: Record<string, string> = {
  review_pending: "a documentação já foi enviada e está em análise", valid: "a documentação já foi analisada e aceita",
  invalid: "a documentação já foi analisada e recusada", not_supplied: "o prazo para enviar documentos acabou",
  not_applicable: "o Mercado Pago não aceita documentos neste caso",
};

async function letterFor(ctx: CbContext, files: StoredFile[]) {
  const c = ctx.cb.dispute_customer || {};
  return await buildLetterPdf(ctx.doc, {
    text: String(ctx.cb.dispute_text || "").trim() || defaultDisputeText(ctx.doc, files.map((f) => f.label)),
    customer: {
      name: c.name ?? ctx.doc.customer.name, cpf: c.cpf ?? ctx.doc.customer.cpf, phone: c.phone ?? ctx.doc.customer.phone,
      email: c.email ?? ctx.doc.customer.email, address: c.address ?? addressLine(ctx.doc.address),
    },
    attachments: ["Carta de contestação (este documento)", ...files.map((f) => f.label)],
  });
}

Deno.serve(withAccessLog("mp-chargeback-dispute", async (req) => {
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
    const store = db.storage.from(CB_BUCKET);

    const { data: row } = await db.from("chargebacks")
      .select("id, mp_case_id, mp_payment_id, mp_account_id, dispute_status, dispute_text, dispute_customer, dispute_attempt, customer_name, source_order_name")
      .eq("id", input.id).maybeSingle();
    if (!row) return fail("Chargeback não encontrado", 404);
    const locked = row.dispute_status === "sending" || row.dispute_status === "sent";
    const event = (action: string, note: string, extra: Record<string, unknown> = {}) => db.from("chargeback_events").insert({
      chargeback_id: row.id, action, note, actor_id: actor, customer_name_snapshot: row.customer_name, order_name_snapshot: row.source_order_name, ...extra,
    });

    if (input.action === "file_url") {
      const files = await listDisputeFiles(db, row.id, true);
      const f = files.find((x) => x.name === input.name);
      if (!f) return fail("Arquivo não encontrado", 404);
      const { data, error } = await store.createSignedUrl(f.path, 180, { download: f.name });
      if (error || !data?.signedUrl) return fail("Não foi possível abrir o arquivo", 500);
      return reply({ ok: true, url: data.signedUrl });
    }

    if (input.action === "letter_preview") {
      const ctx = await loadChargebackContext(db, row.id, { freshTracking: true });
      if (!ctx) return fail("Chargeback não encontrado", 404);
      const bytes = await letterFor(ctx, await listDisputeFiles(db, row.id));
      return reply({ ok: true, filename: "carta-de-contestacao.pdf", content_type: "application/pdf", base64: toB64(bytes), size: bytes.length });
    }

    if (input.action !== "send" && locked) return fail("A contestação deste caso já foi enviada e não pode mais ser alterada.", 409);

    if (input.action === "save") {
      const patch: Record<string, unknown> = {};
      if (input.text !== undefined) patch.dispute_text = input.text;
      if (input.customer) {
        patch.dispute_customer = input.confirm
          ? { ...input.customer, confirmed_at: new Date().toISOString(), confirmed_by: actor }
          : { ...input.customer, confirmed_at: null, confirmed_by: null };
      } else if (input.confirm) return fail("Informe os dados do cliente para confirmar.");
      if (!row.dispute_status) patch.dispute_status = "draft";
      if (Object.keys(patch).length === 0) return reply({ ok: true });
      const { error } = await db.from("chargebacks").update(patch).eq("id", row.id).or("dispute_status.is.null,dispute_status.in.(draft,failed)");
      if (error) throw new Error(error.message);
      return reply({ ok: true, customer: patch.dispute_customer ?? row.dispute_customer });
    }

    if (input.action === "upload_url") {
      const files = await listDisputeFiles(db, row.id);
      if (files.length >= ROOM_FILES) return fail(`Limite de ${MP_DOC_MAX_FILES} arquivos atingido (a carta de contestação ocupa uma vaga).`);
      const total = files.reduce((s, f) => s + f.size, 0);
      if (total + input.size > ROOM_BYTES) return fail("Este arquivo passa do limite de 10 MB no total. Reduza as imagens ou remova algum arquivo.", 400, { over_limit: true });
      const ext = input.type === "application/pdf" ? ".pdf" : input.type === "image/png" ? ".png" : ".jpg";
      const base = safeFileName(input.name).replace(/\.[A-Za-z0-9]+$/, "");
      const name = `m${Date.now()}-${base}${ext}`;
      const { data, error } = await store.createSignedUploadUrl(`${row.id}/${name}`);
      if (error || !data?.token) return fail("Não foi possível preparar o envio do arquivo", 500);
      return reply({ ok: true, name, path: `${row.id}/${name}`, token: data.token });
    }

    if (input.action === "register_file") {
      const path = `${row.id}/${input.name}`;
      const { data: blob } = await store.download(path);
      if (!blob) return fail("Arquivo não chegou ao servidor. Tente de novo.", 404);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const files = await listDisputeFiles(db, row.id);
      const total = files.reduce((s, f) => s + f.size, 0);
      const real = sniffDocType(bytes);
      const problem = !real ? "O arquivo não é um JPG, PNG ou PDF de verdade."
        : files.length > ROOM_FILES ? `Limite de ${MP_DOC_MAX_FILES} arquivos atingido (a carta ocupa uma vaga).`
        : total > ROOM_BYTES ? "Os arquivos passaram do limite de 10 MB no total." : null;
      if (problem) { await store.remove([path]); return fail(problem); }
      if (!row.dispute_status) await db.from("chargebacks").update({ dispute_status: "draft" }).eq("id", row.id).is("dispute_status", null);
      return reply({ ok: true, files });
    }

    if (input.action === "remove_file") {
      if (input.name === LETTER_NAME) return fail("A carta é gerada pelo sistema.");
      const { error } = await store.remove([`${row.id}/${input.name}`]);
      if (error) throw new Error(error.message);
      return reply({ ok: true, files: await listDisputeFiles(db, row.id) });
    }

    if (input.action === "add_auto") {
      const ctx = await loadChargebackContext(db, row.id, { freshTracking: true });
      if (!ctx) return fail("Chargeback não encontrado", 404);
      if (!ctx.sale && !ctx.cb.order_id) return fail("Vincule a venda antes de anexar os documentos.");
      const wanted: Array<{ name: string; type: string; bytes: Uint8Array }> = [];
      const skipped: string[] = [];
      wanted.push({ name: "auto-pedido.pdf", type: "application/pdf", bytes: await buildOrderPdf(ctx.doc) });
      const danfe = await loadDanfePdf(db, ctx);
      if ("error" in danfe) skipped.push(danfe.error); else wanted.push({ name: "auto-nota-fiscal.pdf", type: "application/pdf", bytes: danfe.bytes });
      if (ctx.doc.shipment) wanted.push({ name: "auto-rastreio.pdf", type: "application/pdf", bytes: await buildTrackingPdf(ctx.doc) });
      else skipped.push("Esta venda não tem envio registrado, então não há rastreio para anexar.");
      if (ctx.trackingNote) skipped.push(ctx.trackingNote);
      if (ctx.correiosNative && ctx.doc.shipment?.code && ctx.doc.shipment.delivered_at) {
        const ar = await fetchCorreiosAr(db, ctx.doc.shipment.code.toUpperCase());
        if (ar.image) {
          const bytes = fromB64(ar.image.base64);
          const real = sniffDocType(bytes);
          if (real) wanted.push({ name: `auto-comprovante-recebimento.${real === "application/pdf" ? "pdf" : real === "image/png" ? "png" : "jpg"}`, type: real, bytes });
          else skipped.push("Os Correios devolveram um comprovante em formato que o Mercado Pago não aceita.");
        } else skipped.push("Os Correios não fornecem comprovante assinado pela API para este envio; o rastreio com o evento de entrega vai no lugar.");
      } else if (ctx.doc.shipment && !ctx.doc.shipment.pickup) {
        skipped.push(ctx.doc.shipment.delivered_at
          ? "Comprovante assinado só existe para envios pelo contrato dos Correios da loja; o rastreio com o evento de entrega vai no lugar."
          : "A transportadora ainda não registrou a entrega; o rastreio vai com o histórico até agora.");
      }
      const current = (await listDisputeFiles(db, row.id)).filter((f) => !wanted.some((w) => w.name === f.name) && !(f.kind === "auto" && f.name.startsWith("auto-comprovante-recebimento")));
      let count = current.length, total = current.reduce((s, f) => s + f.size, 0);
      const stale = (await listDisputeFiles(db, row.id)).filter((f) => f.kind === "auto" && f.name.startsWith("auto-comprovante-recebimento") && !wanted.some((w) => w.name === f.name));
      if (stale.length) await store.remove(stale.map((f) => f.path));
      for (const w of wanted) {
        if (count + 1 > ROOM_FILES || total + w.bytes.length > ROOM_BYTES) { skipped.push(`"${w.name}" não coube no limite de ${MP_DOC_MAX_FILES} arquivos / 10 MB.`); continue; }
        const { error } = await store.upload(`${row.id}/${w.name}`, w.bytes, { contentType: w.type, upsert: true });
        if (error) { skipped.push(`Não foi possível guardar "${w.name}".`); continue; }
        count++; total += w.bytes.length;
      }
      if (!row.dispute_status) await db.from("chargebacks").update({ dispute_status: "draft" }).eq("id", row.id).is("dispute_status", null);
      return reply({ ok: true, files: await listDisputeFiles(db, row.id), skipped });
    }

    // ───────── envio ─────────
    if (row.dispute_status === "sent") return fail("A contestação deste caso já foi enviada.", 409);
    if (row.dispute_status === "sending") return fail("Já existe um envio em andamento para este caso. Use \"Atualizar agora\" para conferir o resultado.", 409);
    if (!row.mp_case_id) return fail("Informe o número do caso no Mercado Pago antes de enviar a contestação.");
    if (!row.dispute_customer?.confirmed_at) return fail("Confirme os dados do cliente antes de enviar.");
    if (String(row.dispute_text || "").trim().length < 30) return fail("Escreva a explicação do caso (pelo menos uma frase completa).");
    const stored = await listDisputeFiles(db, row.id);
    if (stored.length === 0) return fail("Adicione pelo menos um documento além da carta.");

    const mpCase = await loadMpCase(db, row.mp_case_id, row.mp_account_id);
    if (!mpCase) return fail("Não foi possível consultar o caso no Mercado Pago agora. Nada foi enviado.", 502);
    const docStatus = String(mpCase.data?.documentation_status || "");
    if (docStatus !== "pending") {
      await syncMpChargeback(db, { caseId: row.mp_case_id, paymentId: row.mp_payment_id || undefined }).catch(() => null);
      return fail(`O Mercado Pago não aceita documentos para este caso agora: ${DOC_STATUS_LABEL[docStatus] || `situação "${docStatus || "desconhecida"}"`}.`, 409);
    }

    const ctx = await loadChargebackContext(db, row.id, { freshTracking: true });
    if (!ctx) return fail("Chargeback não encontrado", 404);
    const letter = await letterFor(ctx, stored);
    const files: DisputeFile[] = [{ name: "01-carta-de-contestacao.pdf", type: "application/pdf", bytes: letter }];
    const snapshot: Array<Record<string, unknown>> = [{ name: files[0].name, label: "Carta de contestação", stored: LETTER_NAME, size: letter.length, type: "application/pdf" }];
    for (const [i, f] of stored.entries()) {
      const { data: blob } = await store.download(f.path);
      if (!blob) return fail(`Não foi possível ler "${f.label}". Nada foi enviado.`, 500);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const type = sniffDocType(bytes);
      if (!type) return fail(`"${f.label}" não é JPG, PNG nem PDF. Remova o arquivo e tente de novo.`);
      const ext = type === "application/pdf" ? "pdf" : type === "image/png" ? "png" : "jpg";
      const name = `${String(i + 2).padStart(2, "0")}-${safeFileName(f.label).replace(/\.[A-Za-z0-9]+$/, "")}.${ext}`;
      files.push({ name, type, bytes });
      snapshot.push({ name, label: f.label, stored: f.name, size: bytes.length, type });
    }
    const check = checkDisputeFiles(files.map((f) => ({ name: f.name, type: f.type, size: f.bytes.length })));
    if (!check.ok) return fail(check.error);

    if (input.dry_run) {
      return reply({ ok: true, dry_run: true, case_id: row.mp_case_id, documentation_status: docStatus, files: snapshot, total_bytes: check.total,
        idempotency_key: disputeIdempotencyKey(row.id, row.dispute_attempt || 0) });
    }

    // Reserva: só um envio por caso passa daqui.
    const { data: claimed, error: claimError } = await db.from("chargebacks")
      .update({ dispute_status: "sending", dispute_claimed_at: new Date().toISOString() })
      .eq("id", row.id).or("dispute_status.is.null,dispute_status.in.(draft,failed)").select("id, dispute_attempt");
    if (claimError) throw new Error(claimError.message);
    if (!claimed?.length) return fail("Outro envio deste caso já está em andamento.", 409);
    const attempt = Number(claimed[0].dispute_attempt) || 0;
    await store.upload(`${row.id}/${LETTER_NAME}`, letter, { contentType: "application/pdf", upsert: true });

    const outcome = await postDisputeDocumentation({
      caseId: row.mp_case_id, accessToken: mpCase.account.access_token, sellerId: mpCase.sellerId,
      idempotencyKey: disputeIdempotencyKey(row.id, attempt), files,
    });
    const response = { kind: outcome.kind, status: outcome.status, body: outcome.body, at: new Date().toISOString() };

    if (outcome.kind === "sent") {
      await db.from("chargebacks").update({
        dispute_status: "sent", dispute_sent_at: new Date().toISOString(), dispute_sent_by: actor, dispute_files: snapshot,
        dispute_response: response, documentation_status: "review_pending",
      }).eq("id", row.id).eq("dispute_status", "sending");
      await event("dispute_sent", `Contestação enviada ao Mercado Pago com ${files.length} arquivo(s)`, { to_value: "review_pending" });
      await syncMpChargeback(db, { caseId: row.mp_case_id, paymentId: row.mp_payment_id || undefined }).catch(() => null);
      return reply({ ok: true, sent: true, files: snapshot });
    }
    if (outcome.kind === "rejected" && outcome.already_submitted) {
      // O Mercado Pago já tinha os documentos (envio anterior sem resposta): conta como enviada.
      await db.from("chargebacks").update({
        dispute_status: "sent", dispute_sent_at: new Date().toISOString(), dispute_sent_by: actor, dispute_files: snapshot, dispute_response: response,
      }).eq("id", row.id).eq("dispute_status", "sending");
      await event("dispute_sent", "Mercado Pago informou que a documentação deste caso já tinha sido recebida");
      await syncMpChargeback(db, { caseId: row.mp_case_id, paymentId: row.mp_payment_id || undefined }).catch(() => null);
      return reply({ ok: true, sent: true, already_submitted: true, files: snapshot });
    }
    if (outcome.kind === "rejected") {
      await db.from("chargebacks").update({ dispute_status: "failed", dispute_response: response, dispute_attempt: attempt + 1 })
        .eq("id", row.id).eq("dispute_status", "sending");
      await event("dispute_failed", `Mercado Pago recusou o envio (HTTP ${outcome.status})`);
      await syncMpChargeback(db, { caseId: row.mp_case_id, paymentId: row.mp_payment_id || undefined }).catch(() => null);
      return fail("O Mercado Pago recusou o envio. Nada foi recebido; confira os arquivos e tente de novo.", 409, { mp_status: outcome.status });
    }
    // Resposta incerta: fica reservado; não reenviar sozinho.
    await db.from("chargebacks").update({ dispute_response: response }).eq("id", row.id).eq("dispute_status", "sending");
    await event("dispute_uncertain", "Envio sem resposta do Mercado Pago; conferir com \"Atualizar agora\" antes de tentar de novo");
    return fail("O Mercado Pago não respondeu. Não sabemos se recebeu: aguarde 2 minutos e use \"Atualizar agora\" para conferir antes de tentar de novo.", 504, { uncertain: true });
  } catch (error) {
    console.error("mp-chargeback-dispute", error instanceof Error ? error.message : "erro");
    return fail("Não foi possível concluir. Tente de novo em instantes.", 500);
  }
}));
