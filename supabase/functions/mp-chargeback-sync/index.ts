// Importa/ressincroniza chargebacks do Mercado Pago. Só admin logado ou chamada interna.
// Sem corpo: importa o histórico (pagamentos em chargeback de todas as contas).
// { case_id } ou { payment_id }: ressincroniza um caso.
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { importMpChargebacks, syncMpChargeback } from "../_shared/mp-chargeback.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "https://esm.sh/zod@3.25.76";

const Body = z.object({
  case_id: z.string().regex(/^\d{1,30}$/).optional(),
  payment_id: z.string().regex(/^\d{1,30}$/).optional(),
  max_pages: z.number().int().min(1).max(40).optional(),
}).strict();

const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(withAccessLog("mp-chargeback-sync", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Método não permitido" }, 405);
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return reply({ error: parsed.error.flatten().fieldErrors }, 400);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { case_id, payment_id, max_pages } = parsed.data;
    if (case_id || payment_id) {
      const result = await syncMpChargeback(db, { caseId: case_id, paymentId: payment_id });
      return reply({ success: result.ok, result }, result.ok ? 200 : 502);
    }
    const summary = await importMpChargebacks(db, max_pages ?? 20);
    return reply({ success: true, summary });
  } catch (error) {
    console.error("mp-chargeback-sync", error instanceof Error ? error.message : "erro");
    return reply({ success: false, error: "Não foi possível sincronizar os chargebacks" }, 500);
  }
}));
