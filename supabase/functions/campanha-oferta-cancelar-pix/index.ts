// Ofertas por tamanho: cancela no Mercado Pago o Pix PENDENTE dos carrinhos que perderam o lote.
// Chamada só de dentro (gatilho do último par pago, com segredo interno) ou por administrador.
// Só mexe em cobranças da fila campanha_oferta_pix_cancelamentos — nunca em Pix de pedido normal.
// Nunca estorna: pagamento que entrou vira aviso para a equipe ("Pagamentos para conferir").
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "npm:zod@3";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { getMpAccountForOrder } from "../_shared/mp-account.ts";
import { buildMpHeaders, mpGetPayment } from "../_shared/mp-http.ts";
import { processPixCancel } from "../_shared/size-offer-pix.ts";

const Body = z.object({ source: z.string().max(40).nullish(), order_id: z.string().uuid().nullish() });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("campanha-oferta-cancelar-pix", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rows, error } = await sb.rpc("campanha_oferta_pix_cancel_claim", { p_limit: 10 });
  if (error) { console.error("[oferta-cancelar-pix] reserva", error); return json({ error: "fila indisponível" }, 503); }

  const results: Array<{ order_id: string; status: string }> = [];
  for (const row of (rows || []) as any[]) {
    let outcome;
    try {
      const { data: order } = await sb.from("orders").select("id, is_paid, paid_externally").eq("id", row.order_id).maybeSingle();
      const account = await getMpAccountForOrder(sb, row.order_id);
      if (!order || !account?.access_token) {
        outcome = { status: "falhou" as const, providerStatus: null, error: !order ? "pedido não encontrado" : "conta do provedor indisponível", alert: !!order };
      } else {
        const token = account.access_token;
        outcome = await processPixCancel({
          orderId: String(row.order_id),
          orderPaid: !!(order as any).is_paid || !!(order as any).paid_externally,
          getPayment: async () => {
            const r = await mpGetPayment(token, row.payment_id);
            if (!r.ok) return { ok: false, error: `consulta HTTP ${r.status}` };
            const j = await r.json();
            return { ok: true, status: j?.status ?? null, externalReference: j?.external_reference ?? null };
          },
          cancelPayment: async () => {
            const r = await fetch(`https://api.mercadopago.com/v1/payments/${row.payment_id}`, {
              method: "PUT",
              headers: buildMpHeaders({ accessToken: token, idempotencyKey: `oferta-cancel-${row.payment_id}` }),
              body: JSON.stringify({ status: "cancelled" }),
            });
            const j = await r.json().catch(() => ({}));
            return r.ok ? { ok: true, status: j?.status ?? null } : { ok: false, status: j?.status ?? null, error: `cancelamento HTTP ${r.status}` };
          },
        });
      }
    } catch (e) {
      outcome = { status: "falhou" as const, providerStatus: null, error: String((e as any)?.message || e).slice(0, 300), alert: true };
    }
    // Falha ainda com tentativa sobrando volta para a fila (varrida na próxima chamada); o aviso sai já na primeira.
    const retry = outcome.status === "falhou" && Number(row.attempts || 0) < 3;
    await sb.from("campanha_oferta_pix_cancelamentos").update({
      status: retry ? "pendente" : outcome.status, provider_status: outcome.providerStatus, last_error: outcome.error,
      updated_at: new Date().toISOString(), done_at: retry ? null : new Date().toISOString(),
    }).eq("id", row.id);
    if (outcome.alert) {
      await sb.from("orders").update({ payment_review_required: true }).eq("id", row.order_id).eq("payment_review_required", false);
    }
    results.push({ order_id: row.order_id, status: retry ? "pendente" : outcome.status });
  }
  return json({ ok: true, processed: results.length, results });
}));
