// Ofertas por tamanho: cancela no Mercado Pago o Pix PENDENTE dos carrinhos que perderam o lote.
// Chamada só de dentro (gatilho do último par pago, com segredo interno) ou por administrador.
// Só mexe em cobranças da fila campanha_oferta_pix_cancelamentos — nunca em Pix de pedido normal.
// Nunca estorna: pagamento que entrou vira aviso para a equipe ("Pagamentos para conferir").
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "npm:zod@3";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { internalCallHeaders } from "../_shared/requireAuth.ts";
import { getActiveMpAccount, getMpAccountByPaymentId, getMpAccountForOrder } from "../_shared/mp-account.ts";
import { buildMpHeaders, mpGetPayment } from "../_shared/mp-http.ts";
import { PIX_CANCEL_MAX_ATTEMPTS, pixCancelRetryDelayMs, processPixCancel } from "../_shared/size-offer-pix.ts";

const Body = z.object({ source: z.string().max(40).nullish(), order_id: z.string().uuid().nullish() });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("campanha-oferta-cancelar-pix", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  // Esvazia a fila em rodadas de 10, por no máximo ~25 s (acima disso a próxima chamada continua).
  const started = Date.now();
  const results: Array<{ order_id: string; status: string }> = [];
  while (Date.now() - started < 25_000) {
    const { data: rows, error } = await sb.rpc("campanha_oferta_pix_cancel_claim", { p_limit: 10 });
    if (error) {
      console.error("[oferta-cancelar-pix] reserva", error);
      if (!results.length) return json({ error: "fila indisponível" }, 503);
      break;
    }
    if (!rows || !(rows as any[]).length) break;
    for (const row of rows as any[]) {
      let outcome;
      try {
        const { data: order } = await sb.from("orders").select("id, is_paid, paid_externally").eq("id", row.order_id).maybeSingle();
        // Parte de pagamento dividido foi criada na conta ativa; cobrança do pedido, na conta do próprio pedido.
        const account = row.expected_reference
          ? (await getMpAccountByPaymentId(sb, row.payment_id)) || (await getActiveMpAccount(sb))
          : await getMpAccountForOrder(sb, row.order_id);
        if (!order || !account?.access_token) {
          outcome = { status: "falhou" as const, providerStatus: null, error: !order ? "pedido não encontrado" : "conta do provedor indisponível", alert: !!order };
        } else {
          const token = account.access_token;
          outcome = await processPixCancel({
            orderId: String(row.order_id),
            expectedReference: row.expected_reference || null,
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
      // Falha com tentativa sobrando volta para a fila com espera (45 s, depois 90 s); na 3ª falha encerra como "falhou".
      // O aviso para a equipe sai já na primeira falha.
      const delay = outcome.status === "falhou" ? pixCancelRetryDelayMs(Number(row.attempts || 0)) : null;
      const retry = delay !== null;
      await sb.from("campanha_oferta_pix_cancelamentos").update({
        status: retry ? "pendente" : outcome.status, provider_status: outcome.providerStatus, last_error: outcome.error,
        updated_at: new Date().toISOString(), done_at: retry ? null : new Date().toISOString(),
        next_attempt_at: new Date(Date.now() + (delay || 0)).toISOString(),
      }).eq("id", row.id);
      if (outcome.alert) {
        await sb.from("orders").update({ payment_review_required: true }).eq("id", row.order_id).eq("payment_review_required", false);
      }
      results.push({ order_id: row.order_id, status: retry ? "pendente" : outcome.status });
    }
  }

  // Nova tentativa própria, sem cron: se sobrou falha com tentativa disponível (ou fila além do tempo desta chamada),
  // esta função se chama de novo depois da espera. No máximo 3 tentativas por cobrança.
  const { data: due } = await sb.from("campanha_oferta_pix_cancelamentos").select("next_attempt_at")
    .eq("status", "pendente").lt("attempts", PIX_CANCEL_MAX_ATTEMPTS).order("next_attempt_at", { ascending: true }).limit(1).maybeSingle();
  const again = !!due;
  if (again) {
    // Espera até a cobrança mais próxima ficar disponível (entre 2 s e 100 s, para caber no tempo de vida da função).
    const until = new Date(String((due as any).next_attempt_at || "")).getTime() - Date.now();
    const wait = Math.min(100_000, Math.max(2_000, Number.isFinite(until) ? until + 500 : 45_000));
    const self = `${Deno.env.get("SUPABASE_URL")}/functions/v1/campanha-oferta-cancelar-pix`;
    const task = (async () => {
      await new Promise((r) => setTimeout(r, wait));
      const auth = await internalCallHeaders();
      await fetch(self, { method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify({ source: "nova_tentativa" }) });
    })().catch((e) => console.error("[oferta-cancelar-pix] nova tentativa", e));
    // @ts-ignore EdgeRuntime existe no ambiente das funções
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(task);
  }
  return json({ ok: true, processed: results.length, retry_scheduled: again, results });
}));
