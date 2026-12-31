import { withAccessLog } from "../_shared/withAccessLog.ts";
import { grantSelfserviceCashback } from "../_shared/selfservice-cashback.ts";
import { waitReplyBranches, waitReplyExpiresAt, continuationIndices } from "../_shared/automation-reply-branches.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  anchoredRunAtMs,
  buildPurchaseGuard,
  cashbackVars,
  isPurchaseAnchored,
  type PurchaseGuard,
} from "../_shared/automation-context.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function fmtMoney(v: number | null | undefined) {
  const n = Number(v || 0);
  return `R$ ${n.toFixed(2).replace(".", ",")}`;
}
function normalizePhoneBR(raw: string) {
  let p = String(raw || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = p.slice(1);
  if (!p.startsWith("55")) p = "55" + p;
  if (p.length === 12) p = p.slice(0, 4) + "9" + p.slice(4);
  return p;
}
function cleanCpf(raw: string | null | undefined) {
  const d = String(raw || "").replace(/\D/g, "");
  return d.length === 11 ? d : null;
}

Deno.serve(withAccessLog("automation-trigger-pos-sale", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { sale_id } = await req.json();
    if (!sale_id) return new Response(JSON.stringify({ error: "sale_id required" }), { status: 400, headers: corsHeaders });

    const { data: sale, error: saleErr } = await supabase
      .from("pos_sales")
      .select("id, store_id, seller_id, customer_id, total, customer_name, customer_phone, created_at, sale_type, source_order_id")
      .eq("id", sale_id)
      .maybeSingle();
    if (saleErr || !sale) return new Response(JSON.stringify({ error: "sale not found" }), { status: 404, headers: corsHeaders });

    const [{ data: customer }, { data: seller }, { data: store }] = await Promise.all([
      sale.customer_id
        ? supabase.from("pos_customers").select("name, whatsapp, cpf").eq("id", sale.customer_id).maybeSingle()
        : Promise.resolve({ data: null }),
      sale.seller_id
        ? supabase.from("pos_sellers").select("name").eq("id", sale.seller_id).maybeSingle()
        : Promise.resolve({ data: null }),
      sale.store_id
        ? supabase.from("pos_stores").select("name").eq("id", sale.store_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const rawPhone = customer?.whatsapp || sale.customer_phone || "";
    if (!rawPhone) return new Response(JSON.stringify({ ok: true, message: "no phone" }), { headers: corsHeaders });
    const phone = normalizePhoneBR(rawPhone);
    const phoneSuffix = phone.replace(/\D/g, "").slice(-8);
    const cpf = cleanCpf(customer?.cpf);

    const saleKind = String(sale.sale_type || "physical") === "physical" ? "physical" : "online";

    const customerName = customer?.name || sale.customer_name || "Cliente";
    const firstName = customerName.split(" ")[0] || "Cliente";
    const sellerName = seller?.name || "nossa equipe";
    const storeName = store?.name || "";

    const selfserviceCb = sale.source_order_id ? await grantSelfserviceCashback(supabase, sale.source_order_id) : { applicable: false };
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let { data: cb } = await supabase
      .from("internal_cashback")
      .select("coupon_code, cashback_amount, min_purchase, expires_at")
      .ilike("customer_phone", `%${phoneSuffix}`)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (selfserviceCb?.applicable) cb = selfserviceCb;

    // 💰 Auto-gerar cashback se não existir e config permitir
    if (!cb && !selfserviceCb?.applicable) {
      // Carrega config: específica da loja primeiro, depois global
      let cfg: any = null;
      const { data: storeCfg } = await supabase
        .from("pos_cashback_config")
        .select("*")
        .eq("store_id", sale.store_id)
        .maybeSingle();
      cfg = storeCfg;
      if (!cfg) {
        const { data: globalCfg } = await supabase
          .from("pos_cashback_config")
          .select("*")
          .is("store_id", null)
          .maybeSingle();
        cfg = globalCfg;
      }

      // VPS (moeda digital) não gera cashback: só a diferença paga em dinheiro/Pix/cartão.
      const { data: vpsParts } = await supabase.from("payment_splits").select("amount")
        .eq("method", "vps").neq("status", "refunded")
        .or(sale.source_order_id ? `sale_id.eq.${sale.id},order_id.eq.${sale.source_order_id}` : `sale_id.eq.${sale.id}`)
        .limit(10);
      const vpsTotal = (vpsParts || []).reduce((t: number, p: any) => t + Number(p.amount || 0), 0);
      const cashbackBase = Math.max(0, Number(sale.total) - vpsTotal);

      if (cfg && cfg.is_enabled && cashbackBase > 0 && cashbackBase >= Number(cfg.min_sale_value || 0)) {
        // Cooldown: já existe cashback ativo recente?
        let canGenerate = true;
        if (cfg.cooldown_days && cfg.cooldown_days > 0) {
          const cooldownSince = new Date(Date.now() - cfg.cooldown_days * 86400 * 1000).toISOString();
          const { data: existing } = await supabase
            .from("internal_cashback")
            .select("id")
            .ilike("customer_phone", `%${phoneSuffix}`)
            .eq("is_used", false)
            .gte("created_at", cooldownSince)
            .gte("expires_at", new Date().toISOString())
            .limit(1)
            .maybeSingle();
          if (existing) canGenerate = false;
        }

        if (canGenerate) {
          const pct = Number(cfg.percentage || 0) / 100;
          let amount = cashbackBase * pct;
          if (cfg.max_cashback && amount > Number(cfg.max_cashback)) amount = Number(cfg.max_cashback);
          amount = Math.round(amount * 100) / 100;

          if (amount > 0) {
            const minMult = Number(cfg.min_purchase_multiplier || 1.5);
            const minPurchase = Math.round(amount * minMult * 100) / 100;
            const expiresAt = new Date(Date.now() + Number(cfg.validity_days || 60) * 86400 * 1000).toISOString();
            const prefix = cfg.code_prefix || "CB";
            const code = `${prefix}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

            const { data: inserted } = await supabase
              .from("internal_cashback")
              .insert({
                coupon_code: code,
                cashback_amount: amount,
                min_purchase: minPurchase,
                customer_phone: phone,
                customer_name: customerName,
                expires_at: expiresAt,
                origin_type: "pos_sale",
              })
              .select("coupon_code, cashback_amount, min_purchase, expires_at")
              .maybeSingle();
            if (inserted) cb = inserted;
            else {
              // Inserção ignorada pelo banco: a mesma compra já gerou cashback pela Live.
              const { data: again } = await supabase.from("internal_cashback")
                .select("coupon_code, cashback_amount, min_purchase, expires_at")
                .ilike("customer_phone", `%${phoneSuffix}`).eq("is_used", false)
                .order("created_at", { ascending: false }).limit(1).maybeSingle();
              cb = again;
            }
          }
        }
      }
    }

    const vars: Record<string, string> = {
      "{{nome_cliente}}": customerName,
      "{{primeiro_nome}}": firstName,
      "{{nome}}": firstName,
      "{{nome_vendedora}}": sellerName,
      "{{loja}}": storeName,
      "{{valor_compra}}": fmtMoney(sale.total),
      ...cashbackVars(cb),
      "{{telefone}}": phone,
      "__first_name__": firstName,
      "__full_name__": customerName,
    };

    function replaceVars(text: string): string {
      if (!text) return text;
      let out = text;
      for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v);
      return out;
    }

    const { data: flows } = await supabase
      .from("automation_flows")
      .select("id, name, trigger_config, steps:automation_steps(*)")
      .eq("trigger_type", "pos_sale_completed")
      .eq("is_active", true);

    if (!flows || flows.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: "no active flows" }), { headers: corsHeaders });
    }

    const results: any[] = [];
    let totalCancelled = 0;

    for (const flow of flows) {
      const cfg = (flow.trigger_config || {}) as any;
      // Tipo de venda: "online" = site/WhatsApp/Live (qualquer loja);
      // "physical" = venda presencial no PDV. Sem filtro = todas.
      if (cfg.sale_kind === "online" && saleKind !== "online") continue;
      if (cfg.sale_kind === "physical" && saleKind !== "physical") continue;
      if (cfg.store_id && cfg.store_id !== sale.store_id) continue;
      if (cfg.seller_id && cfg.seller_id !== sale.seller_id) continue;
      if (cfg.min_total && Number(sale.total) < Number(cfg.min_total)) continue;

      // Cancela follow-ups pendentes anteriores deste cliente — prioriza CPF, fallback no sufixo do telefone
      let cancelQuery = supabase
        .from("automation_pos_followups")
        .update({ cancelled_at: new Date().toISOString(), cancel_reason: "new_purchase_restart" })
        .eq("flow_id", flow.id)
        .is("sent_at", null)
        .is("cancelled_at", null);

      if (cpf) {
        cancelQuery = cancelQuery.eq("customer_cpf", cpf);
      } else {
        cancelQuery = cancelQuery.eq("customer_phone_suffix", phoneSuffix);
      }
      const { data: cancelledRows } = await cancelQuery.select("id");
      const cancelledCount = cancelledRows?.length || 0;
      totalCancelled += cancelledCount;

      const steps = (flow.steps || []).sort((a: any, b: any) => a.step_order - b.step_order);
      // Cursor absoluto: espera normal soma a partir de agora; espera ancorada
      // na compra usa a data da venda como base (não reinicia o prazo).
      const purchaseAnchor = sale.created_at as string;
      let runAtMs = Date.now();
      let guard: PurchaseGuard | null = null;
      let scheduled = 0;

      const route = continuationIndices(steps, 0) || steps.map((_: unknown, index: number) => index);
      for (const i of route) {
        const step = steps[i];
        const sCfg = (step.action_config || {}) as any;

        if (step.action_type === "condition_purchase") {
          guard = buildPurchaseGuard(sCfg, purchaseAnchor, sale.id);
          continue;
        }

        if (step.action_type === "delay") {
          const secs = Number(step.delay_seconds || 0) + Number(sCfg.seconds || sCfg.duration || 0);
          const anchored = isPurchaseAnchored(sCfg)
            ? anchoredRunAtMs(purchaseAnchor, secs)
            : null;
          runAtMs = anchored ?? runAtMs + secs * 1000;
          continue;
        }

        runAtMs += Number(step.delay_seconds || 0) * 1000;

        if (step.action_type === 'wait_for_reply') {
          const branches = waitReplyBranches(sCfg, steps[i + 1]?.id);
          if (runAtMs - Date.now() <= 5000) {
            await supabase.from('automation_pending_replies').insert({
              phone, flow_id: flow.id, step_id: step.id, pending_step_index: i + 1,
              button_branches: branches,
              whatsapp_number_id: sCfg.whatsappNumberId || null,
              recipient_data: { name: customerName, firstName },
              expires_at: waitReplyExpiresAt(sCfg),
            });
          } else {
            await supabase.from('automation_pos_followups').insert({
              sale_id: sale.id, flow_id: flow.id, step_id: step.id, step_index: i + 1,
              customer_phone: phone, customer_cpf: cpf, scheduled_at: new Date(runAtMs).toISOString(),
              payload: { vars, action_type: step.action_type, action_config: sCfg, wait_branches: branches, ...(guard ? { __guard__: guard } : {}) },
            });
          }
          break;
        }

        if (runAtMs - Date.now() <= 5000) {
          await executeStep(supabase, step, phone, replaceVars, flow.id);
        } else {
          const { error: schedErr } = await supabase.from("automation_pos_followups").insert({
            sale_id: sale.id,
            flow_id: flow.id,
            step_id: step.id,
            step_index: i,
            customer_phone: phone,
            customer_cpf: cpf,
            scheduled_at: new Date(runAtMs).toISOString(),
            payload: {
              vars,
              action_type: step.action_type,
              action_config: sCfg,
              ...(guard ? { __guard__: guard } : {}),
            },
          });
          if (schedErr) {
            console.error("[trigger-pos-sale] schedule error:", step.id, JSON.stringify(schedErr));
          } else {
            scheduled++;
          }
        }
      }
      results.push({ flow_id: flow.id, flow_name: flow.name, cancelled_previous: cancelledCount, scheduled });
    }

    return new Response(JSON.stringify({
      ok: true, flows_executed: results.length, cancelled_previous: totalCancelled,
      identified_by: cpf ? "cpf" : "phone_suffix", results,
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err: any) {
    console.error("automation-trigger-pos-sale error:", err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
}));

async function executeStep(supabase: any, step: any, phone: string, replaceVars: (s: string) => string, flowId: string) {
  const cfg = step.action_config || {};
  if (step.action_type === "send_template") {
    const templateName = cfg.templateName || cfg.template_name;
    const whatsappNumberId = cfg.whatsappNumberId || cfg.whatsapp_number_id;
    const language = cfg.language || "pt_BR";
    let components = cfg.components || [];
    if (components.length === 0 && cfg.templateVars) {
      const vars = cfg.templateVars as Record<string, string>;
      const sortedKeys = Object.keys(vars).sort((a, b) => Number(a) - Number(b));
      const parameters = sortedKeys.map((k) => ({ type: "text", text: replaceVars(vars[k]) || "" }));
      if (parameters.length > 0) components = [{ type: "body", parameters }];
    } else if (components.length > 0) {
      components = JSON.parse(replaceVars(JSON.stringify(components)));
    }
    const payload: any = { phone, templateName, language, whatsappNumberId };
    if (components.length > 0) payload.components = components;
    const { error } = await supabase.functions.invoke("meta-whatsapp-send-template", {
      body: { ...payload, sendKind: "automacao", sendOrigin: { kind: "flow", id: flowId } },
    });
    await supabase.from("automation_executions").insert({
      flow_id: flowId, step_id: step.id, status: error ? "failed" : "sent",
      result: { trigger: "pos_sale_completed", phone, template: templateName, error: error?.message },
    });
  } else if (step.action_type === "send_text") {
    const message = replaceVars(cfg.message || "");
    if (!message) return;
    await supabase.functions.invoke("meta-whatsapp-send", {
      body: { phone, message, whatsappNumberId: cfg.whatsappNumberId },
    });
    await supabase.from("automation_executions").insert({
      flow_id: flowId, step_id: step.id, status: "sent",
      result: { trigger: "pos_sale_completed", phone, message: message.slice(0, 80) },
    });
  } else if (step.action_type === "add_tag") {
    await supabase.from("automation_executions").insert({
      flow_id: flowId, step_id: step.id, status: "sent",
      result: { trigger: "pos_sale_completed", phone, tag: cfg.tags },
    });
  }
}
