import { supabase } from "@/integrations/supabase/client";
import { isOnlineOnlyStore } from "@/lib/pos/onlineStore";
import { ITEM_CHUNK, RPC_CHUNK, readInChunks } from "./chunkedRead";
import { filterExpeditionGateway } from "@/lib/expeditionGateway";
import type { ExchangeLock } from "./exchangeReplacementLock";


export type ExpStage =
  | "novo"
  | "preparacao"
  | "separacao"
  | "aguardando"
  | "conferencia"
  | "concluido";

export const EXP_STAGES: { id: ExpStage; label: string; color: string; bg: string }[] = [
  { id: "novo", label: "Novos Pedidos", color: "text-exp-new", bg: "bg-exp-new" },
  { id: "preparacao", label: "Preparação", color: "text-exp-prep", bg: "bg-exp-prep" },
  { id: "separacao", label: "Separação", color: "text-exp-pick", bg: "bg-exp-pick" },
  { id: "aguardando", label: "Aguardando", color: "text-amber-500", bg: "bg-amber-500" },
  { id: "conferencia", label: "Conferência", color: "text-exp-check", bg: "bg-exp-check" },
  { id: "concluido", label: "Concluídos", color: "text-exp-done", bg: "bg-exp-done" },
];

/**
 * Fluxo explícito: a etapa AGUARDANDO é um desvio (pedido com produto faltando),
 * nunca o próximo passo automático da Separação.
 */
const NEXT_MAP: Record<ExpStage, ExpStage | null> = {
  novo: "preparacao",
  preparacao: "separacao",
  separacao: "conferencia",
  aguardando: "conferencia",
  conferencia: "concluido",
  concluido: null,
};

const PREV_MAP: Record<ExpStage, ExpStage | null> = {
  novo: null,
  preparacao: "novo",
  separacao: "preparacao",
  aguardando: "separacao",
  conferencia: "separacao",
  concluido: "conferencia",
};

export const nextStage = (s: ExpStage): ExpStage | null => NEXT_MAP[s] ?? null;

export const prevStage = (s: ExpStage): ExpStage | null => PREV_MAP[s] ?? null;


export type ExpOrigin = "live" | "whatsapp" | "online";

export const ORIGIN_LABEL: Record<ExpOrigin, string> = {
  live: "Live",
  whatsapp: "WhatsApp",
  online: "Online",
};

/** Rótulo curto do canal de venda (coluna pos_sales.sales_channel). */
export const CHANNEL_SHORT_LABEL: Record<string, string> = {
  presencial: "Loja",
  whatsapp: "WhatsApp",
  live: "Live",
  site: "Site",
  link_online: "Link",
};

export const orderChannelLabel = (o: ExpOrder): string =>
  (o.sales_channel && CHANNEL_SHORT_LABEL[o.sales_channel]) || ORIGIN_LABEL[o.origin] || "Online";

export interface ExpItem {
  id: string;
  sale_id: string;
  sku: string | null;
  barcode: string | null;
  product_name: string | null;
  variant_name: string | null;
  size: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  /** Quantas unidades deste item já foram separadas (etapa AGUARDANDO). */
  expedition_picked_qty?: number | null;
  /** Quantidades do item que já foram destinadas manualmente a cada etapa. */
  expedition_conference_qty?: number | null;
  expedition_waiting_qty?: number | null;
  expedition_completed_qty?: number | null;
  /** Desde quando o par está em Aguardando e quem informou a falta (preenchido pelo servidor). */
  expedition_waiting_since?: string | null;
  expedition_waiting_by?: string | null;
  /** Quantidade original antes do recorte visual por etapa. */
  expedition_total_qty?: number;
}

export interface ExpOrder {
  id: string;
  /** Quando a leitura da troca já foi feita, usado só para ordenar a fila. */
  exchangeLock?: ExchangeLock;
  /** Leituras que falharam para este pedido: a tela mostra "não carregado", nunca zero. */
  load_gaps?: ("items" | "delivery")[];
  updated_at?: string;
  tracking_url?: string | null;
  delivery_days?: string | null;
  store_id: string;
  /** Nome da loja de origem da venda (usado no modo "todas as lojas"). */
  store_name?: string | null;
  created_at: string;
  paid_at: string | null;
  total: number;
  discount: number;
  subtotal: number;
  status: string;
  sale_type: string | null;
  payment_method: string | null;
  payment_method_detail: string | null;
  payment_gateway: string | null;
  payment_details: any;
  notes: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  customer_cpf: string | null;
  shipping_address: any;
  shipping_notes: string | null;
  seller_id: string | null;
  seller_name?: string | null;
  event_id: string | null;
  event_name?: string | null;
  source_order_id: string | null;
  expedition_stage: ExpStage;
  expedition_group_id: string | null;
  expedition_finished_at: string | null;
  shipped_at?: string | null;
  shipped_source?: string | null;
  /** Pedido avançou com produto faltando — aviso grande "AGUARDANDO PRODUTO PRA FAZER ENVIO". */
  expedition_waiting_products?: boolean | null;
  expedition_stock_missing?: boolean | null;
  expedition_stock_missing_note?: string | null;

  shipping_carrier: string | null;
  shipping_cost: number | null;
  tracking_code: string | null;
  tracking_carrier: string | null;
  courier_name: string | null;
  pickup_store_id: string | null;
  /** Nome da loja de retirada, quando houver. */
  pickup_store_name?: string | null;
  has_gift?: boolean | null;
  gift_description?: string | null;
  gift_added_at?: string | null;
  gift_after_completion?: boolean | null;
  /** Pedido liberado para expedição sem pagamento — recebe na entrega (mototaxista). */
  payment_on_delivery?: boolean | null;
  expected_payment_method?: string | null;
  delivery_payment_received_at?: string | null;
  delivery_payment_method?: string | null;
  instagram?: string | null;
  delivery_method?: string | null;
  /** Retirada na loja agendada (data prevista). */
  pickup_date?: string | null;
  is_store_pickup?: boolean | null;
  /** Foto do comprovante de retirada/entrega assinado (pasta privada). */
  delivery_receipt_path?: string | null;
  delivery_receipt_at?: string | null;
  /** Prioridade de envio SEDEX (marcada na Live ou aqui na Expedição). */
  is_sedex?: boolean | null;
  /** Tipo de envio solicitado pelo cliente: sedex | correios | transportadora. */
  shipping_type?: string | null;
  /** Canal de venda (presencial | whatsapp | live | site | link_online). */
  sales_channel?: string | null;
  items: ExpItem[];
  /**
   * Preenchido apenas quando o card representa um ENVIO UNIFICADO
   * (vários pedidos do mesmo cliente agrupados por expedition_group_id).
   * Contém os ids de TODAS as vendas do grupo, incluindo a principal.
   */
  group_order_ids?: string[];
  group_snapshots?: { id: string; stage: string; updated_at?: string }[];
  origin: ExpOrigin;
  is_avulso: boolean;
  avulso_ready: boolean;
  is_test?: boolean;
  /** Telefone do cliente já resolvido (venda ou metadados do link/PIX). */
  resolved_phone?: string | null;
  /** Vendedor(a) que gerou o link/PIX — venda, metadados do link ou atendimento no chat. */
  seller_label?: string | null;
  seller_source?: "sale" | "link" | "chat" | null;
  /** Instância de WhatsApp em que a conversa/link aconteceu. */
  wa_number_id?: string | null;
  wa_instance_label?: string | null;
}

/**
 * A Expedição só existe para pedidos PAGOS.
 * Links de pagamento/PIX gerados e ainda não quitados ficam em `online_pending`
 * (ou `pending` / `pending_pickup` / `payment_failed`) e NÃO podem aparecer aqui.
 */
export const UNPAID_STATUSES = ["online_pending", "pending", "pending_pickup", "payment_failed", "cancelled"];
export const PAID_FILTER = "paid_at.not.is.null,status.in.(completed,paid,pending_sync)";

export const onlyDigits = (v?: string | null) => (v || "").replace(/\D/g, "");

export const salePhone = (sale: any): string | null => {
  const pd = sale?.payment_details || {};
  const raw = sale?.customer_phone || pd.customer_phone || pd.customer_whatsapp || "";
  const d = onlyDigits(raw);
  return d.length >= 8 ? d : null;
};


export const getOrigin = (sale: any): ExpOrigin => {
  if (sale.sale_type === "live") return "live";
  const lo = sale.payment_details?.link_origin;
  if (lo === "whatsapp_chat" || lo === "chat") return "whatsapp";
  return "online";
};

/** Cobranças sem produto (link avulso / PIX avulso do WhatsApp) */
export const isAvulsoSale = (sale: any): boolean => {
  const pd = sale?.payment_details || {};
  if (pd.is_avulso === true) return true;
  if (pd.is_custom_amount === true) return true;
  if (pd.link_origin === "custom_link") return true;
  if ((sale?.notes || "").toLowerCase().includes("avulso")) return true;
  return false;
};

/** Avulso só pode avançar após o vendedor completar produto + dados + envio */
export const isAvulsoReady = (sale: any): boolean =>
  sale?.payment_details?.avulso_completed === true;

export const SHIPPING_OPTIONS = [
  "Correios PAC",
  "Correios SEDEX",
  "J&T Express",
  "Jadlog",
  "Loggi",
  "Transportadora",
  "Mototaxi",
  "Retirada na loja",
];

/**
 * Formas de envio = lista padrão + transportadoras cadastradas em
 * Configurações > Prestadores de serviço (nunca quebra se a consulta falhar).
 */
export async function fetchShippingOptions(): Promise<string[]> {
  try {
    const { data } = await supabase
      .from("service_providers" as any)
      .select("name, provider_type, is_active")
      .eq("is_active", true);
    const extra = ((data || []) as any[])
      .filter((p) => p.provider_type === "transportadora")
      .map((p) => String(p.name).trim())
      .filter(Boolean);
    const all = [...SHIPPING_OPTIONS];
    for (const n of extra) if (!all.some((o) => o.toLowerCase() === n.toLowerCase())) all.splice(all.length - 2, 0, n);
    return all;
  } catch {
    return [...SHIPPING_OPTIONS];
  }
}

export const isPickup = (c?: string | null) => (c || "").toLowerCase().includes("retirada");

export const isMototaxi = (c?: string | null) => (c || "").toLowerCase().includes("moto");

export const isCarrierWithTracking = (c: string) => !!c && !isMototaxi(c) && !isPickup(c);


export const trackingLink = (code: string) =>
  `https://www.melhorrastreio.com.br/rastreio/${encodeURIComponent(code)}`;

export const brl = (v: number | null | undefined) =>
  (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Regex sem diferença de acento para a busca de nome no servidor:
 * "marcia" vira m[aáàâãä]rc[iíìîï][aáàâãä] e acha só "Márcia"/"Marcia".
 * Palavras separadas podem ter qualquer coisa entre elas ("marcia silva").
 */
export function accentInsensitiveRegex(term: string): string {
  const groups: Record<string, string> = {
    a: "[aáàâãä]", e: "[eéèêë]", i: "[iíìîï]", o: "[oóòôõö]", u: "[uúùûü]", c: "[cç]", n: "[nñ]",
  };
  const words = term
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9@._\s-]/g, " ")
    .split(/\s+/).filter(Boolean);
  return words
    .map((w) => w.replace(/[.]/g, "\\.").split("").map((ch) => groups[ch] || ch).join(""))
    .join(".*");
}

/**
 * Carrega os pedidos da Expedição.
 * `storeId = "all"` traz os pedidos de TODAS as lojas (expedir tudo de um lugar só).
 * A loja de origem de cada venda nunca é alterada: as ações continuam gravando
 * na própria venda, então a conclusão fica registrada na loja original.
 */
export const CONCLUDED_PAGE = 200;
export interface ConcludedPage { limit: number; offset: number; product?: string; meta?: { hasMore: boolean } }

export async function fetchExpeditionOrders(
  storeId: string,
  stage: ExpStage,
  finishedRange?: { from?: string; to?: string },
  gateway = "all",
  search?: string,
  page?: { limit: number; offset: number; shipping?: string; origin?: string },
  concluded?: ConcludedPage,
): Promise<ExpOrder[]> {
  const allStores = storeId === "all";
  let pageIds: string[] | undefined;
  if (page) {
    // Paginated path is mobile-only (desktop never passes `page`): v2 adds all-stores + shipping/origin filters.
    const { data, error } = await supabase.rpc("mobile_pdv_expedition_ids_v2", {
      p_store_id: allStores ? null : storeId, p_stage: stage, p_search: search || "", p_limit: page.limit, p_offset: page.offset,
      p_shipping: page.shipping || "all", p_origin: page.origin || "all",
    });
    if (error) throw error;
    pageIds = data || [];
    if (!pageIds.length) return [];
  }
  // Concluídos (computador): busca por produto no servidor, em todos os concluídos do período.
  let productIds: string[] | undefined;
  const productTerm = (concluded?.product || "").trim();
  if (concluded && productTerm.length >= 2) {
    const { data, error } = await supabase.rpc("expedition_concluded_product_search" as never, {
      p_store_id: allStores ? null : storeId, p_product: productTerm, p_from: finishedRange?.from ?? null, p_to: finishedRange?.to ?? null,
      p_customer: (search || "").trim() || null, p_limit: concluded.limit, p_offset: concluded.offset,
    } as never);
    if (error) throw error;
    productIds = ((data || []) as { sale_id: string }[]).map((r) => r.sale_id);
    if (concluded.meta) concluded.meta.hasMore = productIds.length >= concluded.limit;
    if (!productIds.length) return [];
  }
  const SALE_COLS =
    "id, store_id, created_at, paid_at, total, discount, subtotal, status, sale_type, payment_method, payment_method_detail, payment_gateway, payment_details, notes, customer_id, customer_name, customer_phone, customer_email, customer_cpf, shipping_address, shipping_notes, shipping_cost, seller_id, event_id, source_order_id, expedition_stage, expedition_group_id, expedition_finished_at, shipped_at, shipped_source, shipping_carrier, tracking_code, tracking_carrier, courier_name, pickup_store_id, has_gift, gift_description, gift_added_at, gift_after_completion, payment_on_delivery, expected_payment_method, delivery_payment_received_at, delivery_payment_method, pickup_date, is_store_pickup, delivery_receipt_path, delivery_receipt_at, is_sedex, shipping_type, sales_channel, expedition_waiting_products, expedition_stock_missing, expedition_stock_missing_note";


  const itemStage = stage === "separacao" || stage === "aguardando" || stage === "conferencia";
  const baseQuery = () => {
    let q = supabase
      .from("pos_sales")
      .select(SALE_COLS + (page ? ",updated_at,tracking_url,delivery_days" : ""))
      .in("sale_type", ["live", "online"])
      .order("created_at", { ascending: stage !== "concluido" });
    // Concluídos em páginas: ordem estável e uma linha a mais só para saber se há próxima página.
    if (concluded) q = productIds ? q.order("id").limit(concluded.limit) : q.order("id").range(concluded.offset, concluded.offset + concluded.limit);
    else q = q.limit(page ? page.limit : allStores ? 800 : 400);
    if (pageIds) q = q.in("id", pageIds);
    if (productIds) q = q.in("id", productIds);
    q = itemStage
      ? q.in("expedition_stage", ["separacao", "aguardando", "conferencia"])
      : q.eq("expedition_stage", stage);
    if (!allStores) q = q.eq("store_id", storeId);
    // Filtragem server-side por data de conclusão da expedição.
    // Só aplicamos quando há intervalo definido — senão excluíria os
    // pedidos ainda não concluídos (expedition_finished_at = null).
    if (finishedRange?.from) q = q.gte("expedition_finished_at", finishedRange.from);
    if (finishedRange?.to) q = q.lte("expedition_finished_at", finishedRange.to);
    // Busca no servidor (Concluídos): procura em TODOS os pedidos, não só nos carregados.
    const term = (search || "").trim().replace(/[,()*%\\"]/g, " ").trim();
    if (!page && !productIds && term.length >= 3) {
      const digits = term.replace(/\D/g, "");
      const parts = [`customer_name.imatch.${accentInsensitiveRegex(term)}`, `customer_email.ilike.*${term}*`, `tracking_code.ilike.*${term}*`];
      if (digits.length >= 4) parts.push(`customer_phone.ilike.*${digits}*`, `customer_cpf.ilike.*${digits}*`);
      if (/^[0-9a-f-]{8,36}$/i.test(term) && term.length === 36) parts.push(`id.eq.${term}`);
      q = q.or(parts.join(","));
    }
    // PostgREST's generated select type is too deep for a recursive generic constraint.
    return filterExpeditionGateway(q as any, gateway);
  };



  let { data: sales, error } = page
    ? await baseQuery()
    : concluded
      // Uma consulta só (pago OU pagamento na entrega), para a página não depender de duas listas.
      ? await baseQuery().or(`and(status.not.in.(${UNPAID_STATUSES.join(",")}),or(${PAID_FILTER})),and(payment_on_delivery.is.true,status.neq.cancelled)`)
      : await baseQuery().not("status", "in", `(${UNPAID_STATUSES.join(",")})`).or(PAID_FILTER);

  // Fallback defensivo: se o filtro composto falhar no PostgREST, ainda exibimos
  // a aba (apenas com o filtro simples de status não-pagos).
  if (error && (page || concluded)) throw error;
  if (error) {
    const retry = await baseQuery().not("status", "in", `(${UNPAID_STATUSES.join(",")})`);
    if (retry.error) throw retry.error;
    sales = retry.data as any;
  }

  // Pedidos liberados como PAGAMENTO NA ENTREGA entram na Expedição mesmo
  // sem pagamento confirmado (mototaxista recebe no ato da entrega).
  let rows = (sales || []) as any[];
  try {
    const { data: podSales } = page || concluded ? { data: [] } : await baseQuery().eq("payment_on_delivery", true);
    for (const s of (podSales || []) as any[]) {
      if (s.status === "cancelled") continue;
      if (!rows.some((r) => r.id === s.id)) rows.push(s);
    }
  } catch {
    /* best-effort */
  }

  if (concluded && !productIds) {
    if (concluded.meta) concluded.meta.hasMore = rows.length > concluded.limit;
    rows = rows.slice(0, concluded.limit);
  }
  if (!rows.length) return [];


  // Loja 100% online (Site/Live) não tem vendedora humana: nenhuma venda dela
  // pode ser atribuída a vendedora/atendente. Avaliado pela loja DE ORIGEM de
  // cada venda (importante no modo "todas as lojas").


  const ids = rows.map((s) => s.id);
  const sellerIds = [...new Set(rows.map((s) => s.seller_id).filter(Boolean))];
  const eventIds = [...new Set(rows.map((s) => s.event_id).filter(Boolean))];
  const orderIds = [...new Set(rows.map((s) => s.source_order_id).filter(Boolean))];
  const phones = [...new Set(rows.map((s) => salePhone(s)).filter(Boolean))] as string[];


  const [itemsRes, sellersRes, eventsRes, ordersRes, storesRes] = await Promise.all([
    // Itens em blocos de 100, um de cada vez: a lista inteira de pedidos não cabe no endereço da consulta
    // (com ~700 pedidos o servidor recusava tudo e os cartões apareciam com 0 item).
    readInChunks<any>(ids, ITEM_CHUNK, (chunk) => supabase.from("pos_sale_items").select("id,sale_id,sku,barcode,product_name,variant_name,size,quantity,unit_price,total_price,expedition_picked_qty,expedition_conference_qty,expedition_waiting_qty,expedition_completed_qty,expedition_waiting_since,expedition_waiting_by").in("sale_id", chunk)),
    sellerIds.length
      ? supabase.from("pos_sellers").select("id, name").in("id", sellerIds as string[])
      : Promise.resolve({ data: [] as any[] }),
    eventIds.length
      ? supabase.from("events").select("id, name").in("id", eventIds as string[])
      : Promise.resolve({ data: [] as any[] }),
    readInChunks<any>(orderIds as string[], ITEM_CHUNK, (chunk) => supabase.from("orders").select("id, delivery_method, is_pickup, pickup_store_id").in("id", chunk)),
    // Nome da loja de retirada (etiqueta RETIRADA — LOJA X)
    supabase.from("pos_stores").select("id, name"),
  ]);
  const storeNameMap = new Map(
    (((storesRes as any)?.data || []) as any[]).map((s: any) => [s.id, s.name]),
  );

  const itemsBySale = new Map<string, ExpItem[]>();
  const itemsFailed = new Set(itemsRes.failedIds);
  const deliveryFailed = new Set(ordersRes.failedIds);
  for (const it of itemsRes.rows) {
    const arr = itemsBySale.get(it.sale_id) || [];
    const total = Number(it.quantity) || 0;
    const conference = Math.max(0, Number(it.expedition_conference_qty) || 0);
    const waiting = Math.max(0, Number(it.expedition_waiting_qty) || 0);
    const completed = Math.max(0, Number(it.expedition_completed_qty) || 0);
    const stageQuantity =
      stage === "separacao"
        ? Math.max(0, total - conference - waiting - completed)
        : stage === "aguardando"
          ? waiting
          : stage === "conferencia"
            ? conference
            : total;
    if (!itemStage || stageQuantity > 0) {
      arr.push({ ...it, quantity: stageQuantity, expedition_total_qty: total } as ExpItem);
    }
    itemsBySale.set(it.sale_id, arr);
  }
  const sellerMap = new Map((sellersRes.data || []).map((s: any) => [s.id, s.name]));
  const eventMap = new Map((eventsRes.data || []).map((e: any) => [e.id, e.name]));
  const orderMap = new Map(ordersRes.rows.map((o: any) => [o.id, o]));

  // Enriquecimento opcional (atendente do chat + instância). NUNCA pode derrubar a lista:
  // é consultado por telefone exato e qualquer falha é ignorada.
  const instMap = new Map<string, string>();
  const attendantBySuffix = new Map<string, string>();
  const instBySuffix = new Map<string, string>();
  if (phones.length) {
    try {
      const [assignRes, instRes] = await Promise.all([
        readInChunks<any>(phones, RPC_CHUNK, (chunk) => supabase
          .from("chat_conversation_assignments")
          .select("phone, assigned_name, whatsapp_number_id, updated_at")
          .in("phone", chunk)
          .order("updated_at", { ascending: false })
          .limit(300)),
        supabase.from("whatsapp_numbers_safe").select("id, label, phone_display"),
      ]);
      for (const i of ((instRes as any).data || []) as any[]) {
        instMap.set(i.id, i.label || i.phone_display || "Instância");
      }
      for (const a of assignRes.rows) {
        const suf = onlyDigits(a.phone).slice(-8);
        if (!suf) continue;
        if (a.assigned_name && !attendantBySuffix.has(suf)) attendantBySuffix.set(suf, a.assigned_name);
        if (a.whatsapp_number_id && !instBySuffix.has(suf)) instBySuffix.set(suf, a.whatsapp_number_id);
      }
    } catch {
      /* enriquecimento é best-effort */
    }
  }


  const enriched = rows.map((s) => {
    const src = s.source_order_id ? orderMap.get(s.source_order_id) : null;
    const phone = salePhone(s);
    const suf = phone ? phone.slice(-8) : "";
    const storeIsOnlineOnly = isOnlineOnlyStore(storeNameMap.get(s.store_id) || "");
    const saleSeller = storeIsOnlineOnly ? null : s.seller_id ? sellerMap.get(s.seller_id) || null : null;
    const linkSeller = storeIsOnlineOnly ? null : s.payment_details?.seller_name || null;
    const chatSeller = storeIsOnlineOnly ? null : suf ? attendantBySuffix.get(suf) || null : null;
    const seller_label = saleSeller || linkSeller || chatSeller || null;
    const waId = suf ? instBySuffix.get(suf) || null : null;
    const gaps: ("items" | "delivery")[] = [];
    if (itemsFailed.has(s.id)) gaps.push("items");
    if (s.source_order_id && deliveryFailed.has(s.source_order_id)) gaps.push("delivery");
    return {
      ...s,
      ...(gaps.length ? { load_gaps: gaps } : {}),
      items: itemsBySale.get(s.id) || [],
      origin: getOrigin(s),
      is_avulso: isAvulsoSale(s),
      is_test: s.payment_details?.is_test === true,
      avulso_ready: isAvulsoReady(s),
      seller_name: saleSeller,
      seller_label,
      seller_source: saleSeller ? "sale" : linkSeller ? "link" : chatSeller ? "chat" : null,

      resolved_phone: phone,
      wa_number_id: waId,
      wa_instance_label: waId ? instMap.get(waId) || null : null,
      event_name: s.event_id ? eventMap.get(s.event_id) || null : null,
      instagram: s.payment_details?.instagram || null,
      pickup_date: s.pickup_date || null,
      is_store_pickup: !!s.is_store_pickup || !!src?.is_pickup,
      pickup_store_id: s.pickup_store_id || src?.pickup_store_id || null,
      pickup_store_name:
        storeNameMap.get(s.pickup_store_id || src?.pickup_store_id || "") || null,
      store_name: storeNameMap.get(s.store_id) || null,
      delivery_method:
        s.shipping_carrier ||
        (src?.is_pickup ? "Retirada na loja" : src?.delivery_method) ||
        s.tracking_carrier ||
        null,
    } as ExpOrder;
  // Pedido com itens não carregados fica na lista (com o aviso), para não sumir da etapa por falha de leitura.
  // e só aparece na aba da etapa gravada na venda, porque sem os itens não dá para saber em quais outras ele está.
  }).filter((order) => !itemStage || order.items.length > 0 || (!!order.load_gaps?.includes("items") && order.expedition_stage === stage));
  return pageIds ? pageIds.flatMap(id => { const row = enriched.find(o => o.id === id); return row ? [row] : []; }) : enriched;
}


/** Página dos Concluídos no computador: 200 por vez, com busca por cliente e por produto feitas no servidor. */
export async function fetchConcludedPage(
  storeId: string,
  finishedRange: { from?: string; to?: string } | undefined,
  gateway: string,
  search: string | undefined,
  page: { limit: number; offset: number; product?: string },
): Promise<{ orders: ExpOrder[]; hasMore: boolean }> {
  const meta = { hasMore: false };
  const orders = await fetchExpeditionOrders(storeId, "concluido", finishedRange, gateway, search, undefined, { ...page, meta });
  return { orders, hasMore: meta.hasMore };
}

export const customerKey = (o: ExpOrder) =>
  (o.customer_id ||
    (o.customer_phone || "").replace(/\D/g, "").slice(-8) ||
    (o.customer_name || "").toLowerCase().trim() ||
    o.id) as string;

/**
 * Junta os pedidos de um ENVIO UNIFICADO em um único "pedido" de conferência.
 * A venda mais antiga vira a principal (dados do cliente/envio/NF-e) e os itens
 * de todas as vendas do grupo são somados. Não altera nada no banco.
 */
export function mergeExpeditionGroup(list: ExpOrder[]): ExpOrder {
  if (list.length <= 1) return list[0];
  const sorted = [...list].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  const master = sorted[0];
  return {
    ...master,
    items: sorted.flatMap((o) => o.items),
    total: sorted.reduce((s, o) => s + (Number(o.total) || 0), 0),
    subtotal: sorted.reduce((s, o) => s + (Number(o.subtotal) || 0), 0),
    discount: sorted.reduce((s, o) => s + (Number(o.discount) || 0), 0),
    has_gift: sorted.some((o) => !!o.has_gift),
    gift_description:
      sorted.map((o) => o.gift_description).filter(Boolean).join(" | ") || master.gift_description,
    gift_after_completion: sorted.some((o) => !!o.gift_after_completion),
    expedition_waiting_products: sorted.some((o) => !!o.expedition_waiting_products),
    expedition_stock_missing: sorted.some((o) => !!o.expedition_stock_missing),
    expedition_stock_missing_note: sorted.map((o) => o.expedition_stock_missing_note).filter(Boolean).join(" | ") || null,
    payment_on_delivery: sorted.some((o) => !!o.payment_on_delivery),
    expected_payment_method:
      sorted.find((o) => o.payment_on_delivery && o.expected_payment_method)?.expected_payment_method ||
      master.expected_payment_method,
    ...(sorted.some((o) => o.load_gaps?.length) ? { load_gaps: [...new Set(sorted.flatMap((o) => o.load_gaps || []))] } : {}),
    group_order_ids: sorted.map((o) => o.id),
    group_snapshots: sorted.map(o => ({ id: o.id, stage: o.expedition_stage, ...(o.updated_at ? { updated_at: o.updated_at } : {}) })),
  };
}
