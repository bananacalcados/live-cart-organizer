// Fecha estornos Pagar.me em processando/verificar. Usado pelo pagarme-webhook
// (charge.refunded / charge.partial_canceled) e pelo worker mercadopago-poll-pending.
// Nunca confia só no aviso: re-consulta a charge na API e só conclui se o valor cancelado atingiu o alvo.
import { pagarmeCheckRefund, pagarmeExecuteRefund } from "./pagarme.ts";
import { runRefundPostActions } from "../refund-post-actions.ts";

const VERIFY_GIVE_UP_MS = 6 * 60 * 60 * 1000;
const now = () => new Date().toISOString();

export async function executePagarme(supabase: any, row: any, userEmail: string | null) {
  const r = await pagarmeExecuteRefund(row);
  if (r.kind === "verificar") {
    await supabase.from("gateway_refunds").update({ status: "verificar", error_message: r.error, mp_response: r.raw ?? null, updated_at: now() }).eq("id", row.id);
    return { ok: false, verificar: true, error: "Falha de comunicação com o Pagar.me. O estorno ficou em verificação — NÃO refaça o estorno; o sistema confere sozinho se ele foi processado." };
  }
  if (r.kind === "failed") {
    await supabase.from("gateway_refunds").update({ status: "falhou", error_message: r.error, mp_response: r.raw ?? null, updated_at: now() }).eq("id", row.id);
    return { ok: false, error: r.error };
  }
  const done = r.kind === "done";
  await supabase.from("gateway_refunds").update({
    status: done ? "concluido" : "processando", refund_id: r.refundId, mp_response: r.raw ?? null,
    error_message: null, completed_at: done ? now() : null, updated_at: now(),
  }).eq("id", row.id);
  if (done) await runRefundPostActions(supabase, row, userEmail);
  return {
    ok: true, status: done ? "concluido" : "processando", gateway_status: r.apiStatus,
    message: done ? `Estorno concluído no Pagar.me (status ${r.apiStatus}).` : `Estorno solicitado no Pagar.me (status ${r.apiStatus}). O sistema acompanha e marca como concluído quando o Pagar.me confirmar.`,
  };
}

export async function closePagarmeRefund(supabase: any, refund: any, rawEvent: any = null): Promise<"done" | "pending" | "failed" | "retry"> {
  const r = await pagarmeCheckRefund(refund);
  if (r === "done") {
    const { data: upd } = await supabase.from("gateway_refunds").update({
      status: "concluido", completed_at: now(), updated_at: now(), error_message: null,
      ...(rawEvent ? { mp_response: { ...(refund.mp_response || {}), webhook_event: rawEvent } } : {}),
    }).eq("id", refund.id).in("status", ["processando", "verificar"]).select("id");
    if (upd && upd.length) await runRefundPostActions(supabase, refund, null);
    return "done";
  }
  if (r === "failed" && refund.status === "processando") {
    await supabase.from("gateway_refunds").update({ status: "falhou", updated_at: now(), error_message: "O Pagar.me informou falha no estorno. Pode solicitar novamente." }).eq("id", refund.id).eq("status", "processando");
    return "failed";
  }
  if (r === "not_refunded" && refund.status === "verificar" && Date.now() - new Date(refund.created_at).getTime() > VERIFY_GIVE_UP_MS) {
    await supabase.from("gateway_refunds").update({ status: "falhou", updated_at: now(), error_message: "O Pagar.me não processou este estorno (conferido após 6 h). Pode solicitar novamente." }).eq("id", refund.id).eq("status", "verificar");
    return "failed";
  }
  return r === "retry" ? "retry" : "pending";
}

export async function closePagarmeRefundsForOrder(supabase: any, pagarmeOrderId: string, rawEvent: any) {
  const { data } = await supabase.from("gateway_refunds").select("*")
    .eq("gateway", "pagarme").eq("payment_id", String(pagarmeOrderId)).in("status", ["processando", "verificar"]).limit(5);
  for (const row of data || []) {
    try { await closePagarmeRefund(supabase, row, rawEvent); } catch (e: any) { console.warn("[pagarme-refund-close]", e?.message); }
  }
}
