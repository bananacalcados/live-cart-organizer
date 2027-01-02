// Contexto do agente de suporte (conversa, pedidos e dependências das ferramentas), usado pelo
// agente em modo sombra e pelo treino. Escrita de evidência somente no agente real; ids não vão para a IA.
import type { AgentDeps, ConvMessage, OrderCtx, TrackingInfo } from "./support-ai.ts";
import { firstName } from "./support-ai.ts";
import { consolidationAllowed, cpfIdentityConfirmed, humanOtherInstances, unifyMessages, validCpf, type SupportFacts } from "./support-policy.ts";
import { customerReceiptFromConversation } from "./support-received-date.ts";
import { consultSupportRefund } from "./support-refund.ts";
import { normalizeInstagramHandle } from "./instagram-support.ts";
import { SUPPORT_NAME_QUESTION_MARK, distinctSupportCustomerNames, supportPhoneDddKey, supportSalesMatchingAnswers } from "./support-phone.ts";
import type { SupportReverseCodeContext } from "./support-reverse-code.ts";
import { firstCodeDeadline, pickActiveExchange, salesInProgress, type SupportActiveExchange } from "./support-active-exchange.ts";
import { supportDeliveryEvidence } from "./support-delivery-evidence.ts";
import { withRequestDate, type DatedText } from "./support-request-date.ts";
import { fetchCorreiosEvents } from "./correios-tracking.ts";
import { fetchFrenetEvents, guessServiceCode, isDeliveredEvent, mergeRealEvents } from "./frenet-tracking.ts";

export const ONLINE_CHANNELS = ["site", "live", "link_online", "whatsapp"];
export const TRACK_BASE = "https://checkout.bananacalcados.com.br/rastreio/";

export type SupportContext = {
  conv: ConvMessage[]; orders: OrderCtx[]; nome: string | null;
  saleIds: Map<string, string>;
  deps: Omit<AgentDeps, "offersAlreadyMade" | "maxOffers">;
  otherInstances: { id: string; label: string }[];
  instagramHandle: string | null;
  nameConfirmationRequired: boolean;
  nameConfirmationFailed: boolean;
  configure: (facts: SupportFacts, category?: string) => void;
};

// deno-lint-ignore no-explicit-any
type Sb = any;

export async function loadConversation(sb: Sb, phone: string, numberId: string | null, until?: string): Promise<ConvMessage[]> {
  const { data, error } = await sb.rpc("support_unified_messages", { p_phone: phone, p_until: until ?? new Date().toISOString(), p_limit: 200 });
  if (error) throw new Error("historico_unificado_indisponivel");
  return unifyMessages(data ?? []);
}

export async function buildSupportContext(sb: Sb, s: { id?: string; mode_at_creation?: string; phone: string; whatsapp_number_id: string | null; channel: string },
  opts: { shareLastEvent: boolean; until?: string; saleId?: string; sourceKey?: string; allowReceiptSend?: boolean }): Promise<SupportContext> {
  let conv: ConvMessage[];
  let instagramHandle: string | null = null;
  if (s.channel === "instagram") {
    const { data, error } = await sb.from("whatsapp_messages").select("message,direction,created_at,whatsapp_number_id,sender_user_id,sender_name").eq("phone", s.phone).eq("channel", "instagram").lte("created_at", opts.until ?? new Date().toISOString()).order("created_at", { ascending: false }).limit(60);
    if (error) throw new Error("historico_instagram_indisponivel");
    instagramHandle = normalizeInstagramHandle((data ?? []).find((m: any) => m.sender_name)?.sender_name) || null;
    conv = (data ?? []).filter((m: any) => m.message && !String(m.message).startsWith("💬 Comentário")).reverse().map((m: any) => ({ from: m.direction === "incoming" ? "cliente" : "loja", text: m.message, at: m.created_at, instance_id: m.whatsapp_number_id, instance: "Instagram", human: m.direction === "outgoing" && !!m.sender_user_id }));
    if (!instagramHandle) {
      const { data: link } = await sb.from("instagram_user_links").select("username").eq("ig_user_id", s.phone).limit(1).maybeSingle();
      instagramHandle = normalizeInstagramHandle(link?.username) || null;
    }
  } else conv = await loadConversation(sb, s.phone, s.whatsapp_number_id, opts.until);
  let s8 = s.channel === "instagram" ? "" : String(s.phone || "").replace(/\D/g, "").slice(-8);
  const saleIds = new Map<string, string>(); const saleShip = new Map<string, string | null>(); const shipKeys = new Map<string, string | null>(); const itemSku = new Map<string, string | null>();
  const sims = new Map<string, any>();
  let reverseRows: any[] = [];
  const saleCreatedAt = new Map<string, string>();
  let orders: OrderCtx[] = []; let nome: string | null = null;
  let latestSaleAt: string | null = null;
  let scopedSaleIds: string[] = [];
  let facts: SupportFacts = {};
  let nameConfirmationRequired = false;
  let nameConfirmationFailed = false;
  const otherInstances = [...new Map(conv.filter(m => m.instance_id && m.instance_id !== s.whatsapp_number_id).map(m => [m.instance_id, { id: m.instance_id as string, label: m.instance ?? "WhatsApp" }])).values()];
  const humanIds = humanOtherInstances(conv, s.whatsapp_number_id, Date.parse(opts.until ?? new Date().toISOString()));
  const { data: conversationNames } = await sb.from("whatsapp_conversations").select("sender_name").eq("phone", s.phone).limit(1);
  let conversationName = firstName(conversationNames?.[0]?.sender_name);
  if (s.channel === "instagram") {
    const { data: byProviderId } = await sb.from("customers_unified").select("id,name,phone_suffix8,instagram_handle").eq("instagram_user_id", s.phone).limit(5);
    let candidates = byProviderId ?? [];
    if (!candidates.length && instagramHandle) {
      const { data: byHandle } = await sb.from("customers_unified").select("id,name,phone_suffix8,instagram_handle").ilike("instagram_handle", instagramHandle).limit(5);
      candidates = byHandle ?? [];
    }
    const phoneKeys = [...new Set<string>(candidates.map((c: any) => String(c.phone_suffix8 || "").replace(/\D/g, "").slice(-8)).filter((v: string) => v.length === 8))];
    if (phoneKeys.length === 1) s8 = phoneKeys[0];
    conversationName = firstName(candidates[0]?.name);
    nome = conversationName;
  }
  if (opts.saleId || s8.length === 8) {
    let saleQuery = sb.from("pos_sales").select("id,created_at,sales_channel,status,customer_name,customer_phone,status_cancelamento,shipped_at,expedition_finished_at,expedition_group_id,tracking_code,payment_method,external_order_id,tiny_order_number");
    saleQuery = opts.saleId ? saleQuery.eq("id", opts.saleId) : saleQuery.eq("phone_suffix8", s8);
    // Pedido original também pelo telefone da reversa/troca (mesmos 8 dígitos): venda "cancelada por troca/devolução" segue valendo para o suporte.
    const linked = new Set<string>();
    if (!opts.saleId && s8.length === 8) {
      const [{ data: revs }, { data: exs }] = await Promise.all([
        sb.from("correios_reverse_shipments").select("sale_id,codigo_objeto,valid_until,created_at").ilike("customer_phone", `%${s8}`).order("created_at", { ascending: false }).limit(5),
        sb.from("exchange_requests").select("sale_id").ilike("phone", `%${s8}`).order("created_at", { ascending: false }).limit(5),
      ]);
      for (const r of [...(revs ?? []), ...(exs ?? [])]) if (r?.sale_id) linked.add(r.sale_id);
      reverseRows = (revs ?? []).filter((r: any) => r.codigo_objeto);
    }
    const { data: sales } = await saleQuery.gte("created_at", new Date(Date.now() - 60 * 864e5).toISOString())
      .in("status", ["completed", "paid"]).order("created_at", { ascending: false }).limit(60);
    const extraIds = [...linked].filter((id) => !(sales ?? []).some((x: any) => x.id === id));
    const { data: extra } = extraIds.length
      ? await sb.from("pos_sales").select("id,created_at,sales_channel,status,customer_name,customer_phone,status_cancelamento,motivo_cancelamento,shipped_at,expedition_finished_at,expedition_group_id,tracking_code,payment_method,external_order_id,tiny_order_number").in("id", extraIds).in("status", ["completed", "paid"])
      : { data: [] };
    const valid = [...(sales ?? []), ...(extra ?? [])]
      .filter((x: any) => String(x.status_cancelamento ?? "") !== "cancelado" || linked.has(x.id))
      .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
    if (s.channel === "whatsapp" && !opts.saleId) {
      const phoneKey = supportPhoneDddKey(s.phone);
      const matched = valid.filter((x: any) => supportPhoneDddKey(x.customer_phone) === phoneKey);
      valid.splice(0, valid.length, ...matched);
      if (distinctSupportCustomerNames(valid).length > 1) {
        const challenge = [...conv].reverse().find((m) => m.from === "loja" && m.text.includes(SUPPORT_NAME_QUESTION_MARK));
        if (!challenge) nameConfirmationRequired = true;
        else {
          const answers = conv.filter((m) => m.from === "cliente" && m.at > challenge.at).map((m) => m.text);
          const named = supportSalesMatchingAnswers(valid, answers);
          if (named.length) valid.splice(0, valid.length, ...named);
          else nameConfirmationFailed = true;
        }
        if (nameConfirmationRequired || nameConfirmationFailed) valid.splice(0, valid.length);
      } else if (valid.length > 1) {
        // Se já perguntamos nome completo ou nº do pedido para desambiguar vários pedidos, tenta cruzar a resposta.
        const challenge = [...conv].reverse().find((m) => m.from === "loja" && m.text.includes(SUPPORT_NAME_QUESTION_MARK));
        if (challenge) {
          const answers = conv.filter((m) => m.from === "cliente" && m.at > challenge.at).map((m) => m.text);
          const narrowed = supportSalesMatchingAnswers(valid, answers);
          if (narrowed.length === 1) valid.splice(0, valid.length, ...narrowed);
        }
      }
    }
    if (valid.length > 5) valid.splice(5);
    const ids = valid.map((x: any) => x.id);
    scopedSaleIds = ids;
    latestSaleAt = valid[0]?.created_at ?? null;
    for (const x of valid) {
      saleCreatedAt.set(x.id, String(x.created_at ?? ""));
      saleShip.set(x.id, x.shipped_at ?? x.expedition_finished_at ?? x.created_at ?? null);
      shipKeys.set(x.id, x.expedition_group_id ? `g:${x.expedition_group_id}` : x.tracking_code ? `t:${x.tracking_code}` : null);
    }
    const [{ data: items }, { data: simRows }] = await Promise.all([
      ids.length ? sb.from("pos_sale_items").select("sale_id,product_name,size,variant_name,quantity,sku").in("sale_id", ids) : Promise.resolve({ data: [] }),
      ids.length ? sb.from("shipment_simulations").select("id,sale_id,tracking_code,stage,stage_history,posted_at,delivered_at,incident_type,merged_into_id,real_events,real_tracking_code,real_carrier,real_service_code,last_real_sync,created_at").in("sale_id", ids) : Promise.resolve({ data: [] }),
    ]);
    // Envio único: segue para o envio principal quando o pedido foi unificado.
    const parentIds = [...new Set((simRows ?? []).map((z: any) => z.merged_into_id).filter(Boolean))];
    const { data: parents } = parentIds.length
      ? await sb.from("shipment_simulations").select("id,sale_id,tracking_code,stage,stage_history,posted_at,delivered_at,incident_type,merged_into_id,real_events,real_tracking_code,real_carrier,real_service_code,last_real_sync,created_at").in("id", parentIds)
      : { data: [] };
    for (const z of simRows ?? []) {
      // Unificado mas ainda não despachado (sem envio próprio): mostra a etapa do próprio pedido.
      const parent = z.merged_into_id ? (parents ?? []).find((p: any) => p.id === z.merged_into_id) : null;
      const eff = parent && !(saleShip.get(z.sale_id) == null && ["em_separacao", "separado"].includes(z.stage)) ? parent : z;
      const prev = sims.get(z.sale_id);
      if (!prev || String(z.created_at) > String(prev.created_at)) sims.set(z.sale_id, eff);
    }
    nome = conversationName ?? firstName(valid[0]?.customer_name);
    if (nameConfirmationRequired || nameConfirmationFailed) nome = null;
    orders = valid.map((x: any, i: number) => {
      const ref = `P${i + 1}`; saleIds.set(ref, x.id);
      const its = (items ?? []).filter((it: any) => it.sale_id === x.id).map((it: any, j: number) => {
        itemSku.set(`${ref}:I${j + 1}`, it.sku ?? null);
        return { item: `I${j + 1}`, produto: it.product_name, tamanho: it.size ?? it.variant_name ?? null, quantidade: it.quantity };
      });
      const sim = sims.get(x.id);
      return { ref, data: x.created_at.slice(0, 10), canal: ONLINE_CHANNELS.includes(x.sales_channel) ? "online" : "loja", status: x.status,
        entregue_em: sim?.delivered_at?.slice(0, 10) ?? null, itens: its, payment_method: x.payment_method ?? null } as OrderCtx;
    });
  }

  // Mensagens recebidas da cliente desde a entrega, em todas as instâncias do telefone (uma leitura por data, só quando o prazo deu vencido).
  const requestWindow = new Map<string, Promise<DatedText[]>>();
  const customerMessagesSince = (deliveredAt: string, untilMs: number): Promise<DatedText[]> => {
    const fromConv = () => conv.filter((m) => m.from === "cliente").map((m) => ({ text: m.text, at: m.at }));
    if (s.channel === "instagram" || s8.length !== 8) return Promise.resolve(fromConv());
    if (!requestWindow.has(deliveredAt)) {
      const to = new Date(Math.min(untilMs, Date.parse(deliveredAt) + 15 * 864e5)).toISOString();
      requestWindow.set(deliveredAt, (async () => {
        const { data, error } = await sb.rpc("support_customer_messages_window", { p_phone: s.phone, p_from: deliveredAt, p_to: to });
        return error || !Array.isArray(data) ? fromConv() : [...(data as DatedText[]), ...fromConv()];
      })());
    }
    return requestWindow.get(deliveredAt)!;
  };
  // Troca/devolução da cliente (todas as instâncias, pelos pedidos do telefone); onlyInProgress aplica a regra de "em andamento".
  const loadExchange = async (ref: string | null | undefined, onlyInProgress: boolean): Promise<SupportActiveExchange | null> => {
      const targetIds = ref && saleIds.get(ref) ? [saleIds.get(ref)!] : scopedSaleIds;
      if (!targetIds.length) return null;
      const nowMs = Date.parse(opts.until ?? "") || Date.now();
      const [{ data: revs }, { data: exs }, { data: tds }] = await Promise.all([
        sb.from("correios_reverse_shipments").select("sale_id,status,codigo_objeto,valid_until,tracking_status,tracking_posted_at,tracking_delivered_at,tracking_last_event,created_at").in("sale_id", targetIds).order("created_at", { ascending: false }).limit(10),
        sb.from("exchange_requests").select("sale_id,request_type,status,reverse_shipping_code,created_at").in("sale_id", targetIds).order("created_at", { ascending: false }).limit(10),
        sb.from("trocas_devolucoes").select("pedido_original_id,pedido_novo_id,tipo,status,codigo_postagem_reversa,created_at,updated_at,cancelada_em").in("pedido_original_id", targetIds).order("created_at", { ascending: false }).limit(10),
      ]);
      const exTypeBySale = new Map<string, "troca" | "devolucao">();
      for (const r of [...(tds ?? []), ...(exs ?? [])]) {
        const sid = r.pedido_original_id ?? r.sale_id;
        const raw = String(r.tipo ?? r.request_type ?? "").toLowerCase();
        if (sid && !exTypeBySale.has(sid) && (raw === "troca" || raw === "devolucao")) exTypeBySale.set(sid, raw);
      }
      const rows: SupportActiveExchange[] = [
        ...(revs ?? []).map((r: any) => ({
          source: "rev" as const, saleId: r.sale_id, tipo: exTypeBySale.get(r.sale_id) ?? null, status: String(r.status || ""),
          code: r.codigo_objeto ?? null, validUntil: r.valid_until ? String(r.valid_until).slice(0, 10) : null,
          postedAt: r.tracking_posted_at ?? null, deliveredAt: r.tracking_delivered_at ?? null, createdAt: String(r.created_at || ""),
          // Só vale como último status quando o rastreio já mostra postagem.
          lastEvent: r.tracking_posted_at && r.tracking_status !== "nao_postado" ? r.tracking_last_event ?? null : null,
          open: !["cancelada", "cancelado", "erro"].includes(String(r.status || "").toLowerCase()),
        })),
        ...(exs ?? []).map((r: any) => ({
          source: "ex" as const, saleId: r.sale_id, tipo: (r.request_type === "devolucao" ? "devolucao" : r.request_type === "troca" ? "troca" : null) as "troca" | "devolucao" | null,
          status: String(r.status || ""), code: r.reverse_shipping_code ?? null, validUntil: null, postedAt: null,
          createdAt: String(r.created_at || ""), open: !["cancelado", "cancelada", "recusado"].includes(String(r.status || "").toLowerCase()),
        })),
        ...(tds ?? []).map((r: any) => ({
          source: "td" as const, closedAt: r.cancelada_em ?? (["concluida", "cancelada"].includes(String(r.status)) ? r.updated_at ?? null : null),
          saleId: r.pedido_original_id, tipo: (r.tipo === "devolucao" ? "devolucao" : r.tipo === "troca" ? "troca" : null) as "troca" | "devolucao" | null,
          status: String(r.status || ""), code: r.codigo_postagem_reversa ?? null, validUntil: null, postedAt: null,
          createdAt: String(r.created_at || ""), open: !["cancelada"].includes(String(r.status || "").toLowerCase()),
        })),
      ];
      // Simulação "como era na hora": ignora o que foi aberto depois da mensagem analisada.
      const seen = opts.until ? rows.filter((r) => r.createdAt <= new Date(nowMs).toISOString()) : rows;
      const live = onlyInProgress ? salesInProgress(seen, nowMs) : null;
      const base = pickActiveExchange(live ? seen.filter((r) => live.has(r.saleId)) : seen);
      // Comprou de novo depois de abrir a troca e esse pedido novo não tem troca: pode ser pedido de troca dele.
      const opened = base ? seen.filter((r) => r.saleId === base.saleId).map((r) => r.createdAt).sort()[0] : "";
      const newerOrderFree = !!base && !!live && !ref && scopedSaleIds.some((id) => !live.has(id) && (saleCreatedAt.get(id) ?? "") > opened);
      const picked = base ? { ...base, newerOrderFree, firstValidUntil: firstCodeDeadline(seen, base.saleId), ref: [...saleIds.entries()].find(([, id]) => id === base.saleId)?.[0] ?? null } : null;
      if (!picked || picked.tipo === "devolucao" || !["concluida", "concluido"].includes(picked.status.toLowerCase())) return picked;
      // Troca concluída: informa o despacho do novo par (duas leituras por id, só neste caso).
      const newIds = [...new Set((tds ?? []).filter((r: any) => r.pedido_original_id === picked.saleId && r.status === "concluida" && r.pedido_novo_id).map((r: any) => String(r.pedido_novo_id)))].slice(0, 10);
      if (!newIds.length) return picked;
      const [{ data: news }, { data: nsims }] = await Promise.all([
        sb.from("pos_sales").select("id,shipped_at,status_cancelamento").in("id", newIds),
        sb.from("shipment_simulations").select("sale_id,tracking_code,merged_into_id").in("sale_id", newIds),
      ]);
      const shipped = (news ?? []).filter((x: any) => x.shipped_at && String(x.status_cancelamento || "ativo") === "ativo")
        .sort((a: any, b: any) => String(b.shipped_at).localeCompare(String(a.shipped_at)))[0];
      if (!shipped) return picked;
      const sim = (nsims ?? []).find((x: any) => x.sale_id === shipped.id);
      let publicCode: string | null = sim?.tracking_code ?? null;
      if (sim?.merged_into_id) {
        const { data: master } = await sb.from("shipment_simulations").select("tracking_code").eq("id", sim.merged_into_id).maybeSingle();
        publicCode = master?.tracking_code ?? publicCode;
      }
      return { ...picked, replacementShippedAt: String(shipped.shipped_at), replacementTrackUrl: publicCode ? TRACK_BASE + publicCode : null };
  };
  const deps: SupportContext["deps"] = {
    orders,
    deliveryEvidenceHandled: true,
    reverseCode: async (): Promise<SupportReverseCodeContext | null> => {
      if (!scopedSaleIds.length) return null;
      const [{ data: revs }, { data: exs }, { data: tds }] = await Promise.all([
        sb.from("correios_reverse_shipments").select("sale_id,status,codigo_objeto,valid_until,tracking_posted_at,created_at").in("sale_id", scopedSaleIds).order("created_at", { ascending: false }).limit(10),
        sb.from("exchange_requests").select("sale_id,status,reverse_shipping_code,created_at").in("sale_id", scopedSaleIds).order("created_at", { ascending: false }).limit(10),
        sb.from("trocas_devolucoes").select("pedido_original_id,status,codigo_postagem_reversa,created_at").in("pedido_original_id", scopedSaleIds).order("created_at", { ascending: false }).limit(10),
      ]);
      const rows = [
        ...(revs ?? []).map((r: any) => ({ saleId: r.sale_id, at: r.created_at, status: r.status, code: r.codigo_objeto, validUntil: r.valid_until, postedAt: r.tracking_posted_at, open: !["postada", "entregue", "cancelada", "cancelado", "concluida", "concluido", "erro"].includes(r.status) })),
        ...(exs ?? []).map((r: any) => ({ saleId: r.sale_id, at: r.created_at, status: r.status, code: r.reverse_shipping_code, validUntil: null, postedAt: null, open: !["concluido", "concluida", "cancelado", "cancelada", "recusado"].includes(r.status) })),
        ...(tds ?? []).map((r: any) => ({ saleId: r.pedido_original_id, at: r.created_at, status: r.status, code: r.codigo_postagem_reversa, validUntil: null, postedAt: null, open: !["concluida", "cancelada"].includes(r.status) })),
      ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const latest = rows[0];
      const latestSaleId = scopedSaleIds[0];
      return {
        latestOrderAt: latestSaleAt,
        latestRequestAt: latest?.at ?? null,
        latestOrderHasOpenRequest: rows.some((r) => r.saleId === latestSaleId && r.open),
        code: latest?.code ?? null,
        validUntil: latest?.validUntil ? String(latest.validUntil).slice(0, 10) : null,
        status: latest?.status ?? null,
        postedAt: latest?.postedAt ?? null,
      };
    },
    reverseInfo: async () => reverseRows[0] ? { codigo: String(reverseRows[0].codigo_objeto), valido_ate: reverseRows[0].valid_until ? String(reverseRows[0].valid_until).slice(0, 10) : null } : null,
    activeExchange: (ref?: string | null) => loadExchange(ref, false),
    exchangeInProgress: (ref?: string | null) => loadExchange(ref, true),


    checkEligibility: async (ref, tipo, reportedDate, reason, extraOpts) => {
      const id = saleIds.get(ref);
      if (!id) return { elegivel: "needs_human", motivo: "pedido_inexistente", prazo_ate: null };
      let { data, error } = await sb.rpc("check_exchange_eligibility", { p_order_ref: id, p_request_type: tipo, p_customer_reported_date: reportedDate ?? null, p_reason: reason ?? null });
      let deliveryUsed: Record<string, unknown> | null = null;
      const needsDeliveryEvidence = (r: string | undefined) => r === 'sem_data_de_entrega' || String(r || '').startsWith('retirada_nao_confirmada:');
      if (!error && (needsDeliveryEvidence(data?.reason) || data?.delivered_source === 'customer_informed')) {
        const sim = sims.get(id);
        // Item 4b / 5: tenta atualizar o rastreio real sob demanda antes de depender só da declaração da cliente.
        if (sim && sim.real_tracking_code && !sim.delivered_at && (!sim.last_real_sync || Date.now() - Date.parse(sim.last_real_sync) > 30 * 60_000)) {
          try {
            const trackingCode = String(sim.real_tracking_code).trim().toUpperCase();
            let nativeShipment: { servico_codigo: string } | null = null;
            if (sim.sale_id && /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(trackingCode)) {
              const { data: ns } = await sb.from("correios_shipments").select("servico_codigo")
                .eq("codigo_objeto", trackingCode).contains("sale_ids", [sim.sale_id])
                .not("status", "in", "(cancelada,erro)").order("created_at", { ascending: false }).limit(1).maybeSingle();
              nativeShipment = ns ?? null;
            }
            const fetched = nativeShipment
              ? await fetchCorreiosEvents(sb, trackingCode)
              : await fetchFrenetEvents(trackingCode, sim.real_service_code || guessServiceCode(sim.real_carrier), { carrier: sim.real_carrier });
            if (fetched?.events?.length) {
              const merged = mergeRealEvents(Array.isArray(sim.real_events) ? sim.real_events : [], fetched.events);
              const deliveredEv = [...merged].reverse().find((e) => isDeliveredEvent(e.description, sim.real_carrier, e));
              sim.real_events = merged;
              sim.last_real_sync = new Date().toISOString();
              if (opts.allowReceiptSend === true) {
                const patch: Record<string, unknown> = { real_events: merged, last_real_sync: sim.last_real_sync };
                if (deliveredEv) {
                  sim.delivered_at = deliveredEv.at;
                  Object.assign(patch, { delivered_at: deliveredEv.at, stage: "entregue", status: "delivered", delivered_source: "carrier", delivery_estimate: null });
                }
                await sb.from("shipment_simulations").update(patch).eq("id", sim.id);
              }
              if (deliveredEv) {
                const recheck = await sb.rpc("check_exchange_eligibility", { p_order_ref: id, p_request_type: tipo, p_customer_reported_date: reportedDate ?? null, p_reason: reason ?? null });
                if (!recheck.error) { data = recheck.data; error = recheck.error; }
              }
            }
          } catch { /* falha de consulta externa não interrompe o fluxo de evidência da cliente */ }
        }
      }
      if (!error && (needsDeliveryEvidence(data?.reason) || data?.delivered_source === 'customer_informed')) {
        const samePackage = scopedSaleIds.length === 1 || (shipKeys.get(id) != null && scopedSaleIds.every((sid) => shipKeys.get(sid) === shipKeys.get(id)));
        const allowDecl = samePackage || extraOpts?.selected === true;
        const allowPossession = extraOpts?.selected === true || scopedSaleIds.length === 1;
        const evidence = supportDeliveryEvidence(sims.get(id), conv, saleShip.get(id) ?? null,
          Date.parse(opts.until ?? new Date().toISOString()), allowDecl, allowPossession);
        if (evidence && (needsDeliveryEvidence(data?.reason) || evidence.source === 'carrier')) {
          const checked = await sb.rpc('support_delivery_eligibility', {
            p_sale: id, p_type: tipo, p_reason: reason ?? null, p_at: evidence.at,
            p_source: evidence.source, p_message_at: evidence.messageAt, p_persist: opts.allowReceiptSend === true && s.mode_at_creation === 'auto',
            p_suggestion: s.id ?? null,
          });
          data = checked.data; error = checked.error;
          if (!checked.error) deliveryUsed = { sale_id: id, at: evidence.at, source: evidence.source, message_at: evidence.messageAt };
        }
      }
      // Prazo pela data do PRIMEIRO pedido da cliente (todas as instâncias do telefone), não pela hora da resposta.
      if (!error && data) {
        const untilMs = Date.parse(opts.until ?? new Date().toISOString());
        data = await withRequestDate(data, {
          until: untilMs,
          loadMessages: (deliveredAt) => customerMessagesSince(deliveredAt, untilMs),
          recheck: async (requestAt) => {
            const again = await sb.rpc("support_request_eligibility", {
              p_sale: id, p_type: tipo, p_reason: reason ?? null, p_request_at: requestAt, p_reported: reportedDate ?? null, p_delivery: deliveryUsed,
              p_persist: opts.allowReceiptSend === true && s.mode_at_creation === "auto" && !!s.id, p_suggestion: s.id ?? null,
            });
            return again.error ? null : again.data;
          },
        });
      }
      if (error) return { elegivel: "needs_human", motivo: "erro_consulta", prazo_ate: null };
      return { elegivel: data?.eligible ?? "needs_human", motivo: data?.reason ?? "", prazo_ate: data?.deadline_at ? String(data.deadline_at).slice(0, 10) : null,
        taxa: data?.fee != null ? Number(data.fee) : null,
        regra_entrega: data?.delivered_source === 'customer_informed' ? 'entrega_informada_pela_cliente' : data?.delivered_source ? 'entrega_confirmada_no_rastreio' : 'sem_evidencia_de_entrega',
        entrega_em: data?.delivered_at ?? null, entrega_fonte: data?.delivered_source ?? null, pedido_da_cliente_em: data?.requested_at ?? null };
    },
    defectPhoto: async () => {
      if (s.channel === "instagram") return null;
      const { data } = await sb.from("whatsapp_messages").select("media_url").eq("phone", s.phone).eq("direction", "incoming")
        .eq("media_type", "image").not("media_url", "is", null).gte("created_at", new Date(Date.parse(opts.until ?? new Date().toISOString()) - 7 * 864e5).toISOString())
        .lte("created_at", opts.until ?? new Date().toISOString()).order("created_at", { ascending: false }).limit(1);
      return data?.[0]?.media_url ?? null;
    },
    // Só no envio real (nunca em simulação/treino): cria ou reaproveita o link do frete da troca fora do prazo.
    ...(opts.allowReceiptSend === true ? { lateFeeLink: async (ref: string) => {
      const id = saleIds.get(ref);
      if (!id) return { url: null, total: null, motivo: "pedido_inexistente" };
      const { data, error } = await sb.rpc("exchange_late_fee_link", { p_sale: id });
      if (error || !data?.ok) return { url: null, total: null, motivo: data?.reason ?? "erro_link_frete" };
      if (data.paid) return { url: null, total: null, paid: true, motivo: "frete_ja_pago" };
      return { url: `https://checkout.bananacalcados.com.br/checkout-loja/${data.store_id}/${data.sale_id}`, total: Number(data.total) };
    } } : {}),
    sizesInStock: async (ref, item) => {
      const sku = itemSku.get(`${ref}:${item}`);
      if (!sku) return { erro: "item_sem_codigo" };
      const { data: p } = await sb.from("pos_products").select("parent_sku").eq("sku", sku).not("parent_sku", "is", null).limit(1).maybeSingle();
      if (!p?.parent_sku) return { erro: "produto_sem_grade" };
      const { data: vs } = await sb.from("pos_products").select("size,stock").eq("parent_sku", p.parent_sku).gt("stock", 0).limit(200);
      return { tamanhos: [...new Set((vs ?? []).map((v: any) => String(v.size ?? "").trim()).filter(Boolean))].sort() as string[] };
    },
    shippedAt: async (ref) => {
      const id = saleIds.get(ref) ?? "";
      const t = trackingFromSim(sims.get(id), false);
      return t?.enviado_em ?? saleShip.get(id) ?? null;
    },
    customerReceivedDate: async (_ref, shippedAt) => customerReceiptFromConversation(conv, shippedAt, Date.parse(opts.until ?? new Date().toISOString())),
    // Mesmo pacote = mesmo grupo de expedição ou mesmo rastreio (pedidos unificados).
    shipmentKey: (ref) => { const id = saleIds.get(ref); return id ? shipKeys.get(id) ?? null : null; },
    tracking: async (ref) => trackingFromSim(sims.get(saleIds.get(ref) ?? ""), opts.shareLastEvent),
    trackingLastEvent: (ref) => trackingFromSim(sims.get(saleIds.get(ref) ?? ""), true)?.ultimo_evento ?? null,
    consultRefund: async (ref) => {
      const id = saleIds.get(ref);
      return id ? await consultSupportRefund(sb, id, opts.allowReceiptSend === true) : { status: "erro", error: "venda_nao_identificada" };
    },
    cpfLookup: async () => {
      const cpfMessage = [...conv].reverse().find(m => m.from === "cliente" && /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(m.text));
      const raw = cpfMessage?.text.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/)?.[0];
      if (!raw) return { found: false };
      // Raw digits never leave this server-side RPC or enter the AI transcript/actions/logs.
      const { data: candidate, error } = await sb.rpc("support_cpf_candidate", { p_phone: s.phone, p_cpf: raw, p_source_key: `${cpfMessage?.at}:${cpfMessage?.instance_id ?? ""}` });
      if (error) return { error: "consulta_cpf_indisponivel" };
      if (!validCpf(raw)) return { error: "cpf_invalido" };
      if (candidate?.error || !candidate?.found) return { error: candidate?.error ?? "cpf_sem_pedido_unico", multiple: !!candidate?.multiple };
      // Product confirmation must follow the actual identification question, not a model guess or an old product mention.
      const challenge = [...conv].reverse().find(m => m.from === "loja" && m.text.includes("Encontrei um pedido no nome de") && m.text.includes(candidate.product));
      const confirmation = challenge && conv.find(m => m.from === "cliente" && m.at > challenge.at && /\b(sim|isso|esse|essa|correto|correta)\b/i.test(m.text));
      const confirmedProduct = confirmation && facts.confirmed_product === candidate.product ? candidate.product : null;
      const confirmed = !!challenge && cpfIdentityConfirmed(conversationName, candidate.first_name, candidate.product, confirmedProduct);
      if (challenge && confirmation && !confirmed) return { error: "identidade_nao_confirmada" };
      if (confirmed) {
        const { data: attempt } = await sb.from("support_cpf_attempts").select("candidate_sale_id").eq("id", candidate.id).maybeSingle();
        if (!attempt?.candidate_sale_id) return { error: "cpf_sem_pedido" };
        const loaded = await buildSupportContext(sb, s, { ...opts, saleId: attempt.candidate_sale_id });
        deps.orders.splice(0, deps.orders.length, ...loaded.orders);
        for (const [ref, id] of loaded.saleIds) saleIds.set(ref, id);
        deps.checkEligibility = loaded.deps.checkEligibility;
        deps.lateFeeLink = loaded.deps.lateFeeLink;
        deps.tracking = loaded.deps.tracking;
        deps.shippedAt = loaded.deps.shippedAt;
        deps.sizesInStock = loaded.deps.sizesInStock;
        deps.consultRefund = loaded.deps.consultRefund;
        await sb.from("support_cpf_attempts").update({ confirmed: true }).eq("id", candidate.id).eq("confirmed", false);
      }
      return { found: true, first_name: candidate.first_name, product: candidate.product, month: candidate.month, confirmed, different_phone: true };
    },
  };
  return { conv, orders, nome, saleIds, deps, otherInstances, instagramHandle, nameConfirmationRequired, nameConfirmationFailed, configure: (value, category = "") => {
    facts = value;
    const target = value.same_subject_instance ?? "";
    deps.consolidation = humanIds.includes(target) && consolidationAllowed(conv, target, category) ? otherInstances.find(i => i.id === target) ?? null : null;
  } };
}

/** Mesmo link de rastreio enviado na confirmação de pagamento (/rastreio/<código BC>). */
export function trackingFromSim(sim: any, shareLastEvent: boolean, now = Date.now()): TrackingInfo | null {
  if (!sim) return { url: null, etapa: "sem_envio", enviado_em: null, entregue_em: null, ocorrencia: false, dias_desde_envio: null };
  const stage = ["em_separacao", "separado", "enviado", "entregue"].includes(sim.stage) ? sim.stage : "em_separacao";
  const sentAt: string | null = sim.stage_history?.enviado ?? (stage === "enviado" || stage === "entregue" ? sim.posted_at : null) ?? null;
  const evs = Array.isArray(sim.real_events) ? sim.real_events : [];
  const last = evs.length ? evs[evs.length - 1] : null;
  return {
    url: sim.tracking_code ? TRACK_BASE + sim.tracking_code : null,
    etapa: sim.delivered_at ? "entregue" : stage,
    enviado_em: sentAt ? String(sentAt).slice(0, 10) : null,
    entregue_em: sim.delivered_at ? String(sim.delivered_at).slice(0, 10) : null,
    ocorrencia: !!sim.incident_type,
    dias_desde_envio: sentAt ? Math.floor((now - new Date(sentAt).getTime()) / 864e5) : null,
    // Preparado e desligado (support_settings.tracking_share_last_event): último evento do rastreio, sem transportadora nem código real.
    ...(shareLastEvent && last ? { ultimo_evento: String(last.description ?? last.status ?? last.descricao ?? "").slice(0, 200) || null } : {}),
  };
}
