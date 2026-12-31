// Conferência de categoria dos modelos da Meta.
//  - action "check": a tela pergunta a categoria ATUAL de um modelo (resumo antes de confirmar / liberar um disparo).
//    Só lê: não envia nada e não registra aviso.
//  - action "sync" (agendamento diário às 7h ou administrador): atualiza a categoria de todos os modelos das instâncias
//    Meta ativas e avisa quando um modelo em uso (disparo agendado/pausado, fluxo ou campanha ativa) virou marketing.
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireAuth } from "../_shared/requireAuth.ts";
import { authenticateCronRequest } from "../_shared/cron-auth.ts";
import { isAuthorizedCron } from "../_shared/cron-guard.ts";
import { checkTemplateGate, effectiveCategory } from "../_shared/template-gate.ts";
import { syncNumberCategories, alertsForUsage, type UsageRow } from "./sync.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const CheckSchema = z.object({
  action: z.literal("check"),
  whatsappNumberId: z.string().uuid(),
  templateName: z.string().min(1).max(512),
  language: z.string().min(2).max(20).default("pt_BR"),
  origin: z.object({ kind: z.string().min(1).max(40), id: z.string().min(1).max(80) }).optional(),
});

Deno.serve(withAccessLog("meta-template-category-check", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = body?.action === "check" ? "check" : "sync";

  try {
    if (action === "check") {
      const denied = await requireAuth(req, ["marketing", "events", "chat", "pos"], false);
      if (denied) return denied;
      const parsed = CheckSchema.safeParse(body);
      if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
      const { whatsappNumberId, templateName, language, origin } = parsed.data;
      const { data: num } = await supabase.from("whatsapp_numbers").select("id, access_token, business_account_id")
        .eq("id", whatsappNumberId).eq("is_active", true).maybeSingle();
      if (!num) return json({ ok: false, error: "Instância não encontrada ou inativa." }, 404);
      const g = await checkTemplateGate({
        supabase, whatsappNumberId: num.id, cred: { accessToken: num.access_token || "", businessAccountId: num.business_account_id },
        templateName, language, kind: "massa", origin: origin ?? null, forceFresh: true, silent: true,
      });
      const { data: rates } = await supabase.from("dispatch_unit_cost_rates").select("category, unit_cost_brl");
      const unit = (rates || []).find((r: { category: string }) => String(r.category).toUpperCase() === (g.category || ""));
      return json({ ok: true, allowed: g.allowed, category: g.category, status: g.status, reason: g.reason, message: g.message,
        failed: g.retryable, authorized: g.usedAuthorization, unitCostBrl: unit ? Number(unit.unit_cost_brl) : null });
    }

    // sync: agendamento gerenciado, cron interno ou administrador logado.
    const cronOk = authenticateCronRequest(req) === null || await isAuthorizedCron(req);
    if (!cronOk) { const denied = await requireAuth(req, [], true); if (denied) return denied; }

    const { data: numbers, error: numErr } = await supabase.from("whatsapp_numbers")
      .select("id, label, access_token, business_account_id").eq("provider", "meta").eq("is_active", true);
    if (numErr) throw new Error(numErr.message);
    const summary: Record<string, unknown>[] = [];
    for (const n of numbers || []) {
      const r = await syncNumberCategories(supabase, { id: n.id, accessToken: n.access_token || "", businessAccountId: n.business_account_id });
      summary.push({ number: n.label, ...r });
    }

    const { data: usage, error: useErr } = await supabase.rpc("meta_templates_in_use");
    if (useErr) throw new Error(useErr.message);
    const { data: cats } = await supabase.from("meta_template_categories").select("whatsapp_number_id, template_name, language, category, correct_category, status, checked_at");
    const { data: auths } = await supabase.from("meta_marketing_authorizations").select("origin_kind, origin_id, template_name");
    const alerts = alertsForUsage((usage || []) as UsageRow[], cats || [], auths || [], effectiveCategory);
    let created = 0;
    for (const a of alerts) {
      const { data: made, error } = await supabase.rpc("meta_template_gate_alert", a);
      if (error) console.error("[template-category-check] aviso", error.message);
      else if (made) created++;
    }
    return json({ ok: true, numbers: summary, inUse: (usage || []).length, wouldBlock: alerts.length, alertsCreated: created });
  } catch (e) {
    console.error("[meta-template-category-check]", e);
    return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 300) }, 500);
  }
}));
