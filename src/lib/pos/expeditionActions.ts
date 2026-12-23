import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { EXP_STAGES, type ExpItem, type ExpOrder, type ExpStage, isCarrierWithTracking, isMototaxi, isPickup } from "./expedition";
import { trackingCarrierFor, trackingCarrierMismatch } from "@/lib/logistics/trackingInput";
import { attachRealTracking } from "@/lib/shipmentTracking";
import { saveExpeditionShippingCost } from "./expeditionShippingCost";

export const expeditionItemSnapshot = (item: ExpItem) => ({
  id: item.id, total_qty: item.expedition_total_qty ?? item.quantity, qty: Number(item.quantity) || 0,
  conference: Number(item.expedition_conference_qty) || 0, waiting: Number(item.expedition_waiting_qty) || 0,
  completed: Number(item.expedition_completed_qty) || 0, picked: Number(item.expedition_picked_qty) || 0,
});

/** Gravações diretas de etapa: se o banco recusar uma (ex.: outra pessoa já moveu o par), nada segue adiante. */
export function throwIfAnyError(results: { error: any }[]) {
  const failed = results.find((r) => r?.error)?.error;
  if (failed) throw failed;
}

export function expeditionOrderSnapshots(orders: ExpOrder[]) {
  return orders.flatMap(order => order.group_snapshots || (order.group_order_ids?.length ? order.group_order_ids : [order.id])
    .map(id => ({ id, stage: order.expedition_stage, ...(order.updated_at && id === order.id ? { updated_at: order.updated_at } : {}) })));
}

export async function moveExpeditionOrders(orders: ExpOrder[], target: ExpStage, mode: "advance" | "items" | "waiting" | "back" | "bulk_back" = "advance") {
  const { data, error } = await supabase.rpc("pos_expedition_transition", {
    p_orders: expeditionOrderSnapshots(orders), p_mode: mode, p_target: target,
    p_items: mode === "advance" || mode === "bulk_back" ? [] : orders.flatMap(o => o.items.map(expeditionItemSnapshot)),
    ...(target === "concluido" ? { p_finished_at: new Date().toISOString() } : {}),
  });
  if (error) throw error;
  if (target === "preparacao" && mode === "advance") await autoUnifyOnPreparation(expeditionOrderSnapshots(orders).map(o => o.id));
  return data;
}

/**
 * Ao entrar na Preparação o servidor une num envio os pedidos da mesma cliente, mesma live e mesmo endereço.
 * Uma chamada por avanço; se falhar o pedido já avançou e a equipe é avisada (o aviso ao concluir continua valendo).
 */
async function autoUnifyOnPreparation(saleIds: string[]) {
  try {
    const { data, error } = await supabase.rpc("expedition_auto_unify" as any, { p_sale_ids: saleIds });
    if (error) throw error;
    const unified = Number((data as any)?.unified) || 0;
    if (unified > 0) toast.success("Pedidos da mesma cliente unidos em 1 envio", { description: "Mesma live e mesmo endereço. Dá para desfazer na Preparação." });
  } catch {
    toast.warning("Não consegui unir sozinho os pedidos da mesma cliente", { description: "Confira na Preparação se ela tem mais de um pedido." });
  }
}

export interface ExpeditionShipping {
  carrier: string; tracking: string; trackingUrl: string; deliveryDays: string; courier: string;
  cost: number; courierProviderId?: string; storeId?: string;
}
/** Same existing desktop guards; mobile only uses already-configured shipping in Phase 1. */
export function expeditionShippingError(shipping: ExpeditionShipping): string | null {
  if (!shipping.carrier) return "Selecione a forma de envio";
  if (isCarrierWithTracking(shipping.carrier) && !shipping.tracking.trim()) return "Informe o código de rastreio";
  if (isMototaxi(shipping.carrier) && !shipping.courier.trim()) return "Informe o entregador";
  if (!isPickup(shipping.carrier) && !(shipping.cost >= 0)) return "Informe o valor do envio";
  return null;
}

/** Pedidos com conclusão em andamento nesta aba: clique duplo ou duas telas não disparam a mesma conclusão duas vezes. */
const finishingSales = new Set<string>();
export const FINISH_IN_PROGRESS_MESSAGE = "A conclusão deste pedido já está em andamento";

export interface FinishOptions { partial?: boolean; snapshots?: { id: string; stage: string; updated_at?: string }[] }

export async function finishExpedition(order: ExpOrder, checks: Record<string, { scanned: boolean; feet_ok: boolean; has_defect: boolean }>, shipping: ExpeditionShipping, options: FinishOptions = {}) {
  const errorMessage = expeditionShippingError(shipping);
  if (errorMessage) throw new Error(errorMessage);
  const lockIds = order.group_order_ids?.length ? order.group_order_ids : [order.id];
  if (lockIds.some(id => finishingSales.has(id))) throw new Error(FINISH_IN_PROGRESS_MESSAGE);
  lockIds.forEach(id => finishingSales.add(id));
  try {
    return await runFinishExpedition(order, checks, shipping, options);
  } finally {
    lockIds.forEach(id => finishingSales.delete(id));
  }
}

const OPEN_STAGES = ["novo", "preparacao", "separacao", "aguardando", "conferencia"];

export interface FinishPreflight {
  /** Todas as vendas abertas do envio (o grupo inteiro), como o servidor exige. */
  snapshots: { id: string; stage: string; updated_at?: string }[];
  /** Pares que ficam para depois, já marcados como aguardando: só saem com "Enviar parcial". */
  waitingPending: number;
  /** Pares que não estão conferidos nem aguardando: impedem concluir. */
  outsidePending: number;
  /** Pares na conferência de outro pedido da mesma cliente que não estão nesta tela. */
  siblingConferencePending: number;
}

/**
 * Conferência feita só ao clicar em Concluir (2 leituras pequenas, por índice): o envio é o grupo inteiro,
 * então busca as vendas abertas da mesma cliente e o que delas ainda não está na conferência.
 */
export async function finishPreflight(order: ExpOrder): Promise<FinishPreflight> {
  const own = expeditionOrderSnapshots([order]);
  const snapshots = [...own];
  if (order.expedition_group_id) {
    const { data, error } = await supabase.from("pos_sales").select("id,expedition_stage,status,status_cancelamento,expedition_deleted_at")
      .eq("expedition_group_id", order.expedition_group_id).in("expedition_stage", OPEN_STAGES).limit(100);
    if (error) throw error;
    for (const row of (data || []) as any[]) {
      if (row.status === "cancelled" || row.status_cancelamento === "cancelado" || row.expedition_deleted_at) continue;
      if (!snapshots.some(s => s.id === row.id)) snapshots.push({ id: row.id, stage: row.expedition_stage });
    }
  }
  const { data: items, error: itemsError } = await supabase.from("pos_sale_items")
    .select("id,quantity,expedition_conference_qty,expedition_waiting_qty,expedition_completed_qty").in("sale_id", snapshots.map(s => s.id)).limit(1000);
  if (itemsError) throw itemsError;
  const sending = new Set(order.items.map(item => item.id));
  let waitingPending = 0, outsidePending = 0, siblingConferencePending = 0;
  for (const it of (items || []) as any[]) {
    const total = Number(it.quantity) || 0, done = Number(it.expedition_completed_qty) || 0;
    const conference = Number(it.expedition_conference_qty) || 0, waiting = Number(it.expedition_waiting_qty) || 0;
    const left = Math.max(0, total - done - (sending.has(it.id) ? (conference || total - done) : 0));
    waitingPending += Math.min(left, waiting);
    const outside = Math.max(0, left - waiting);
    if (!sending.has(it.id) && conference > 0) siblingConferencePending += Math.min(outside, conference);
    outsidePending += outside;
  }
  return { snapshots, waitingPending, outsidePending, siblingConferencePending };
}

export const GROUP_INCOMPLETE_MESSAGE = "Este envio tem mais pedidos da mesma cliente: confira todos antes de concluir. No computador eles aparecem juntos na Conferência.";
export const OUTSIDE_CONFERENCE_MESSAGE = "Este envio ainda tem produtos fora da conferência. Bipe todos antes de concluir, ou marque o que falta como aguardando.";
export const PARTIAL_CONFIRM_MESSAGE = (pairs: number) =>
  `Este pedido ainda tem ${pairs} ${pairs === 1 ? "par" : "pares"} aguardando produto.\n\nEnviar parcial: sai agora um pacote só com o que foi conferido, com este código de rastreio.\n\nO que falta fica como "restante" e sai depois em outro pacote, com etiqueta e código de rastreio novos.`;

export interface OtherOpenOrder { id: string; created_at: string; stage: string; pairs: number; same_address: boolean }

/** Outros pedidos abertos da mesma cliente fora deste envio (1 leitura, só ao clicar em Concluir). null = não deu para conferir. */
export async function loadOtherOpenOrders(saleIds: string[]): Promise<OtherOpenOrder[] | null> {
  try {
    const { data, error } = await supabase.rpc("expedition_customer_open_orders" as any, { p_sale_ids: saleIds });
    if (error || !Array.isArray(data)) return null;
    return (data as any[]).map(r => ({ id: String(r.id), created_at: String(r.created_at || ""), stage: String(r.stage || ""), pairs: Number(r.pairs) || 0, same_address: !!r.same_address }));
  } catch { return null; }
}

const pairsText = (n: number) => `${n} ${n === 1 ? "par" : "pares"}`;
export const SEPARATE_SHIPMENT_ACTION = "Enviar separado mesmo assim";
export const SEPARATE_SHIPMENT_MESSAGE = (others: OtherOpenOrder[]) => {
  const pairs = others.reduce((sum, o) => sum + o.pairs, 0);
  const lines = others.map(o => {
    const day = o.created_at ? new Date(o.created_at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }) : "";
    const stage = EXP_STAGES.find(s => s.id === o.stage)?.label || o.stage;
    return `• Pedido #${o.id.slice(0, 8).toUpperCase()}${day ? ` de ${day}` : ""} — ${pairsText(o.pairs)} — ${stage}${o.same_address ? " — mesmo endereço" : " — outro endereço"}`;
  });
  return `Esta cliente tem mais ${others.length} ${others.length === 1 ? "pedido" : "pedidos"} (${pairsText(pairs)}) ainda ${others.length === 1 ? "aberto" : "abertos"}, fora deste pacote:\n\n${lines.join("\n")}\n\nSe concluir agora, ela recebe em pacotes separados. Tem certeza?`;
};
export const SEPARATE_UNKNOWN_MESSAGE = "Não consegui conferir se esta cliente tem outros pedidos abertos.\n\nOlhe na lista antes de concluir, para ela não receber em pacotes separados.";

export type FinishConfirm = (message: string, action: string) => Promise<boolean>;

/**
 * Concluir com as mesmas travas no computador e no celular: envio inteiro (grupo), envio parcial só com
 * confirmação e aviso quando o código não combina com a transportadora. Devolve null se a pessoa desistiu.
 */
export async function finishExpeditionGuarded(order: ExpOrder, checks: Record<string, { scanned: boolean; feet_ok: boolean; has_defect: boolean }>, shipping: ExpeditionShipping, confirm: FinishConfirm) {
  const errorMessage = expeditionShippingError(shipping);
  if (errorMessage) throw new Error(errorMessage);
  const mismatch = trackingCarrierMismatch(shipping.tracking, shipping.carrier);
  if (mismatch && !(await confirm(`${mismatch}\n\nConfira a etiqueta antes de continuar.`, "O código está certo, continuar"))) return null;
  const preflight = await finishPreflight(order);
  if (preflight.siblingConferencePending > 0) throw new Error(GROUP_INCOMPLETE_MESSAGE);
  if (preflight.outsidePending > 0) throw new Error(OUTSIDE_CONFERENCE_MESSAGE);
  // Envio separado da mesma cliente pode acontecer, mas nunca sem a pessoa ver e confirmar.
  const others = await loadOtherOpenOrders(preflight.snapshots.map(s => s.id));
  if (others === null) { if (!(await confirm(SEPARATE_UNKNOWN_MESSAGE, "Já conferi, concluir"))) return null; }
  else if (others.length && !(await confirm(SEPARATE_SHIPMENT_MESSAGE(others), SEPARATE_SHIPMENT_ACTION))) return null;
  const partial = preflight.waitingPending > 0;
  if (partial && !(await confirm(PARTIAL_CONFIRM_MESSAGE(preflight.waitingPending), "Enviar parcial"))) return null;
  const result = await finishExpedition(order, checks, shipping, { partial, snapshots: preflight.snapshots });
  if (others?.length) {
    // Registro de quem confirmou o envio separado; o pedido já saiu, então uma falha aqui não desfaz nada.
    try { await supabase.rpc("_expedition_log_event" as any, { p_sale: order.id, p_kind: "separate_shipment", p_details: { other_sale_ids: others.map(o => o.id), sale_ids: preflight.snapshots.map(s => s.id) } }); } catch { /* registro auxiliar */ }
  }
  return result;
}

async function runFinishExpedition(order: ExpOrder, checks: Record<string, { scanned: boolean; feet_ok: boolean; has_defect: boolean }>, shipping: ExpeditionShipping, options: FinishOptions = {}) {
  const { data, error } = await supabase.rpc("pos_expedition_transition", {
    p_orders: options.snapshots || expeditionOrderSnapshots([order]), p_mode: "finish", p_finished_at: new Date().toISOString(),
    p_items: order.items.map(item => ({ ...expeditionItemSnapshot(item), ...checks[item.id] })),
    p_shipping: { carrier: shipping.carrier, tracking_carrier: trackingCarrierFor(shipping.trackingUrl, shipping.tracking, shipping.carrier),
      tracking: shipping.tracking, tracking_url: shipping.trackingUrl, delivery_days: shipping.deliveryDays, courier: shipping.courier,
      ...(options.partial === undefined ? {} : { partial: options.partial }) },
  });
  if (error) throw error;
  const result = data as { stage: ExpStage; allCompleted: boolean; partial?: boolean; stages?: Record<string, string> };
  const groupIds = order.group_order_ids?.length ? order.group_order_ids : [order.id];
  // Só recebe o rastreio real quem saiu de verdade: venda concluída ou com item conferido neste envio.
  const sentSales = new Set(order.items.map(item => (item as any).sale_id).filter(Boolean));
  const shippedIds = result?.stages
    ? Object.keys(result.stages).filter(id => result.stages![id] === "concluido" || sentSales.has(id))
    : groupIds;
  // NÃO REMOVER: these two post-commit browser side effects existed before mobile, in this order.
  // A conflict throws above, so it cannot attach tracking or duplicate a delivery cost.
  if (shipping.tracking.trim() && shippedIds.length) await attachRealTracking({ saleIds: shippedIds, realCode: shipping.tracking.trim(), carrier: trackingCarrierFor(shipping.trackingUrl, shipping.tracking, shipping.carrier) });
  await saveExpeditionShippingCost({ saleId: order.id, storeId: shipping.storeId || order.store_id,
    carrier: shipping.carrier, courierProviderId: shipping.courierProviderId, courierName: shipping.courier,
    cost: shipping.cost || 0, customerName: order.customer_name });
  return result;
}
