// Triagem + agente de suporte. Em modo automático, a decisão validada entra na fila protegida.
// Chamado pelo banco (x-cron-secret) quando chega mensagem de suporte numa instância marcada.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { isAuthorizedCron, unauthorizedResponse } from "../_shared/cron-guard.ts";
import {
  type CallLog, finalDecision, parseTriageOutput, runAgent, runTriage, shouldRouteSupport, trackingNeedsHuman, triageIgnores, triageToIntent,
} from "../_shared/support-ai.ts";
import { buildSupportContext } from "../_shared/support-context.ts";
import { primaryInstance } from "../_shared/support-policy.ts";
import { isRefundPolicyQuestion } from "../_shared/support-refund.ts";
import { bannedPurchaseQuestion } from '../_shared/purchase-ban-policy.ts';
import { budgetGateway } from "../_shared/support-budget-gateway.ts";
import { notifyAiOutagePause, notifyBudget, notifyCorreiosRefusal } from "../_shared/support-guard.ts";
import { hasPendingCustomerRequest, humanRepliedRecently } from "../_shared/support-policy.ts";
import { runSupportAiWithRetry, SUPPORT_CLAUDE_AGENT_MODEL, SUPPORT_CLAUDE_TRIAGE_MODEL, type SupportAiAttempt } from "../_shared/support-ai-retry.ts";
import { currentCustomerText, returnFlowContinuation, type ReturnFlowContext } from "../_shared/support-return-flow.ts";
import { SUPPORT_IDENTIFICATION_QUESTION } from "../_shared/support-phone.ts";
import { lateDeliverySummary, lateDeliveryText, openLateDeliveryPi, type LatePi } from "../_shared/support-late-delivery.ts";
import { languageModel } from "../_shared/support-ai.ts";
import { correiosRefusedCode } from "../_shared/support-sensitivity.ts";
import { AGENCY_WAIT_TEXT, agencyRefusalText, forbiddenContractClaim } from "../_shared/support-agency.ts";
import { BACKLOG_RULE, backlogDeadlineException, withBacklogApology } from "../_shared/support-backlog.ts";
import {
  humanHandoffText, inFreeModeCohort, freeModeReplaces, invoiceCheckText, invoiceDecision, invoiceSendText, isClosingThanks, isHumanRequest, isInvoiceRequest,
  rulesBlock, runFreeAgent, withAiDisclosure, type FreeOutcome,
} from "../_shared/support-free-mode.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function loadReturnFlow(sb: any, s: any): Promise<ReturnFlowContext | null> {
  const { data } = await sb.from("support_auto_suggestions").select("return_flow_state,return_flow_reason,return_flow_pending_link")
    .eq("phone", s.phone).eq("channel", s.channel).eq("status", "enviada")
    .eq("whatsapp_number_id", s.whatsapp_number_id).lt("created_at", s.created_at)
    .gte("created_at", new Date(Date.parse(s.created_at) - 864e5).toISOString())
    .not("return_flow_state", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const flow = data?.return_flow_state ? { state: data.return_flow_state, reason: data.return_flow_reason, pendingLink: data.return_flow_pending_link } : null;
  return returnFlowContinuation(flow) ? flow : null;
}

Deno.serve(withAccessLog("support-ai-agent", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (!(await isAuthorizedCron(req))) return unauthorizedResponse(cors);
  const url = Deno.env.get("SUPABASE_URL"); const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return json({ error: "configuracao_indisponivel" }, 500);
  const sb = createClient(url, serviceKey);
  const body = await req.json().catch(() => ({}));
  const { suggestion_id } = body;
  const dryRun = body.dry_run === true;
  // Acumulado autorizado pelo dono (chamada interna): reprocessa a conversa parada, pede desculpas e aplica a exceção de prazo por falha nossa.
  const backlog = body.backlog === true && !dryRun;
  const minAvailableAt = typeof body.min_available_at === "string" && Number.isFinite(Date.parse(body.min_available_at)) ? body.min_available_at : null;
  // Só em simulação: finge falha 503 do Lovable AI para provar a cadeia até o Claude (nada é gravado nem enviado).
  const simulateLovableDown = dryRun && body.simulate_lovable_down === true;
  const sim = <T,>(model: string, go: () => Promise<T>) => simulateLovableDown && !/^(anthropic\/)?claude/i.test(model)
    ? Promise.reject(Object.assign(new Error("simulado: Lovable AI indisponível"), { statusCode: 503 })) : go();
  if (typeof suggestion_id !== "string" || !/^[0-9a-f-]{36}$/i.test(suggestion_id)) return json({ error: "suggestion_id" }, 400);

  if (backlog) {
    const { data: rp, error: rpError } = await sb.rpc("support_ai_reprocess", { p_id: suggestion_id });
    if (rpError || !rp?.reprocess) return json({ backlog_skipped: rpError?.message ?? rp?.reason ?? "nao_reprocessada" });
  }
  const { data: s } = await sb.from("support_auto_suggestions").select("id,phone,whatsapp_number_id,channel,status,mode_at_creation,created_at,cost_due_at,cost_claimed_at,cost_prefilter_passed,incoming_text,triage,decision,reason,suggested_text,link_type,exchange_offered").eq("id", suggestion_id).maybeSingle();
  if (!s || (!dryRun && s.status !== "processando")) return json({ skipped: "not_pending" });
  const { data: st } = await sb.from("support_settings").select("*").limit(1).maybeSingle();
  if (!dryRun && (!['shadow','auto'].includes(st?.auto_reply_mode) || s.mode_at_creation !== st.auto_reply_mode || !(st.auto_reply_instance_ids ?? []).includes(s.whatsapp_number_id) || Date.parse(s.cost_due_at ?? "") > Date.now())) return json({ skipped: "queue_mode_guard" });
  const returnFlow = await loadReturnFlow(sb, s);
  const flowContinuation = returnFlowContinuation(returnFlow);
  if (!dryRun) {
    if (!s.cost_claimed_at) {
      const { data: claimed, error } = await sb.rpc("support_cost_claim_direct", { p_id: s.id });
      if (error || !claimed) return json({ skipped: "already_claimed_or_filtered" });
    } else if (!s.cost_prefilter_passed || !st.ai_silence_queue_enabled) return json({ skipped: "already_claimed" });
  }
  const fallback = async (err: string) => { await sb.rpc("support_ai_fallback", { p_id: s.id, p_error: err }); return json({ fallback: err }); };
  const apiKey = Deno.env.get("LOVABLE_API_KEY");
  if (!st?.ai_enabled || !apiKey) return fallback(!apiKey ? "sem_chave_ia" : "ia_desligada");

  // Limite de custo por conversa/dia
  const since = new Date(Date.now() - 864e5).toISOString();
  const { count } = await sb.from("support_ai_calls").select("id", { count: "exact", head: true })
    .eq("phone", s.phone).eq("whatsapp_number_id", s.whatsapp_number_id).gte("created_at", since);
  if (!dryRun && (count ?? 0) + (flowContinuation ? 1 : 2) > (st.ai_max_calls_per_conversation_day ?? 8)) return fallback("limite_diario_ia");

  const logs: CallLog[] = [];
  const log = (c: CallLog) => logs.push(c);
  // Gateway middleware records every real HTTP call, including tool continuations, once.
  const flushLogs = () => Promise.resolve();

  const ctx = await buildSupportContext(sb, s, { shareLastEvent: !!st.tracking_share_last_event, allowReceiptSend: !dryRun, until: dryRun ? s.created_at : undefined });
  const { conv, orders, nome, saleIds } = ctx;
  if (humanRepliedRecently(conv, dryRun ? Date.parse(s.created_at) : Date.now())) {
    if (!dryRun) await sb.from("support_auto_suggestions").update({ status: "ignorada", reason: "humano_2h" }).eq("id", s.id).eq("status", "processando");
    return json({ ignored: "humano_2h", dry_run: dryRun });
  }

  // Uma sugestão por cliente: só no número onde a conversa de suporte dela está mais ativa (se esse número também é atendido).
  const primary = s.channel === "whatsapp" ? primaryInstance(conv) : null;
  if (primary && primary !== s.whatsapp_number_id && (st.auto_reply_instance_ids ?? []).includes(primary)) {
    if (!dryRun) await sb.from("support_auto_suggestions").update({ status: "ignorada", reason: "outra_instancia_mais_ativa" }).eq("id", s.id).eq("status", "processando");
    return json({ ignored: "outra_instancia_mais_ativa", dry_run: dryRun });
  }
  const nowMs = dryRun ? Date.parse(s.created_at) : Date.now();
  // Aviso de IA só uma vez a cada 24h: conta também o que já está na fila/enviado e ainda não aparece na conversa.
  const { data: discl } = dryRun ? { data: null } : await sb.from("support_outbox").select("id").eq("phone", s.phone).eq("whatsapp_number_id", s.whatsapp_number_id)
    .eq("requested_by", "assistant_auto").in("status", ["pending", "sent"]).gte("created_at", new Date(nowMs - 864e5).toISOString())
    .ilike("text", "%atendimento automático por IA%").limit(1);
  const alreadyDisclosed = (discl?.length ?? 0) > 0;
  const disclose = (t0: string) => { const t = backlog ? withBacklogApology(t0) : t0; return alreadyDisclosed ? t : withAiDisclosure(t, conv, nowMs, st.ai_disclosure_enabled !== false); };
  const { data: ruleRows } = await sb.from("support_ai_rules").select("titulo,texto").eq("ativo", true).order("ordem").limit(40);
  const { data: isPurchaseBanned, error: purchaseBanError } = await sb.rpc('purchase_ban_blocked', { p_identity: s.channel === 'instagram' ? { instagram_user_id: s.phone, instagram: ctx.instagramHandle } : { phone: s.phone } });
  if (purchaseBanError) return fallback('consulta_banimento_indisponivel');
  const rules = [rulesBlock(ruleRows ?? []), isPurchaseBanned ? 'Esta pessoa está bloqueada para NOVAS COMPRAS. Atenda troca, devolução, estorno, rastreio e nota fiscal normalmente. NUNCA ofereça produto novo, catálogo, carrinho, cupom nem link de compra. Pedido de compra vai para a equipe sem promessa. Não exponha o motivo interno do banimento.' : '', backlog ? BACKLOG_RULE : ''].filter(Boolean).join('\n');
  const invoiceFor = async (ref: string) => {
    const sid = saleIds.get(ref);
    if (!sid) return invoiceDecision([], null);
    const [{ data: docs }, { data: sale }] = await Promise.all([
      sb.from("fiscal_documents").select("status,valor_total,danfe_url").eq("pos_sale_id", sid).eq("finalidade", 1).in("modelo", [55, 65]).order("created_at", { ascending: false }).limit(5),
      sb.from("pos_sales").select("total").eq("id", sid).maybeSingle(),
    ]);
    return invoiceDecision(docs ?? [], sale?.total ?? null);
  };
  // Respostas determinísticas (sem IA): pedido de humano, encerramento e nota fiscal.
  const settle = async (patch: Record<string, unknown>) => {
    if (dryRun) return json({ dry_run: true, id: s.id, after: patch });
    await sb.from("support_auto_suggestions").update({ ai_status: "ok", customer_name: nome, ...patch }).eq("id", s.id).eq("status", "processando");
    if (st.auto_reply_mode === "auto" && patch.status === "nova") {
      await sb.rpc("support_auto_route", { p_id: s.id });
      const { data: queued, error } = await sb.rpc("support_suggestion_auto_enqueue", { p_id: s.id, ...(minAvailableAt ? { p_min_available_at: minAvailableAt } : {}) });
      if (error) console.error("support-auto-enqueue", s.id, error.message);
      return json({ ok: true, decision: patch.decision, reason: patch.reason, queued, queue_error: error?.message });
    }
    return json({ ok: true, decision: patch.decision, reason: patch.reason });
  };
  if (ctx.nameConfirmationRequired) {
    return settle({ status: "nova", decision: "conversa", reason: "identidade_confirmar_nome",
      suggested_text: disclose(`Encontrei compras em nomes diferentes ligadas a este WhatsApp. ${SUPPORT_IDENTIFICATION_QUESTION}`), would_route_support: false });
  }
  if (ctx.nameConfirmationFailed) {
    return settle({ status: "nova", decision: "fila", reason: "identidade_nome_nao_confirmado", suggested_text: null,
      would_route_support: true, handoff_summary: "Há nomes diferentes para o mesmo DDD + 8 dígitos e a resposta não confirmou uma única pessoa." });
  }
  const curText = currentCustomerText(conv);
  // Cliente na agência / código da reversa recusado: a IA nunca afirma situação do contrato. Avisa uma vez e fica em silêncio até a equipe resolver o alerta.
  const { data: agency } = dryRun ? { data: null } : await sb.rpc("support_agency_ai_state", { p_phone: s.phone });
  if (agency?.open || agencyRefusalText(curText) || correiosRefusedCode(curText)) {
    if (agency?.open && agency.replied) {
      await sb.from("support_auto_suggestions").update({ ai_status: "ok", customer_name: nome, status: "ignorada", decision: "nada", reason: "na_agencia_aguardando_equipe" }).eq("id", s.id).eq("status", "processando");
      return json({ ignored: "na_agencia_aguardando_equipe" });
    }
    if (!dryRun) {
      if (agency?.open) await sb.rpc("support_agency_ai_replied", { p_id: agency.id });
      try { await notifyCorreiosRefusal(sb); } catch (err) { console.error("support-correios-alert", (err as Error).message); }
    }
    return settle({ status: "nova", decision: "conversa", reason: "ia_escalou:correios_recusou_codigo", suggested_text: disclose(AGENCY_WAIT_TEXT),
      would_route_support: true, handoff_summary: "Cliente na agência: código da reversa recusado. Atender na hora." });
  }
  if (isPurchaseBanned && bannedPurchaseQuestion(curText)) {
    return settle({ status: 'nova', decision: 'conversa', reason: 'banido_pediu_compra', suggested_text: disclose('Vou encaminhar seu pedido para a equipe da loja.'), would_route_support: true, handoff_summary: 'Cliente banido de compras pediu para comprar. Não vender nem prometer liberação.' });
  }
  if (isHumanRequest(curText)) {
    return settle({ status: "nova", decision: "conversa", reason: "pediu_humano", suggested_text: disclose(humanHandoffText(nome)),
      would_route_support: true, handoff_summary: "Cliente pediu para falar com a equipe." });
  }
  if (isClosingThanks(curText) && conv.some((m) => m.from !== "cliente")) {
    if (!dryRun) await sb.rpc("support_ai_finish_service", { p_phone: s.phone, p_whatsapp_number_id: s.whatsapp_number_id, p_reason: "IA: cliente encerrou (" + curText.slice(0, 60) + ")" });
    return settle({ status: "ignorada", decision: "nada", reason: "suporte_finalizado_ia" });
  }
  if (isInvoiceRequest(curText) && orders.length) {
    const d = await invoiceFor(orders[0].ref);
    if (d.kind === "enviar") return settle({ status: "nova", decision: "conversa", reason: "nf_enviada", sale_id: saleIds.get(orders[0].ref) ?? null, suggested_text: disclose(invoiceSendText(nome, d.url)) });
    // NF reduzida: nunca mencionar à cliente; só "vou verificar" e equipe com o motivo.
    return settle({ status: "nova", decision: "conversa", reason: "ia_escalou:" + d.motivo, sale_id: saleIds.get(orders[0].ref) ?? null,
      suggested_text: disclose(invoiceCheckText(nome)), would_route_support: true, handoff_summary: `Cliente pediu nota fiscal (${d.motivo}).` });
  }
  const anthropicApiKey = Deno.env.get("ANTHROPIC_API_KEY") ?? null;
  const cfg = { apiKey, baseURL: "https://ai.gateway.lovable.dev/v1", timeoutMs: st.ai_timeout_ms ?? 30000, anthropicApiKey };
  const recordAttempt = async (kind: "triagem" | "agente", attempt: SupportAiAttempt) => {
    const { error } = await sb.rpc("support_ai_attempt_log", {
      p_suggestion: s.id, p_kind: kind, p_attempt: attempt.attempt, p_model: attempt.model,
      p_ok: attempt.ok, p_error: attempt.error ?? null, p_duration: attempt.durationMs,
    });
    if (error) console.error("support-ai-attempt-log", error.message);
  };
  const dryAttempts: unknown[] = [];
  try {
    const meta = { id: s.id, phone: s.phone, number: s.whatsapp_number_id };
    const simulatedTriage = dryRun && !s.triage && /devol/i.test(s.incoming_text ?? "");
    const triage = dryRun && s.triage ? parseTriageOutput(s.triage) : simulatedTriage ? {
      categoria: "devolucao" as const, confianca: 0, justificativa: "triagem determinística somente para simulação", motivo_tamanho: false, facts: {},
    } : await runSupportAiWithRetry({
      primaryModel: st.ai_triage_model,
      alternateModel: st.ai_agent_model,
      fallbackModel: anthropicApiKey ? SUPPORT_CLAUDE_TRIAGE_MODEL : null,
      run: (model) => sim(model, () => runTriage({ ...cfg, guardedFetch: budgetGateway(sb, meta, "triagem") }, model, conv, orders, log)),
      onAttempt: (attempt) => dryRun ? void dryAttempts.push({ kind: "triagem", ...attempt }) : recordAttempt("triagem", attempt),
    });
    ctx.configure(triage.facts ?? {}, triage.categoria);
    const base = { triage, triage_category: triage.categoria, triage_confidence: triage.confianca, intent: triageToIntent(triage.categoria) };
    if (triageIgnores(triage.categoria) && !flowContinuation && !isRefundPolicyQuestion(conv)) {
      await flushLogs();
      if (!dryRun) await sb.from("support_auto_suggestions").update({ ...base, ai_status: "ok", status: "ignorada", reason: "triagem_" + triage.categoria })
        .eq("id", s.id).eq("status", "processando");
      return json({ ignored: triage.categoria, dry_run: dryRun });
    }

    const { data: script } = await sb.from("support_agent_scripts").select("version,body").order("version", { ascending: false }).limit(1).maybeSingle();
    const { count: offers } = await sb.from("support_auto_suggestions").select("id", { count: "exact", head: true })
      .eq("phone", s.phone).eq("whatsapp_number_id", s.whatsapp_number_id).eq("exchange_offered", true)
      .in("status", ["enviada"]).lt("created_at", s.created_at).gte("created_at", new Date(Date.parse(s.created_at) - 30 * 864e5).toISOString());

    let agentModelCalled = false;
    const outcome = await runSupportAiWithRetry({
      primaryModel: st.ai_agent_model,
      alternateModel: st.ai_triage_model,
      fallbackModel: anthropicApiKey ? SUPPORT_CLAUDE_AGENT_MODEL : null,
      run: (model) => sim(model, () => runAgent({ ...cfg, guardedFetch: budgetGateway(sb, meta, "agente") }, model, [script?.body ?? "", rules].filter(Boolean).join("\n\n"), nome, triage, conv, {
        ...ctx.deps, offersAlreadyMade: offers ?? 0, maxOffers: st.max_offer_attempts ?? 1, supportPhone: st.support_whatsapp_phone ?? null,
        instagram: s.channel === 'instagram', instagramHandle: ctx.instagramHandle,
        returnFlow, now: dryRun ? Date.parse(s.created_at) : Date.now(),
        ...(backlog ? { backlogDeadlineException: (e: any) => backlogDeadlineException(conv, e) } : {}),
      }, log, () => { agentModelCalled = true; })),
      onAttempt: (attempt) => dryRun ? void dryAttempts.push({ kind: "agente", ...attempt }) : agentModelCalled ? recordAttempt("agente", attempt) : undefined,
    });

    // Trava final: nenhuma resposta da IA pode afirmar que o contrato dos Correios está ativo/sem pendência.
    if (forbiddenContractClaim(outcome.text)) {
      outcome.text = ""; outcome.link = null;
      outcome.handoff = { motivo: "correios_recusou_codigo", resumo: "Resposta bloqueada: a IA ia afirmar a situação do contrato dos Correios." };
    }
    // Atraso grande na entrega: nunca em silêncio. Responde com o último status e abre o Pedido de Informação
    // (um por objeto). Simulação e acumulado não abrem chamado; erro na abertura só tira a promessa do texto.
    const lateInfo = outcome.tracking && !outcome.link && !outcome.linkGroups?.length && !outcome.resolved && !outcome.consolidation
      && trackingNeedsHuman(outcome.tracking.info) === "atraso_grande" ? outcome.tracking : null;
    if (lateInfo) {
      const lateSale = saleIds.get(lateInfo.ref) ?? null;
      const pi: LatePi = dryRun || backlog
        ? { ok: false, protocolo: null, existing: false, error: null, skipped: dryRun ? "simulação" : "acumulado antigo" }
        : await openLateDeliveryPi(sb, lateSale, async (payload) => {
            const r = await fetch(`${url}/functions/v1/correios-pedido-informacao`, {
              method: "POST", headers: { Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
              body: JSON.stringify(payload), signal: AbortSignal.timeout(25000),
            });
            return { status: r.status, data: await r.json().catch(() => null) };
          });
      if (!pi.ok && !pi.skipped) console.error("support-late-delivery-pi", s.id, pi.error);
      outcome.text = lateDeliveryText(nome, lateInfo.info, ctx.deps.trackingLastEvent?.(lateInfo.ref) ?? lateInfo.info.ultimo_evento ?? null, pi.ok);
      outcome.handoff = { motivo: "atraso_grande", resumo: lateDeliverySummary(outcome.handoff?.resumo ?? triage.justificativa, lateInfo.info.dias_desde_envio, pi) };
      outcome.lateDelivery = true;
      outcome.actions = [...outcome.actions, { acao: "abrir_pedido_informacao_correios", pedido: { pedido: lateInfo.ref }, resultado: { aberto: pi.ok, protocolo: pi.protocolo, ja_existia: pi.existing, erro: pi.error, pulado: pi.skipped ?? null } }];
    }
    const dec = finalDecision(outcome, orders);
    if (dryRun) {
      await flushLogs();
      return json({
        dry_run: true, id: s.id, simulated_triage: simulatedTriage, attempts: dryAttempts,
        before: { decision: s.decision, reason: s.reason, text: s.suggested_text, link_type: s.link_type, exchange_offered: s.exchange_offered },
        after: { decision: dec.decision, reason: dec.reason, text: outcome.text, link_type: outcome.link?.tipo ?? null,
          return_flow_state: outcome.returnFlowState ?? null, return_flow_reason: outcome.returnFlowReason ?? null,
          return_flow_pending_link: outcome.returnFlowPendingLink ?? null, handoff: outcome.handoff ?? null },
      });
    }
    if (outcome.resolved) {
      await flushLogs();
      await sb.from("support_auto_suggestions").update({ ...base, ai_status: "ok", status: "ignorada", decision: "nada", reason: dec.reason }).eq("id", s.id).eq("status", "processando");
      return json({ ignored: "caso_ja_resolvido" });
    }
    // Coorte da conversa livre (free_mode_pct): responde de verdade quando o fluxo não tem ação/caso protegido; tudo registrado.
    let free: FreeOutcome | null = null; let freeApplied = false;
    if (!lateInfo && !backlog && !isPurchaseBanned && inFreeModeCohort(s.phone, st.free_mode_pct ?? 0)) {
      const t0 = Date.now(); const freeModel = st.ai_agent_model;
      try {
        free = await runFreeAgent(languageModel({ ...cfg, guardedFetch: budgetGateway(sb, meta, "agente") }, freeModel), rules, nome, conv, {
          ...ctx.deps, orders, invoice: invoiceFor,
          credits: async () => {
            const [{ data: cb }, { data: vc }] = await Promise.all([
              sb.rpc("available_cashbacks_for_phone", { p_phone: s.phone }),
              sb.rpc("available_vouchers_for_target", { p_phone: s.phone, p_limit: 10 }),
            ]);
            return { cashback: (cb ?? []).map((c: any) => ({ valor: c.cashback_amount, compra_minima: c.min_purchase, validade: c.expires_at })), vale_troca: (vc ?? []).filter((v: any) => v.is_available).map((v: any) => ({ saldo: v.saldo, validade: v.validade })) };
          },
          exchanges: async () => {
            const ids = [...saleIds.values()];
            if (!ids.length) return [];
            const { data } = await sb.from("correios_reverse_shipments").select("status,created_at,valid_until,codigo_objeto").in("sale_id", ids).order("created_at", { ascending: false }).limit(10);
            return (data ?? []).map((r: any) => ({ status: r.status, codigo: r.codigo_objeto, valido_ate: r.valid_until }));
          },
        } as any, log, freeModel, cfg.timeoutMs, true);
        freeApplied = freeModeReplaces({ ...outcome, handoff: outcome.handoff }, free) && !forbiddenContractClaim(free.text);
        await sb.from("support_ai_attempts").insert({ suggestion_id: s.id, kind: "conversa_livre", attempt: 1, model: freeModel, ok: true, duration_ms: Date.now() - t0,
          response_text: free.text.slice(0, 2000), tools_used: free.tools,
          outcome: (free.handoff ? "equipe:" + free.handoff : "resolvida_sem_equipe") + (freeApplied ? "|enviada" : "|fluxo_atual:" + dec.reason).slice(0, 120) });
      } catch (err) {
        await sb.from("support_ai_attempts").insert({ suggestion_id: s.id, kind: "conversa_livre", attempt: 1, model: freeModel, ok: false, duration_ms: Date.now() - t0,
          error: String((err as Error)?.message || err).slice(0, 300), outcome: "falha" });
      }
    }
    // Link pedido pela conversa livre (já conferido na elegibilidade) vira a mesma ação de link do fluxo.
    const freeLink = freeApplied && free?.link && saleIds.get(free.link.ref) ? free.link : null;
    const link = outcome.link ?? freeLink;
    const linkSale = link ? saleIds.get(link.ref) : null;
    const linkRef = link?.ref;
    const linkOrder = linkRef ? orders.find((o) => o.ref === linkRef) : null;
    await flushLogs();
    await sb.from("support_auto_suggestions").update({
      ...base,
      intent: link ? link.tipo : base.intent,
      ai_status: "ok", status: "nova", decision: freeApplied ? (freeLink ? "enviar_link" : "conversa") : dec.decision, reason: freeApplied ? "conversa_livre" : dec.reason,
      suggested_text: freeApplied ? disclose(free!.text) : dec.decision === "conversa" || dec.decision === "enviar_link" ? disclose(outcome.text) : outcome.text, agent_actions: outcome.actions, exchange_offered: outcome.exchangeOffered,
      handoff_summary: freeApplied ? null : outcome.handoff?.resumo ?? null, script_version: script?.version ?? null,
      sale_id: linkSale ?? (orders.length === 1 ? saleIds.get("P1") : null), sale_channel: linkOrder ? "online" : null,
      link_type: link?.tipo ?? null, customer_name: nome,
      // Um grupo de pedidos por pacote físico; o banco cria um link (agrupado ou não) por grupo.
      link_groups: outcome.linkGroups?.length ? outcome.linkGroups.map((g) => g.refs.map((r) => saleIds.get(r)).filter(Boolean)) : null,
      would_route_support: !freeApplied && !(outcome.policyAnswer || outcome.refundPolicyAnswer) && shouldRouteSupport(triage.categoria, !!outcome.handoff),
      prazo_por_envio: !!outcome.prazoPorEnvio,
      tracking_info: outcome.tracking ? { pedido: outcome.tracking.ref, ...outcome.tracking.info } : null,
      other_instances: ctx.otherInstances, consolidation_target: outcome.consolidation ?? null,
      cpf_different_phone: outcome.cpfDifferentPhone ?? false,
      return_flow_state: outcome.returnFlowState ?? null,
      return_flow_reason: outcome.returnFlowReason ?? null,
      return_flow_pending_link: outcome.returnFlowPendingLink ?? null,
      return_flow_continuation: flowContinuation,
    }).eq("id", s.id).eq("status", "processando");
    if (outcome.correiosAlert || outcome.handoff?.motivo === "correios_recusou_codigo") {
      try { await notifyCorreiosRefusal(sb); } catch (err) { console.error("support-correios-alert", (err as Error).message); }
    }
    if (outcome.defect && !dryRun) {
      try { await recordDefect(sb, s, nome, outcome, linkSale ?? (orders.length === 1 ? saleIds.get("P1") ?? null : null), linkOrder ?? (orders.length === 1 ? orders[0] : null)); }
      catch (err) { console.error("support-defect-report", (err as Error).message); }
    }
    // Linha SUPORTE e envio real só passam pelas travas do banco no modo automático.
    if (st.auto_reply_mode === 'auto') {
      await sb.rpc('support_auto_route', { p_id: s.id });
      const { data: queued, error: queueError } = await sb.rpc('support_suggestion_auto_enqueue', { p_id: s.id, ...(minAvailableAt ? { p_min_available_at: minAvailableAt } : {}) });
      if (queueError) { console.error("support-auto-enqueue", s.id, queueError.message); return json({ ok: true, decision: freeApplied ? "conversa_livre" : dec.decision, queue_error: queueError.message }); }
      return json({ ok: true, decision: freeApplied ? "conversa_livre" : dec.decision, queued });
    }
    return json({ ok: true, decision: dec.decision });
  } catch (e) {
    await flushLogs();
    const msg = String((e as Error)?.message || e);
    if (dryRun) return json({ dry_run: true, id: s.id, error: msg.slice(0, 300), attempts: dryAttempts }, 200);
    if (/teto_diario/i.test(msg)) {
      // Teto estourado: nunca ignora a cliente — vai para Em suporte com o motivo, e o alerta de 100% sai na hora.
      try { await notifyBudget(sb); } catch (err) { console.error("support-budget-alert", (err as Error).message); }
      return fallback(`teto diário da IA | ${msg}`.slice(0, 300));
    }
    if (/ia_pausada_10min/i.test(msg)) return fallback(`IA indisponível (pausa de 10 min) | ${msg}`.slice(0, 300));
    if (/No output generated|triagem_vazia_ou_invalida/i.test(msg) && !hasPendingCustomerRequest(conv)) {
      await sb.from("support_auto_suggestions").update({
        ai_status: "ok", ai_error: null, status: "ignorada", decision: "nada",
        reason: "conversa_encerrada_sem_pedido", suggested_text: null, handoff_summary: null,
        would_route_support: false, auto_send_after: null,
      }).eq("id", s.id).eq("status", "processando");
      return json({ ignored: "conversa_encerrada_sem_pedido" });
    }
    console.error("support-ai-agent", msg);
    if ((e as any)?.supportAiExhausted) {
      // Todos os provedores falharam nesta conversa: conta para a pausa geral (3x/15 min → 10 min) e a cliente vai para Em suporte.
      try {
        const { data: out } = await sb.rpc("support_ai_outage_record", { p_suggestion: s.id, p_reason: msg.slice(0, 300) });
        if (out?.new) await notifyAiOutagePause(sb, msg, out.until);
      } catch (err) { console.error("support-ai-outage", (err as Error).message); }
      return fallback(`IA indisponível | ${msg}`.slice(0, 300));
    }
    return fallback(msg.slice(0, 300));
  }
}));

/** Registra o caso de defeito; com foto real, guarda cópia na pasta privada e deixa aguardando o "Defeito confirmado" da equipe. */
// deno-lint-ignore no-explicit-any
async function recordDefect(sb: any, s: any, nome: string | null, outcome: any, sid: string | null, order: any) {
  const item = order?.itens?.[0];
  const sourceId = `${s.phone}:${sid ?? "sem_pedido"}`;
  const { data: existing } = await sb.from("product_defect_reports").select("id,status,photo_path").eq("source", "suporte_ia").eq("source_id", sourceId).maybeSingle();
  let id = existing?.id as string | undefined;
  if (!id) {
    const { data: ins, error } = await sb.from("product_defect_reports").insert({
      source: "suporte_ia", source_id: sourceId, occurred_at: s.created_at, customer_name: nome, phone: s.phone, sale_id: sid,
      product_name: item?.produto ?? null, size: item?.tamanho ?? null,
      description: outcome.defect.description || s.incoming_text?.slice(0, 300) || null, status: "registrado",
    }).select("id").single();
    if (error) throw error;
    id = ins.id;
  }
  const photoUrl: string | null = outcome.defect.photoUrl ?? null;
  if (["aprovado", "recusado"].includes(existing?.status)) return;
  if (existing?.photo_path) {
    if (sid && outcome.defect.awaitingApproval && existing.status === "registrado") await sb.from("product_defect_reports").update({ status: "aguardando_aprovacao" }).eq("id", id).eq("status", "registrado");
    return;
  }
  if (!photoUrl) return;
  const res = await fetch(photoUrl);
  if (!res.ok) throw new Error(`foto_indisponivel_${res.status}`);
  const type = res.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) throw new Error("foto_nao_e_imagem");
  const path = `${id}/${Date.now()}.${type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg"}`;
  const { error: upErr } = await sb.storage.from("defect-photos").upload(path, new Uint8Array(await res.arrayBuffer()), { contentType: type, upsert: false });
  if (upErr) throw upErr;
  await sb.from("product_defect_reports").update({ photo_path: path, photo_url: photoUrl, ...(sid && outcome.defect.awaitingApproval ? { status: "aguardando_aprovacao" } : {}) })
    .eq("id", id).in("status", ["registrado", "aguardando_aprovacao"]);
}
