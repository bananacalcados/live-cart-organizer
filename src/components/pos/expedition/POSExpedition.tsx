import { moveExpeditionOrders } from "@/lib/pos/expeditionActions";
import { usePdvStoreEvents } from "@/hooks/usePdvStoreEvents";
import { useItemPhotos } from "@/hooks/useItemPhotos";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { syncWaitingProductsFlag } from "./waitingFlag";
import { expeditionQueueRank, hasMaximumExpeditionPriority } from "./maximumPriority";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Loader2, RefreshCw, Search, Package, Truck, ScanBarcode, CheckCircle2, PlayCircle, Layers, ChevronRight, ChevronLeft, MapPin, Store, Pencil, FlaskConical, Trash2, Filter, X, CheckSquare, Square, ShoppingCart, User, MessageCircle, Send, Clock, PauseCircle, ArrowRightLeft } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  EXP_STAGES,
  ExpOrder,
  ExpStage,
  ORIGIN_LABEL,
  brl,
  customerKey,
  fetchExpeditionOrders,
  fetchConcludedPage,
  CONCLUDED_PAGE,
  nextStage,
  prevStage,
  trackingLink,
  UNPAID_STATUSES,
  PAID_FILTER,
  mergeExpeditionGroup,
} from "./expeditionTypes";
import { ExpConferenceDialog } from "./ExpConferenceDialog";
import { ExpDivergenceReport } from "./ExpDivergenceReport";
import { ExpAvulsoEditDialog } from "./ExpAvulsoEditDialog";
import { ExpOrderEditDialog } from "./ExpOrderEditDialog";
import { ExpItemsEditDialog } from "./ExpItemsEditDialog";
import { ExpPickingList } from "./ExpPickingList";
import { ExpWaitingPanel } from "./ExpWaitingPanel";
import { POSTaskWhatsAppDialog } from "@/components/pos/POSTaskWhatsAppDialog";
import { WhatsAppChatDialog } from "@/components/WhatsAppChatDialog";
import { ExpTrackingSendDialog } from "./ExpTrackingSendDialog";
import { ExpPurchasePanel } from "./ExpPurchasePanel";
import { ExpBuyListPanel } from "./ExpBuyListPanel";
import { ExpDeliveryPaymentDialog } from "./ExpDeliveryPaymentDialog";
import { ExpDeleteOrderDialog } from "./ExpDeleteOrderDialog";
import { variantColorLabel, sizeDisplayLabel } from "@/lib/pos/expeditionVariantDisplay";
import { type ExchangeLock } from "@/lib/pos/exchangeReplacementLock";
import { loadCardExtras, refundFlagNotice, type ExtraKind, type RefundFlag } from "@/lib/pos/expeditionExtras";
import { RefundDialog } from "@/components/refunds/RefundDialog";
import { ItemsCount, LoadGapsBanner, emptyListMessage } from "./ExpLoadGaps";
import { ShipmentSimulations } from "@/components/expedition/ShipmentSimulations";
import { ExpPriceAdjustmentDialog } from "./ExpPriceAdjustmentDialog";
import { GatewayPriceRulesDialog } from "./GatewayPriceRulesDialog";
import { expeditionPriorityRank, isValadaresOrder, isSedexOrder, isStorePickupOrder } from "@/lib/expeditionPriority";
import { EXPEDITION_GATEWAYS, expeditionGatewayLabel } from "@/lib/expeditionGateway";
import { CreditCard, BadgePercent, Undo2, ShieldAlert } from "lucide-react";
import { lazyNamed } from "@/lib/lazyTab";
import { useCanRefund } from "@/hooks/useCanRefund";
import { countChargebacksNeedingAction } from "@/lib/chargebacks";
import { freightDate, freightCall } from "@/lib/saleFreight";
import { ExpCorreiosShipmentPanel, confirmReprintOfFinishedShipment } from "./ExpCorreiosShipmentPanel";
import { PackageHistory } from "./PackageHistory";
import { ExpDeliveryReceiptActions } from "./ExpDeliveryReceiptActions";
import { ShippingNotesBlock, ShippingNoteEditDialog, useShippingAlertGate } from "./ShippingNotes";
import { alertNotes, alertsOfOrders, buildShippingNotes, loadAlertCounts, shippingNoteLabel, totalAlerts } from "@/lib/pos/shippingAlert";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { type ShipmentPackage, packageWithCode, partialBadgeText, remainingItems, remainingPairs } from "@/lib/pos/salePackages";
import { Printer, ClipboardList, AlertTriangle } from "lucide-react";
import { getCorreiosLabelFormat, saveCorreiosLabelFormat, normalizeCorreiosLabelFormat, CORREIOS_LABEL_FORMATS, type CorreiosLabelFormat } from '@/lib/correiosLabelFormat';
import { reserveCorreiosPrintTab, printCorreiosLabel } from '@/lib/openCorreiosLabel';
import { SupportGuardBanner } from '@/components/exchange-desk/SupportGuardBanner';
const ExpRefundsPanel = lazyNamed(() => import("./ExpRefundsPanel"), "ExpRefundsPanel");
const ExpChargebacksPanel = lazyNamed(() => import("./ExpChargebacksPanel"), "ExpChargebacksPanel");
const ExchangeDesk = lazyNamed(() => import("@/pages/ExchangeDesk"), "default");
const FinalizeExchangePicker = lazyNamed(() => import("@/components/pos/FinalizeExchangePicker"), "FinalizeExchangePicker");



function StoreEventListener({ storeId, refresh }: { storeId: string; refresh: () => void }) {
  usePdvStoreEvents(storeId, "sales_changed", refresh);
  return null;
}

interface Props {
  storeId: string;
  storeName?: string;
  /** Abre a Expedição já com este pedido expandido (vindo do aviso de retirada). */
  focusSaleId?: string | null;
}

const stageStyles: Record<ExpStage, { chip: string; ring: string; text: string }> = {
  novo: { chip: "bg-exp-new", ring: "border-exp-new/40", text: "text-exp-new" },
  preparacao: { chip: "bg-exp-prep", ring: "border-exp-prep/40", text: "text-exp-prep" },
  separacao: { chip: "bg-exp-pick", ring: "border-exp-pick/40", text: "text-exp-pick" },
  aguardando: { chip: "bg-amber-500", ring: "border-amber-500/40", text: "text-amber-500" },
  conferencia: { chip: "bg-exp-check", ring: "border-exp-check/40", text: "text-exp-check" },
  concluido: { chip: "bg-exp-done", ring: "border-exp-done/40", text: "text-exp-done" },
};

const stageIcon: Record<ExpStage, any> = {
  novo: PlayCircle,
  preparacao: Layers,
  separacao: Package,
  aguardando: PauseCircle,
  conferencia: ScanBarcode,
  concluido: CheckCircle2,
};

/** Quantas unidades de cada item do pedido já foram separadas. */
const pickedQty = (it: any) => Number(it?.expedition_picked_qty) || 0;

/** Pedido em AGUARDANDO que ainda tem produto faltando. */
const isWaitingIncomplete = (o: ExpOrder) =>
  o.items.some((it) => pickedQty(it) < (Number(it.quantity) || 0));

const REOPEN_FINISHED_MESSAGE = (count: number) =>
  `Reabrir ${count > 1 ? `${count} envios concluídos` : "este envio concluído"}?\n\nOs produtos voltam para a Conferência como NÃO enviados e fica registrado no seu nome. Use só se o pacote não saiu da loja.`;

export function POSExpedition({ storeId, storeName, focusSaleId }: Props) {
  const [batchFormat, setBatchFormat] = useState<CorreiosLabelFormat>(getCorreiosLabelFormat);
  const [stage, setStage] = useState<ExpStage>("novo");
  const [showPurchases, setShowPurchases] = useState(false);
  const [showSimu, setShowSimu] = useState(false);
  const [showBuyList, setShowBuyList] = useState(false);
  const [showRefunds, setShowRefunds] = useState(() => new URLSearchParams(window.location.search).get("tab") === "estornos");
  const [showChargebacks, setShowChargebacks] = useState(() => new URLSearchParams(window.location.search).get("tab") === "chargeback");
  const [chargebackPending, setChargebackPending] = useState(0);
  const [showExchanges, setShowExchanges] = useState(() => new URLSearchParams(window.location.search).get("tab") === "trocas");
  const [exchangePending, setExchangePending] = useState(0);
  const canRefund = useCanRefund();
  const [refundPending, setRefundPending] = useState(0);
  const [refundTick, setRefundTick] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loadExchangeCount = async () => {
      const { data } = await supabase.rpc("exchange_desk_count");
      const next = Number(data || 0);
      if (alive) setExchangePending((current) => current === next ? current : next);
    };
    void loadExchangeCount();
    const channel = supabase.channel("exp-exchange-desk-count")
      .on("postgres_changes", { event: "*", schema: "public", table: "exchange_requests" }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void loadExchangeCount(), 1500);
      })
      .subscribe();
    return () => { alive = false; if (timer) clearTimeout(timer); supabase.removeChannel(channel); };
  }, []);
  // Contador de estornos aguardando aprovação: carrega ao abrir e atualiza por realtime (sem polling).
  useEffect(() => {
    if (!canRefund) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastTick = 0;
    const loadCount = async () => {
      const { count } = await supabase.from("gateway_refunds").select("id", { count: "exact", head: true }).eq("status", "aguardando_aprovacao");
      if (alive) setRefundPending((prev) => (prev === (count || 0) ? prev : count || 0));
    };
    void loadCount();
    const ch = supabase.channel("exp-gateway-refunds")
      .on("postgres_changes", { event: "*", schema: "public", table: "gateway_refunds" }, () => {
        if (timer) clearTimeout(timer);
        // Junta rajadas de alterações: no máximo 1 recarga da lista a cada 30 s.
        const wait = Math.max(1500, 30000 - (Date.now() - lastTick));
        timer = setTimeout(() => { lastTick = Date.now(); void loadCount(); setRefundTick((t) => t + 1); }, wait);
      })
      .subscribe();
    return () => { alive = false; if (timer) clearTimeout(timer); supabase.removeChannel(ch); };
  }, [canRefund]);
  // Contador de chargebacks que precisam de ação: uma consulta leve ao abrir a Expedição e ao abrir/fechar a aba (sem polling).
  const loadChargebackCount = useCallback(async () => {
    try {
      const next = await countChargebacksNeedingAction();
      setChargebackPending((prev) => (prev === next ? prev : next));
    } catch { /* contador é só um aviso */ }
  }, []);
  useEffect(() => { if (canRefund) void loadChargebackCount(); }, [canRefund, showChargebacks, loadChargebackCount]);
  const [orders, setOrders] = useState<ExpOrder[]>([]);
  const [exchangeLocks, setExchangeLocks] = useState<Record<string, ExchangeLock>>({});
  const [refundFlags, setRefundFlags] = useState<Record<string, RefundFlag>>({});
  // Atalho do aviso "reversa entregue": abre a finalização manual já na venda da troca.
  const [finalizeSaleId, setFinalizeSaleId] = useState<string | null>(null);
  const [freightDates, setFreightDates] = useState<Record<string,string>>({});
  const [freightSummaries, setFreightSummaries] = useState<Record<string,{ cheapest:any; selected:any }>>({});
  const [correiosShipments, setCorreiosShipments] = useState<Record<string,{ id:string; codigo_objeto:string|null; status:string }>>({});
  // Pacotes já enviados de cada pedido visível (envio parcial): uma leitura para a lista inteira.
  const [shipmentPackages, setShipmentPackages] = useState<Record<string, ShipmentPackage[]>>({});
  const [printingBatch, setPrintingBatch] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [serverSearch, setServerSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setServerSearch(search.trim().length >= 3 ? search.trim() : ""), 500);
    return () => clearTimeout(t);
  }, [search]);
  const [productSearch, setProductSearch] = useState("");
  // Produto / SKU nos Concluídos: procurado no servidor, em todos os concluídos do período.
  const [serverProduct, setServerProduct] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setServerProduct(productSearch.trim().length >= 2 ? productSearch.trim() : ""), 500);
    return () => clearTimeout(t);
  }, [productSearch]);
  const concludedPages = useRef(1);
  const [concludedMore, setConcludedMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Complementos dos cartões que não carregaram (a tela avisa; nunca trata como "não tem"). */
  const [extrasFailed, setExtrasFailed] = useState<ExtraKind[]>([]);

  const [expanded, setExpanded] = useState<string | null>(focusSaleId || null);
  useEffect(() => { if (focusSaleId) setExpanded(focusSaleId); }, [focusSaleId]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [conferenceOrder, setConferenceOrder] = useState<ExpOrder | null>(null);
  const [avulsoOrder, setAvulsoOrder] = useState<ExpOrder | null>(null);
  const [chatOrder, setChatOrder] = useState<ExpOrder | null>(null);
  const [deliveryPayOrder, setDeliveryPayOrder] = useState<ExpOrder | null>(null);
  const [editOrder, setEditOrder] = useState<ExpOrder | null>(null);
  const [itemsOrder, setItemsOrder] = useState<ExpOrder | null>(null);
  const [trackingOrder, setTrackingOrder] = useState<ExpOrder | null>(null);
  const [deleteOrder, setDeleteOrder] = useState<ExpOrder | null>(null);
  /** WhatsApp completo do PDV (aba Concluídos). */
  const [waFullOrder, setWaFullOrder] = useState<ExpOrder | null>(null);



  const [stockByBarcode, setStockByBarcode] = useState<Record<string, { store: string; stock: number }[]>>({});
  const [testBusy, setTestBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [priceAdjOpen, setPriceAdjOpen] = useState(false);
  const [priceAdj, setPriceAdj] = useState<Record<string, { refund_amount: number }>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  // Aviso de atenção do envio (observação que começa com ⚠): faixa no cartão, confirmação antes de avançar e filtro "Com aviso".
  const { isAdmin } = useIsAdmin();
  const alertGate = useShippingAlertGate();
  const [filterAlert, setFilterAlert] = useState(false);
  const [alertCounts, setAlertCounts] = useState<Record<string, number>>({});
  const [noteOrder, setNoteOrder] = useState<ExpOrder | null>(null);
  const notesFor = useMemo(() => buildShippingNotes(orders), [orders]);
  const ordersRef = useRef<ExpOrder[]>([]);
  ordersRef.current = orders;
  const askAlert = (list: ExpOrder[], action: string) => alertGate.ask(alertsOfOrders(list, notesFor), action);
  const [showFilters, setShowFilters] = useState(false);
  /** Expedir os pedidos de TODAS as lojas a partir desta tela (a loja de origem de cada pedido é preservada). */
  const [allStores, setAllStores] = useState(false);
  const effectiveStore = allStores ? "all" : storeId;
  const [filterOrigin, setFilterOrigin] = useState<string>("all");
  const [filterGateway, setFilterGateway] = useState("all");
  const [filterAvulso, setFilterAvulso] = useState<string>("all");
  const [filterShipping, setFilterShipping] = useState<string>("all");
  const [filterTest, setFilterTest] = useState<string>("include");
  const [filterPeriod, setFilterPeriod] = useState<string>("all");
  const [filterDay, setFilterDay] = useState<string>("");
  const [filterExpDate, setFilterExpDate] = useState<string>("all");
  const [filterExpDay, setFilterExpDay] = useState<string>("");
  const [filterExpFrom, setFilterExpFrom] = useState<string>("");
  const [filterExpTo, setFilterExpTo] = useState<string>("");

  useEffect(() => {
    setSelected(new Set());
    setProductSearch("");
  }, [stage, storeId, allStores, filterGateway]);


  const runTestAction = async (action: "create" | "purge") => {
    if (action === "purge" && !confirm("Excluir TODOS os pedidos de teste?")) return;
    setTestBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("pos-expedition-test-orders", {
        body: { action, store_id: storeId },
      });
      if (error) throw error;
      if ((data as any)?.error) throw new Error((data as any).error);
      toast.success(
        action === "create"
          ? `${(data as any)?.created?.length || 0} pedidos de teste criados`
          : `${(data as any)?.deleted || 0} pedidos de teste excluídos`,
      );
      await load();
    } catch (e: any) {
      toast.error(e?.message || "Falha na ação de teste");
    } finally {
      setTestBusy(false);
    }
  };

  const loadCounts = async () => {
    const { data, error } = await supabase.rpc("pos_expedition_stage_counts", {
      p_store_id: allStores ? undefined : storeId,
    });
    if (error) {
      console.error("[expedition] stage counts", error.message);
      return;
    }
    const c: Record<string, number> = {};
    for (const row of data || []) c[row.stage] = Number(row.total);
    setCounts((current) => JSON.stringify(current) === JSON.stringify(c) ? current : c);
    // Contador do filtro "Com aviso": complemento, nunca derruba a tela.
    const alerts = await loadAlertCounts(allStores ? null : storeId).catch(() => null);
    if (alerts) setAlertCounts((current) => JSON.stringify(current) === JSON.stringify(alerts) ? current : alerts);
  };



  /** Converte o filtro de Data Expedição em intervalo ISO (UTC) para a query server-side. */
  const finishedRange = useMemo<{ from?: string; to?: string } | undefined>(() => {
    if (filterExpDate === "all") return undefined;
    const now = new Date();
    const dayMs = 86400000;
    const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dow = now.getDay();
    const weekStart = new Date(today0.getTime() - (dow === 0 ? 6 : dow - 1) * dayMs);
    let fromD: Date | null = null;
    let toD: Date | null = null;
    const parseDate = (s: string) => {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0);
    };
    switch (filterExpDate) {
      case "today": fromD = today0; toD = new Date(today0.getTime() + dayMs); break;
      case "yesterday": fromD = new Date(today0.getTime() - dayMs); toD = today0; break;
      case "week": fromD = weekStart; toD = new Date(weekStart.getTime() + 7 * dayMs); break;
      case "last_week": fromD = new Date(weekStart.getTime() - 7 * dayMs); toD = weekStart; break;
      case "month": fromD = new Date(now.getFullYear(), now.getMonth(), 1); toD = new Date(now.getFullYear(), now.getMonth() + 1, 1); break;
      case "last_month": fromD = new Date(now.getFullYear(), now.getMonth() - 1, 1); toD = new Date(now.getFullYear(), now.getMonth(), 1); break;
      case "day":
        if (filterExpDay) { fromD = parseDate(filterExpDay); toD = new Date(fromD.getTime() + dayMs); }
        break;
      case "period":
        if (filterExpFrom) fromD = parseDate(filterExpFrom);
        if (filterExpTo) toD = new Date(parseDate(filterExpTo).getTime() + dayMs);
        break;
    }
    if (!fromD && !toD) return undefined;
    return { from: fromD?.toISOString(), to: toD?.toISOString() };
  }, [filterExpDate, filterExpDay, filterExpFrom, filterExpTo]);

  const revertPriceAdj = async (saleId: string) => {
    if (!confirm("Desfazer a redução de valor deste pedido?")) return;
    const { error } = await supabase.rpc("revert_sale_price_adjustment" as any, { p_sale_id: saleId });
    if (error) return toast.error(error.message);
    toast.success("Redução desfeita");
    load();
  };

  const printCorreiosBatch = async () => {
    const ids = [...new Set(filtered.flatMap((o) => (o.group_order_ids?.length ? o.group_order_ids : [o.id])).map((id) => correiosShipments[id]).filter((sh) => sh?.status === "rotulo_emitido").flatMap((sh) => sh ? [sh.id] : []))].slice(0, 50);
    if (!ids.length) return toast.error("Nenhuma etiqueta Correios emitida nos pedidos desta etapa");
    if (stage === "concluido" && !confirmReprintOfFinishedShipment()) return;
    const printing = filtered.filter((o) => (o.group_order_ids?.length ? o.group_order_ids : [o.id]).some((id) => correiosShipments[id]?.status === "rotulo_emitido"));
    if (!(await askAlert(printing, "imprimir as etiquetas do dia"))) return;
    setPrintingBatch(true);
    let tab: Window | undefined;
    try {
      tab = reserveCorreiosPrintTab();
      saveCorreiosLabelFormat(batchFormat);
      const r = await freightCall<{ url: string; count: number }>("correios-shipment", { action: "batch_labels", shipment_ids: ids, format: batchFormat });
      await printCorreiosLabel(tab, r.url);
      toast.success(`${r.count} etiqueta(s) no PDF`);
    } catch (e) { tab?.close(); toast.error(e instanceof Error ? e.message : "Falha ao montar as etiquetas"); }
    finally { setPrintingBatch(false); }
  };

  // Só a resposta da carga MAIS RECENTE pode trocar a lista: uma carga antiga
  // (sem a busca, ou de outro filtro) que termina depois não apaga o resultado.
  const loadSeq = useRef(0);
  // silent: recarga em segundo plano (tempo real) não troca a lista pelo carregando,
  // senão a tela pisca e o campo de bipagem perde o foco a cada venda da live.
  const load = async (silent = false, more = false) => {
    if (!storeId || showExchanges) return;
    const seq = ++loadSeq.current;
    if (more) setLoadingMore(true); else if (!silent) setLoading(true);
    try {
      let fresh: ExpOrder[];
      let rows: ExpOrder[];
      if (stage === "concluido") {
        // Concluídos em páginas de 200. "Carregar mais" lê só a página seguinte; a recarga em segundo plano relê as páginas já abertas.
        const first = more ? concludedPages.current : 0;
        const last = more ? first : silent ? Math.max(0, concludedPages.current - 1) : 0;
        fresh = [];
        let hasMore = false, read = 0;
        for (let p = first; p <= last; p++) {
          const r = await fetchConcludedPage(effectiveStore, finishedRange, filterGateway, serverSearch, { limit: CONCLUDED_PAGE, offset: p * CONCLUDED_PAGE, product: serverProduct || undefined });
          if (seq !== loadSeq.current) return;
          fresh.push(...r.orders); hasMore = r.hasMore; read++;
          if (!r.hasMore) break;
        }
        concludedPages.current = first + read;
        setConcludedMore(hasMore);
        const seen = new Set<string>();
        rows = (more ? [...ordersRef.current, ...fresh] : fresh).filter((o) => !seen.has(o.id) && !!seen.add(o.id));
      } else {
        rows = fresh = await fetchExpeditionOrders(effectiveStore, stage, finishedRange, filterGateway);
        if (seq !== loadSeq.current) return;
        setConcludedMore(false);
      }
      setOrders((current) => JSON.stringify(current) === JSON.stringify(rows) ? current : rows);
      // Cotação, selo dos Correios, pacotes, nota reduzida e trava de troca de TODOS os pedidos lidos agora, em blocos.
      const extras = await loadCardExtras(fresh.map((row) => row.id), stage);
      if (seq !== loadSeq.current) return;
      // O que falhou não apaga o que já estava na tela; "carregar mais" soma à lista.
      const put = <T,>(set: React.Dispatch<React.SetStateAction<Record<string, T>>>, next: Record<string, T>, kind: ExtraKind) =>
        set((cur) => { const merged = more || extras.failed.includes(kind) ? { ...cur, ...next } : next; return JSON.stringify(cur) === JSON.stringify(merged) ? cur : merged; });
      put(setFreightDates, extras.freightDates, "freight");
      put(setFreightSummaries, extras.freightSummaries as Record<string, { cheapest: any; selected: any }>, "freight");
      put(setCorreiosShipments, extras.correios, "correios");
      put(setShipmentPackages, extras.packages, "packages");
      put(setPriceAdj, extras.priceAdj, "priceAdj");
      put(setExchangeLocks, extras.locks, "locks");
      put(setRefundFlags, extras.refunds, "refunds");
      setExtrasFailed((cur) => { const next = more ? [...new Set([...cur, ...extras.failed])] : extras.failed; return JSON.stringify(cur) === JSON.stringify(next) ? cur : next; });
      await loadCounts();
    } catch (e: any) {
      toast.error(e.message || "Erro ao carregar expedição");
    } finally {
      if (more) setLoadingMore(false);
      if (seq === loadSeq.current) setLoading(false);
    }
  };
  // Atualizações em tempo real usam sempre a carga atual (com a busca digitada).
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, allStores, stage, finishedRange, filterGateway, showExchanges, stage === "concluido" ? serverSearch : "", stage === "concluido" ? serverProduct : ""]);

  // Mantém o pedido aberto na conferência sincronizado com a lista recarregada
  // (edições de cliente/itens/endereço refletem imediatamente na NF-e e na conferência).
  useEffect(() => {
    if (!conferenceOrder) return;
    const ids = conferenceOrder.group_order_ids?.length ? conferenceOrder.group_order_ids : [conferenceOrder.id];
    const fresh = orders.filter((o) => ids.includes(o.id));
    if (!fresh.length) return;
    setConferenceOrder(fresh.length > 1 ? mergeExpeditionGroup(fresh) : fresh[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders]);

  usePdvStoreEvents(storeId, "sales_changed", () => void loadRef.current(true), !showExchanges && !allStores);
  const [eventStoreIds, setEventStoreIds] = useState<string[]>([]);
  useEffect(() => {
    if (!allStores) return;
    let alive = true;
    void supabase.from("pos_stores").select("id").eq("is_active", true).then(({ data }) => { if (alive) setEventStoreIds((data || []).map(store => store.id)); });
    return () => { alive = false; };
  }, [allStores]);

  const filtered = useMemo(() => {
    const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const q = fold(search.trim());
    const pq = fold(productSearch.trim());
    return orders.filter((o) => {
      if (filterAlert && !alertNotes(notesFor(o)).length) return false;
      if (filterTest === "hide" && o.is_test) return false;
      if (filterTest === "only" && !o.is_test) return false;
      if (filterOrigin !== "all" && o.origin !== filterOrigin) return false;
      if (filterAvulso === "avulso" && !o.is_avulso) return false;
      if (filterAvulso === "avulso_pending" && (!o.is_avulso || o.avulso_ready)) return false;
      if (filterAvulso === "normal" && o.is_avulso) return false;
      if (filterShipping !== "all") {
        const dm = (o.delivery_method || o.shipping_carrier || "").toLowerCase();
        if (filterShipping === "pickup" && !dm.includes("retirada")) return false;
        if (filterShipping === "moto" && !dm.includes("moto")) return false;
        if (filterShipping === "carrier" && (dm.includes("retirada") || dm.includes("moto") || !dm)) return false;
        if (filterShipping === "none" && dm) return false;
      }
      if (filterPeriod === "day") {
        // Dia específico do calendário (00:00 às 23:59 do dia escolhido).
        if (filterDay) {
          const created = new Date(o.created_at);
          const [y, m, d] = filterDay.split("-").map(Number);
          const start = new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime();
          const end = start + 86400000;
          const t = created.getTime();
          if (t < start || t >= end) return false;
        }
      } else if (filterPeriod !== "all") {
        const created = new Date(o.created_at).getTime();
        const now = Date.now();
        const day = 86400000;
        const map: Record<string, number> = { today: 1, "7d": 7, "30d": 30, "90d": 90, "180d": 180, "365d": 365 };
        const days = map[filterPeriod] || 0;
        if (days && now - created > days * day) return false;
      }
      // --- Filtro por DATA DA EXPEDIÇÃO CONCLUÍDA (expedition_finished_at) ---
      if (filterExpDate !== "all") {
        const fin = o.expedition_finished_at;
        if (!fin) return false;
        const t = new Date(fin).getTime();
        const now = new Date();
        const dayMs = 86400000;
        const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const dow = now.getDay(); // 0 = domingo
        const weekStart = today0 - (dow === 0 ? 6 : dow - 1) * dayMs; // segunda-feira
        switch (filterExpDate) {
          case "today":
            if (t < today0 || t >= today0 + dayMs) return false;
            break;
          case "yesterday":
            if (t < today0 - dayMs || t >= today0) return false;
            break;
          case "week":
            if (t < weekStart || t >= weekStart + 7 * dayMs) return false;
            break;
          case "last_week":
            if (t < weekStart - 7 * dayMs || t >= weekStart) return false;
            break;
          case "month": {
            const mStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
            const mEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
            if (t < mStart || t >= mEnd) return false;
            break;
          }
          case "last_month": {
            const mStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
            const mEnd = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
            if (t < mStart || t >= mEnd) return false;
            break;
          }
          case "day": {
            if (filterExpDay) {
              const [y, m, d] = filterExpDay.split("-").map(Number);
              const start = new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime();
              const end = start + dayMs;
              if (t < start || t >= end) return false;
            }
            break;
          }
          case "period": {
            if (filterExpFrom || filterExpTo) {
              const fromT = filterExpFrom
                ? (() => { const [y, m, d] = filterExpFrom.split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime(); })()
                : -Infinity;
              const toT = filterExpTo
                ? (() => { const [y, m, d] = filterExpTo.split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).getTime() + dayMs; })()
                : Infinity;
              if (t < fromT || t >= toT) return false;
            }
            break;
          }
        }
      }
      // --- Filtro dedicado por produto (nome, SKU, variação, tamanho) ---
      if (pq) {
        const matchesProduct = o.items.some((i) =>
          fold(i.product_name || "").includes(pq) ||
          fold(i.sku || "").includes(pq) ||
          fold(i.barcode || "").includes(pq) ||
          fold(i.variant_name || "").includes(pq) ||
          fold(i.size || "").includes(pq)
        );
        // Itens não carregados: o pedido fica visível com o aviso, em vez de sumir da busca.
        if (!matchesProduct && !o.load_gaps?.includes("items")) return false;
      }
      if (!q) return true;
      return (
        fold(o.customer_name || "").includes(q) ||
        (o.customer_phone || "").includes(q) ||
        (o.tracking_code || "").toLowerCase().includes(q) ||
        o.items.some((i) => (i.product_name || "").toLowerCase().includes(q) || (i.sku || "").toLowerCase().includes(q))
      );
    });
  }, [orders, notesFor, filterAlert, search, productSearch, filterTest, filterOrigin, filterAvulso, filterShipping, filterPeriod, filterDay, filterExpDate, filterExpDay, filterExpFrom, filterExpTo]);


  const groups = useMemo(() => {
    const map = new Map<string, ExpOrder[]>();
    for (const o of filtered) {
      const key = o.expedition_group_id || customerKey(o);
      const arr = map.get(key) || [];
      arr.push(o);
      map.set(key, arr);
    }
    const entries = [...map.entries()];
    const rankOf = (list: ExpOrder[]) => Math.min(...list.map((o) => expeditionQueueRank(o, exchangeLocks[o.id])));
    entries.sort((a, b) => {
      // Prioridade de embalagem: SEDEX primeiro, depois Governador Valadares/MG.
      const ra = rankOf(a[1]);
      const rb = rankOf(b[1]);
      if (ra !== rb) return ra - rb;
      if (stage === "preparacao") {
        // Clientes com mais de 1 pedido primeiro (para não esquecer de unificar o envio)
        const am = a[1].length > 1 ? 1 : 0;
        const bm = b[1].length > 1 ? 1 : 0;
        if (am !== bm) return bm - am;
        if (am === 1 && b[1].length !== a[1].length) return b[1].length - a[1].length;
      }
      return 0;
    });
    return entries;
  }, [filtered, stage, exchangeLocks]);

  const priorityCount = useMemo(
    () => filtered.filter((o) => expeditionPriorityRank(o) < 3).length,
    [filtered],
  );

  const toggleSedex = async (o: ExpOrder) => {
    const next = !isSedexOrder(o);
    setOrders((prev) => prev.map((p) => (p.id === o.id ? { ...p, is_sedex: next } : p)));
    const { error } = await supabase.from("pos_sales").update({ is_sedex: next } as any).eq("id", o.id);
    if (error) {
      setOrders((prev) => prev.map((p) => (p.id === o.id ? { ...p, is_sedex: !next } : p)));
      toast.error("Não foi possível alterar o SEDEX");
    }
  };


  const advance = async (o: ExpOrder, target?: ExpStage) => {
    const to = target || nextStage(o.expedition_stage);
    if (!to) return;
    if (o.expedition_stage === "novo" && o.is_avulso && !o.avulso_ready) {
      toast.error("Pedido avulso: edite e complete produto, dados do cliente e envio antes de avançar");
      return;
    }
    if (!(await askAlert([o], "avançar este pedido"))) return;
    setBusyId(o.id);
    try {
      await moveExpeditionOrders([o], to);
      toast.success(`Pedido movido para ${EXP_STAGES.find((s) => s.id === to)?.label}`);
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao avançar etapa");
      void load();
    } finally {
      setBusyId(null);
    }
  };

  /** Volta o pedido para a etapa anterior (permite corrigir dados/NF-e). */
  const goBack = async (o: ExpOrder) => {
    const to = prevStage(o.expedition_stage);
    if (!to) return;
    if (o.expedition_stage === "concluido" && !window.confirm(REOPEN_FINISHED_MESSAGE(1))) return;
    setBusyId(o.id);
    try {
      await moveExpeditionOrders([o], to, "back");
      toast.success(`Pedido voltou para ${EXP_STAGES.find((s) => s.id === to)?.label}`);
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao voltar etapa");
    } finally {
      setBusyId(null);
    }
  };


  const unifyGroup = async (list: ExpOrder[]) => {
    if (list.length < 2) return;
    if (!(await askAlert(list, "unificar estes pedidos em um envio"))) return;
    const gid = list[0].expedition_group_id || crypto.randomUUID();
    try {
      const { error } = await supabase
        .from("pos_sales")
        .update({ expedition_group_id: gid })
        .in("id", list.map((o) => o.id));
      if (error) throw error;
      toast.success(`${list.length} pedidos unificados em 1 envio`);
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao unificar");
    }
  };

  const undoUnify = async (list: ExpOrder[]) => {
    try {
      // Pelo servidor: fica registrado quem desfez, e o sistema não une de novo sozinho esses pedidos.
      const { error } = await supabase.rpc("expedition_undo_unify" as any, { p_sale_ids: list.map((o) => o.id) });
      if (error) throw error;
      toast.success("Unificação desfeita");
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao desfazer");
    }
  };

  const loadStock = async (o: ExpOrder) => {
    const barcodes = o.items.map((i) => i.barcode).filter(Boolean) as string[];
    if (!barcodes.length) return;
    const { data } = await supabase
      .from("pos_products")
      .select("barcode, stock, store_id, pos_stores(name)")
      .in("barcode", barcodes)
      .gt("stock", 0);
    const map: Record<string, { store: string; stock: number }[]> = {};
    for (const r of (data || []) as any[]) {
      const arr = map[r.barcode] || [];
      arr.push({ store: r.pos_stores?.name || "Loja", stock: r.stock });
      map[r.barcode] = arr;
    }
    setStockByBarcode((prev) => ({ ...prev, ...map }));
  };

  const toggleExpand = (o: ExpOrder) => {
    const open = expanded === o.id ? null : o.id;
    setExpanded(open);
    if (open && stage === "separacao") loadStock(o);
  };

  const bulkSelectedOrders = useMemo(
    () => filtered.filter((o) => selected.has(o.id)),
    [filtered, selected],
  );

  const bulkEligible = useMemo(
    () => filtered.filter((o) => selected.has(o.id) && !(o.is_avulso && !o.avulso_ready) && !o.load_gaps?.includes("items") && stage !== "conferencia" && stage !== "concluido"),
    [filtered, selected, stage],
  );


  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const selectAllVisible = () => {
    const eligible = filtered.filter((o) => !(o.is_avulso && !o.avulso_ready) && !o.load_gaps?.includes("items"));
    if (selected.size === eligible.length) setSelected(new Set());
    else setSelected(new Set(eligible.map((o) => o.id)));
  };

  const bulkAdvance = async () => {
    if (!bulkEligible.length) return;
    const to = nextStage(stage);
    if (!to) return;
    if (!(await askAlert(bulkEligible, `avançar ${bulkEligible.length} pedido(s) em massa`))) return;
    setBulkBusy(true);
    try {
      if (stage === "separacao") {
        await moveVisibleItems(bulkEligible, "conferencia");
        setSelected(new Set());
        load();
        return;
      }
      await moveExpeditionOrders(bulkEligible, to);
      toast.success(`${bulkEligible.length} pedido(s) movidos para ${EXP_STAGES.find((s) => s.id === to)?.label}`);
      setSelected(new Set());
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao avançar em massa");
    } finally {
      setBulkBusy(false);
    }
  };

  const moveVisibleItems = async (list: ExpOrder[], target: "conferencia" | "aguardando") => {
    const items = list.flatMap((o) => o.items);
    if (!items.length) return;
    await moveExpeditionOrders(list, target, "items");
    toast.success(`${items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} produto(s) movido(s)`);
  };

  const bulkSendWaiting = async () => {
    if (!bulkEligible.length) return;
    if (!(await askAlert(bulkEligible, `mandar ${bulkEligible.length} pedido(s) para Aguardando`))) return;
    setBulkBusy(true);
    try {
      await moveVisibleItems(bulkEligible, "aguardando");
      setSelected(new Set());
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao mover para Aguardando");
    } finally {
      setBulkBusy(false);
    }
  };

  /** Retroagir em massa: volta os pedidos selecionados para a etapa anterior. */
  const bulkGoBack = async () => {
    const to = prevStage(stage);
    if (!to || !bulkSelectedOrders.length) return;
    if (stage === "concluido" && !window.confirm(REOPEN_FINISHED_MESSAGE(bulkSelectedOrders.length))) return;
    if (!(await askAlert(bulkSelectedOrders, `voltar ${bulkSelectedOrders.length} pedido(s) de etapa`))) return;
    setBulkBusy(true);
    try {
      await moveExpeditionOrders(bulkSelectedOrders, to, "bulk_back");
      toast.success(`${bulkSelectedOrders.length} pedido(s) voltaram para ${EXP_STAGES.find((s) => s.id === to)?.label}`);
      setSelected(new Set());
      load();
    } catch (e: any) {
      toast.error(e.message || "Erro ao retroagir em massa");
    } finally {
      setBulkBusy(false);
    }
  };

  /** Unifica manualmente os pedidos selecionados (mesmo que de clientes distintos). */
  const bulkUnify = async () => {
    if (bulkSelectedOrders.length < 2) return;
    setBulkBusy(true);
    try {
      await unifyGroup(bulkSelectedOrders);
      setSelected(new Set());
    } finally {
      setBulkBusy(false);
    }
  };


  return (
    <div className="flex flex-col h-full bg-pos-bg">
      {allStores && !showExchanges && eventStoreIds.map(id => <StoreEventListener key={id} storeId={id} refresh={() => void loadRef.current(true)} />)}
      {!showExchanges && <SupportGuardBanner className="m-3 mb-0" />}
      {!showExchanges && orders.some((o) => o.expedition_stock_missing) && (
        <div className="m-3 mb-0 rounded-lg border-4 border-destructive bg-destructive/10 p-3 text-base font-black text-destructive">
          ⛔ {orders.filter((o) => o.expedition_stock_missing).length} pedido(s) travado(s) por FALTA DE ESTOQUE: falar com a cliente antes de enviar. Proibido mandar outro modelo.
        </div>
      )}
      {/* Header */}
      <div className="px-4 py-4 border-b border-pos-border bg-pos-card">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-3xl font-black tracking-tight text-pos-text flex items-center gap-2">
              <Truck className="h-8 w-8 text-exp-prep" /> EXPEDIÇÃO
            </h2>
            <p className="text-base font-semibold text-pos-muted-text">
              Envios online e de lives{" "}
              {allStores ? "— TODAS AS LOJAS" : storeName ? `— ${storeName}` : ""}
            </p>
          </div>
          <div className={`flex items-center gap-2 flex-wrap ${showExchanges ? "hidden" : ""}`}>
            <ExpDivergenceReport />
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-pos-muted-text" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={stage === "concluido" ? "Cliente, telefone ou rastreio" : "Cliente, telefone, produto ou rastreio"}
                aria-label={stage === "concluido" ? "Buscar por cliente, telefone ou rastreio" : "Buscar por cliente, telefone, produto ou rastreio"}
                title={stage === "concluido" ? "Procura em todos os concluídos do período por cliente, telefone, e-mail, CPF ou rastreio. Produto fica no campo ao lado." : "Procura nos pedidos desta etapa"}
                className="pl-9 h-12 w-72 text-base"
              />
            </div>
            {stage === "concluido" && (
              <div className="relative">
                <Package className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-pos-muted-text" />
                <Input
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Produto / SKU"
                  aria-label="Buscar por produto ou SKU"
                  title="Procura em todos os concluídos do período por nome do produto, variação, SKU, código de barras ou tamanho. Cliente fica no campo ao lado."
                  className="pl-9 h-12 w-64 text-base border-exp-done/50 focus-visible:ring-exp-done"
                />
              </div>
            )}

            <Button variant="outline" size="lg" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`h-5 w-5 ${loading ? "animate-spin" : ""}`} />
            </Button>
            <Button
              variant={filterAlert ? "destructive" : "outline"}
              size="lg"
              className={filterAlert ? "" : totalAlerts(alertCounts) > 0 ? "border-2 border-destructive text-destructive" : ""}
              aria-pressed={filterAlert}
              onClick={() => setFilterAlert((v) => !v)}
              title="Mostrar só os pedidos com aviso de atenção"
            >
              <AlertTriangle className="h-5 w-5" />
              <span className="ml-2 font-bold">Com aviso ({totalAlerts(alertCounts)})</span>
            </Button>
            <Button
              variant={showFilters ? "default" : "outline"}
              size="lg"
              onClick={() => setShowFilters((v) => !v)}
              title="Filtros"
            >
              <Filter className="h-5 w-5" />
              <span className="ml-2 font-bold">Filtros</span>
            </Button>
            <Button
              variant={allStores ? "default" : "outline"}
              size="lg"
              onClick={() => setAllStores((v) => !v)}
              title="Expedir os pedidos de todas as lojas aqui (cada pedido continua registrado na loja de origem)"
              className={allStores ? "bg-violet-600 hover:bg-violet-700 text-white" : ""}
            >
              <Store className="h-5 w-5" />
              <span className="ml-2 font-bold">
                {allStores ? "TODAS AS LOJAS" : "Expedir de todas as lojas"}
              </span>
            </Button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => runTestAction("create")}
              disabled={testBusy}
              title="Criar pedidos fake em cada método de venda online"
            >
              {testBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : <FlaskConical className="h-5 w-5" />}
              <span className="ml-2 font-bold">Criar teste</span>
            </Button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => runTestAction("purge")}
              disabled={testBusy}
              className="text-destructive border-destructive/40 hover:bg-destructive/10"
              title="Excluir todos os pedidos de teste"
            >
              <Trash2 className="h-5 w-5" />
              <span className="ml-2 font-bold">Limpar teste</span>
            </Button>
          </div>
        </div>

        {/* Stage bar */}
        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 gap-2">
          {EXP_STAGES.map((s) => {
            const Icon = stageIcon[s.id];
            const active = stage === s.id && !showExchanges;
            const doneDates = s.id === "concluido"
              ? (() => {
                  const fins = orders
                    .map((o) => o.expedition_finished_at)
                    .filter(Boolean)
                    .map((d) => new Date(d!).getTime());
                  if (!fins.length) return null;
                  const min = new Date(Math.min(...fins));
                  const max = new Date(Math.max(...fins));
                  const sameDay = min.toDateString() === max.toDateString();
                  const fmt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
                  return sameDay ? fmt(min) : `${fmt(min)} → ${fmt(max)}`;
                })()
              : null;
            return (
              <button
                key={s.id}
                onClick={() => { setStage(s.id); setShowRefunds(false); setShowChargebacks(false); setShowBuyList(false); setShowExchanges(false); }}
                className={`rounded-xl px-3 py-4 text-left transition-all border-2 ${
                  active
                    ? `${stageStyles[s.id].chip} text-white border-transparent shadow-lg scale-[1.02]`
                    : `bg-pos-elevated ${stageStyles[s.id].ring} hover:scale-[1.01]`
                }`}
              >
                <div className="flex items-center gap-2">
                  <Icon className={`h-6 w-6 ${active ? "text-white" : stageStyles[s.id].text}`} />
                  <span className={`text-lg font-black uppercase leading-tight ${active ? "text-white" : "text-pos-text"}`}>
                    {s.label}
                  </span>
                </div>
                {s.id !== "concluido" ? (
                  <div className={`mt-1 text-2xl font-black ${active ? "text-white" : stageStyles[s.id].text}`}>
                    {counts[s.id] || 0}
                  </div>
                ) : doneDates ? (
                  <div className={`mt-1 text-sm font-bold ${active ? "text-white/90" : "text-pos-muted-text"}`}>
                    {doneDates}
                  </div>
                ) : (
                  <div className={`mt-1 text-2xl font-black ${active ? "text-white" : stageStyles[s.id].text}`}>
                    {counts[s.id] || 0}
                  </div>
                )}
              </button>
            );
          })}

          <button
            onClick={() => { setShowPurchases((v) => !v); setShowSimu(false); setShowRefunds(false); setShowChargebacks(false); setShowBuyList(false); setShowExchanges(false); }}
            className={`rounded-xl px-3 py-4 text-left transition-all border-2 ${
              showPurchases
                ? "bg-exp-prep text-white border-transparent shadow-lg scale-[1.02]"
                : "bg-pos-elevated border-exp-prep/40 hover:scale-[1.01]"
            }`}
          >
            <div className="flex items-center gap-2">
              <ShoppingCart className={`h-6 w-6 ${showPurchases ? "text-white" : "text-exp-prep"}`} />
              <span className={`text-lg font-black uppercase leading-tight ${showPurchases ? "text-white" : "text-pos-text"}`}>
                Compras
              </span>
            </div>
          </button>
          <button
            onClick={() => { setShowBuyList((v) => !v); setShowPurchases(false); setShowSimu(false); setShowRefunds(false); setShowChargebacks(false); setShowExchanges(false); }}
            className={`rounded-xl px-3 py-4 text-left transition-all border-2 ${
              showBuyList
                ? "bg-exp-prep text-white border-transparent shadow-lg scale-[1.02]"
                : "bg-pos-elevated border-exp-prep/40 hover:scale-[1.01]"
            }`}
          >
            <div className="flex items-center gap-2">
              <ClipboardList className={`h-6 w-6 ${showBuyList ? "text-white" : "text-exp-prep"}`} />
              <span className={`text-lg font-black uppercase leading-tight ${showBuyList ? "text-white" : "text-pos-text"}`}>
                Lista de Compras
              </span>
            </div>
          </button>
          <button
            onClick={() => { setShowSimu((v) => !v); setShowPurchases(false); setShowRefunds(false); setShowChargebacks(false); setShowBuyList(false); setShowExchanges(false); }}
            className={`rounded-xl px-3 py-4 text-left transition-all border-2 ${
              showSimu
                ? "bg-exp-prep text-white border-transparent shadow-lg scale-[1.02]"
                : "bg-pos-elevated border-exp-prep/40 hover:scale-[1.01]"
            }`}
          >
            <div className="flex items-center gap-2">
              <MapPin className={`h-6 w-6 ${showSimu ? "text-white" : "text-exp-prep"}`} />
              <span className={`text-lg font-black uppercase leading-tight ${showSimu ? "text-white" : "text-pos-text"}`}>
                Simu Envios
              </span>
            </div>
          </button>
          {canRefund && (
            <button
              onClick={() => { setShowRefunds((v) => !v); setShowChargebacks(false); setShowPurchases(false); setShowSimu(false); setShowBuyList(false); setShowExchanges(false); }}
              className={`relative rounded-xl px-3 py-4 text-left transition-all border-2 ${
                showRefunds
                  ? "bg-violet-600 text-white border-transparent shadow-lg scale-[1.02]"
                  : "bg-pos-elevated border-violet-500/40 hover:scale-[1.01]"
              }`}
            >
              <div className="flex items-center gap-2">
                <Undo2 className={`h-6 w-6 ${showRefunds ? "text-white" : "text-violet-500"}`} />
                <span className={`text-lg font-black uppercase leading-tight ${showRefunds ? "text-white" : "text-pos-text"}`}>
                  Estornos
                </span>
              </div>
              {refundPending > 0 && (
                <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-destructive text-destructive-foreground text-xs font-black flex items-center justify-center">
                  {refundPending}
                </span>
              )}
            </button>
          )}
          {canRefund && (
            <button
              onClick={() => { setShowChargebacks((v) => !v); setShowRefunds(false); setShowPurchases(false); setShowSimu(false); setShowBuyList(false); setShowExchanges(false); }}
              className={`relative rounded-xl px-3 py-4 text-left transition-all border-2 ${
                showChargebacks
                  ? "bg-rose-600 text-white border-transparent shadow-lg scale-[1.02]"
                  : "bg-pos-elevated border-rose-500/40 hover:scale-[1.01]"
              }`}
            >
              <div className="flex items-center gap-2">
                <ShieldAlert className={`h-6 w-6 ${showChargebacks ? "text-white" : "text-rose-500"}`} />
                <span className={`text-lg font-black uppercase leading-tight ${showChargebacks ? "text-white" : "text-pos-text"}`}>
                  Chargeback
                </span>
              </div>
              {chargebackPending > 0 && (
                <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-destructive text-destructive-foreground text-xs font-black flex items-center justify-center">
                  {chargebackPending}
                </span>
              )}
            </button>
          )}
          <button
            onClick={() => { setShowExchanges((v) => !v); setShowPurchases(false); setShowSimu(false); setShowRefunds(false); setShowChargebacks(false); setShowBuyList(false); }}
            className={`relative rounded-xl px-3 py-4 text-left transition-all border-2 ${
              showExchanges
                ? "bg-exp-check text-white border-transparent shadow-lg scale-[1.02]"
                : "bg-pos-elevated border-exp-check/40 hover:scale-[1.01]"
            }`}
          >
            <div className="flex items-center gap-2">
              <ArrowRightLeft className={`h-6 w-6 ${showExchanges ? "text-white" : "text-exp-check"}`} />
              <span className={`text-lg font-black uppercase leading-tight ${showExchanges ? "text-white" : "text-pos-text"}`}>
                Trocas e Devoluções
              </span>
            </div>
            {exchangePending > 0 && (
              <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-destructive text-destructive-foreground text-xs font-black flex items-center justify-center">
                {exchangePending}
              </span>
            )}
          </button>
        </div>

        {!showRefunds && !showChargebacks && !showExchanges && <div className="mt-4 flex items-center gap-3 flex-wrap">
          <label htmlFor="expedition-gateway" className="text-sm font-black text-pos-text uppercase">Gateway de pagamento</label>
          <Select value={filterGateway} onValueChange={setFilterGateway}>
            <SelectTrigger id="expedition-gateway" className="h-12 w-full sm:w-80 text-base font-bold border-2">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os gateways</SelectItem>
              {EXPEDITION_GATEWAYS.map((gateway) => (
                <SelectItem key={gateway.value} value={gateway.value}>{gateway.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <GatewayPriceRulesDialog />
        </div>}

        {showFilters && !showRefunds && !showChargebacks && !showExchanges && (
          <div className="mt-4 p-3 rounded-xl bg-pos-elevated border-2 border-pos-border">
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Origem</label>
                <Select value={filterOrigin} onValueChange={setFilterOrigin}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas</SelectItem>
                    <SelectItem value="live">Live</SelectItem>
                    <SelectItem value="whatsapp">WhatsApp</SelectItem>
                    <SelectItem value="online">Online / Link</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Tipo</label>
                <Select value={filterAvulso} onValueChange={setFilterAvulso}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="normal">Só normais</SelectItem>
                    <SelectItem value="avulso">Só avulsos</SelectItem>
                    <SelectItem value="avulso_pending">Avulsos pendentes</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Envio</label>
                <Select value={filterShipping} onValueChange={setFilterShipping}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="carrier">Transportadora/Correios</SelectItem>
                    <SelectItem value="moto">Mototáxi</SelectItem>
                    <SelectItem value="pickup">Retirada na loja</SelectItem>
                    <SelectItem value="none">Sem envio definido</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Período (criação)</label>
                <Select value={filterPeriod} onValueChange={setFilterPeriod}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="today">Últimas 24h</SelectItem>
                    <SelectItem value="7d">Últimos 7 dias</SelectItem>
                    <SelectItem value="30d">Últimos 30 dias</SelectItem>
                    <SelectItem value="90d">Últimos 90 dias</SelectItem>
                    <SelectItem value="180d">Últimos 6 meses</SelectItem>
                    <SelectItem value="365d">Último ano</SelectItem>
                    <SelectItem value="day">Dia específico…</SelectItem>
                  </SelectContent>
                </Select>
                {filterPeriod === "day" && (
                  <Input
                    type="date"
                    value={filterDay}
                    onChange={(e) => setFilterDay(e.target.value)}
                    className="mt-2 h-10"
                  />
                )}
              </div>
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Data Expedição</label>
                <Select value={filterExpDate} onValueChange={(v) => { setFilterExpDate(v); }}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas</SelectItem>
                    <SelectItem value="today">Hoje</SelectItem>
                    <SelectItem value="yesterday">Ontem</SelectItem>
                    <SelectItem value="week">Esta semana</SelectItem>
                    <SelectItem value="last_week">Semana passada</SelectItem>
                    <SelectItem value="month">Este mês</SelectItem>
                    <SelectItem value="last_month">Mês passado</SelectItem>
                    <SelectItem value="day">Dia específico…</SelectItem>
                    <SelectItem value="period">Período…</SelectItem>
                  </SelectContent>
                </Select>
                {filterExpDate === "day" && (
                  <Input
                    type="date"
                    value={filterExpDay}
                    onChange={(e) => setFilterExpDay(e.target.value)}
                    className="mt-2 h-10"
                  />
                )}
                {filterExpDate === "period" && (
                  <div className="mt-2 flex gap-2">
                    <Input
                      type="date"
                      value={filterExpFrom}
                      onChange={(e) => setFilterExpFrom(e.target.value)}
                      className="h-10"
                      title="De"
                    />
                    <Input
                      type="date"
                      value={filterExpTo}
                      onChange={(e) => setFilterExpTo(e.target.value)}
                      className="h-10"
                      title="Até"
                    />
                  </div>
                )}
              </div>
              <div>
                <label className="text-xs font-bold text-pos-muted-text uppercase">Testes</label>
                <Select value={filterTest} onValueChange={setFilterTest}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hide">Ocultar testes</SelectItem>
                    <SelectItem value="all">Incluir testes</SelectItem>
                    <SelectItem value="only">Só testes</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setFilterOrigin("all");
                  setFilterGateway("all");
                  setFilterAvulso("all");
                  setFilterShipping("all");
                  setFilterPeriod("all");
                  setFilterDay("");
                  setFilterExpDate("all");
                  setFilterExpDay("");
                  setFilterExpFrom("");
                  setFilterExpTo("");
                  setFilterTest("hide");
                  setSearch("");
                  setProductSearch("");
                }}
              >

                <X className="h-4 w-4 mr-1" /> Limpar filtros
              </Button>
              <span className="text-sm font-semibold text-pos-muted-text">
                {filtered.length} de {orders.length} pedido(s)
                {priorityCount > 0 ? ` · ${priorityCount} prioritário(s)` : ""}
              </span>
            </div>
          </div>
        )}
      </div>

      {!showPurchases && !showSimu && !showRefunds && !showChargebacks && !showBuyList && !showExchanges && stage !== "conferencia" && stage !== "concluido" && filtered.length > 0 && (
        <div className="px-4 py-2 bg-pos-elevated border-b border-pos-border flex items-center gap-3 flex-wrap">
          <Button size="sm" variant="ghost" onClick={selectAllVisible}>
            {selected.size > 0 ? <CheckSquare className="h-4 w-4 mr-1" /> : <Square className="h-4 w-4 mr-1" />}
            {selected.size > 0 ? "Limpar seleção" : "Selecionar todos"}
          </Button>
          {stage === 'preparacao' && <div className="flex flex-wrap items-center gap-2">
            <Select value={batchFormat} onValueChange={(value) => { const f = normalizeCorreiosLabelFormat(value); setBatchFormat(f); saveCorreiosLabelFormat(f); }}>
              <SelectTrigger aria-label="Formato das etiquetas Correios" className="w-64"><SelectValue /></SelectTrigger>
              <SelectContent>{CORREIOS_LABEL_FORMATS.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
            </Select>
            <Button size="sm" disabled={printingBatch} onClick={printCorreiosBatch}><Printer className="h-4 w-4 mr-1" />Imprimir etiquetas Correios do dia</Button>
            <p className="w-full text-xs text-muted-foreground">Na impressora térmica, selecione papel 100 × 150 mm e escala 100% (tamanho real).</p>
          </div>}
          {selected.size > 0 && (
            <>
              <span className="text-sm font-bold text-pos-text">
                {selected.size} selecionado(s) — {bulkEligible.length} pronto(s) para avançar
              </span>
              <div className="ml-auto flex items-center gap-2 flex-wrap">
                {stage === "novo" && (
                  <Button
                    size="lg"
                    variant="outline"
                    className="min-h-14 h-auto py-3 px-6 text-lg font-black border-2 border-exp-check text-exp-check bg-exp-check/10 hover:bg-exp-check/20 whitespace-normal"
                    disabled={bulkBusy || bulkSelectedOrders.length === 0}
                    onClick={() => setPriceAdjOpen(true)}
                  >
                    <BadgePercent className="h-6 w-6 mr-2 shrink-0" />
                    REDUZIR VALOR ({bulkSelectedOrders.length})
                  </Button>
                )}
                {stage === "preparacao" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="font-bold border-exp-prep text-exp-prep"
                    disabled={bulkBusy || bulkSelectedOrders.length < 2}
                    onClick={bulkUnify}
                  >
                    <Layers className="h-4 w-4 mr-1" />
                    UNIFICAR {bulkSelectedOrders.length} EM 1 ENVIO
                  </Button>
                )}
                {prevStage(stage) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="font-black"
                    disabled={bulkBusy || bulkSelectedOrders.length === 0}
                    onClick={bulkGoBack}
                  >
                    <ChevronLeft className="h-4 w-4 mr-1" />
                    RETROAGIR {bulkSelectedOrders.length} EM MASSA
                  </Button>
                )}
                {stage === "separacao" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="font-black border-amber-500 text-amber-600"
                    disabled={bulkBusy || bulkEligible.length === 0}
                    onClick={bulkSendWaiting}
                  >
                    <PauseCircle className="h-4 w-4 mr-1" />
                    MOVER PARA AGUARDANDO
                  </Button>
                )}
                <Button
                  size="sm"
                  className="bg-exp-prep hover:bg-exp-prep/90 text-white font-black"
                  disabled={bulkBusy || bulkEligible.length === 0}
                  onClick={bulkAdvance}
                >
                  {bulkBusy ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <ChevronRight className="h-4 w-4 mr-1" />}
                  AVANÇAR {bulkEligible.length} EM MASSA
                </Button>
              </div>

            </>
          )}
        </div>
      )}



      {showPurchases && (
        <div className="flex-1 overflow-y-auto p-4">
          <ExpPurchasePanel storeId={storeId} storeName={storeName} />
        </div>
      )}

      {showBuyList && !showPurchases && !showSimu && !showRefunds && !showChargebacks && !showExchanges && (
        <div className="flex-1 overflow-y-auto p-4">
          <ExpBuyListPanel />
        </div>
      )}

      {showSimu && (
        <div className="flex-1 overflow-y-auto p-4">
          <ShipmentSimulations />
        </div>
      )}

      {showRefunds && (
        <div className="flex-1 overflow-y-auto p-4">
          <ExpRefundsPanel refreshKey={refundTick} storeId={storeId} />
        </div>
      )}

      {showChargebacks && canRefund && (
        <div className="flex-1 overflow-y-auto p-4">
          <ExpChargebacksPanel storeId={storeId} onChanged={() => void loadChargebackCount()} />
        </div>
      )}

      {showExchanges && (
        <div className="flex-1 overflow-y-auto bg-background p-3 md:p-4">
          <ExchangeDesk storeId={storeId} />
        </div>
      )}

      {/* List */}
      <div className={`flex-1 overflow-y-auto p-4 space-y-4 ${showPurchases || showSimu || showRefunds || showChargebacks || showBuyList || showExchanges ? "hidden" : ""}`}>
        <LoadGapsBanner orders={orders} failed={extrasFailed} onRetry={() => void load()} />
        {filterAlert && (
          <p role="status" className="rounded-lg border-2 border-destructive bg-destructive/10 px-4 py-2 text-base font-bold text-pos-text">
            Mostrando só pedidos com aviso de atenção ({filtered.length} nesta etapa).
            {totalAlerts(alertCounts) > 0 ? ` Em aberto: ${EXP_STAGES.filter((s) => alertCounts[s.id]).map((s) => `${s.label} ${alertCounts[s.id]}`).join(" · ")}.` : " Nenhum pedido em aberto com aviso."}
          </p>
        )}
        {stage === "separacao" && !loading && filtered.length > 0 && (
          <>
            <ExpPickingList
              guard={(saleIds, action) => askAlert(orders.filter((o) => saleIds.includes(o.id)), action)}
              orders={filtered}
              exchangeLocks={exchangeLocks}
              stage={stage}
              onRefresh={() => void load(true)}
              storeId={storeId}
            />
            <p className="text-base font-black text-pos-text uppercase pt-2">
              Pedidos desta etapa ({filtered.length})
            </p>

          </>
        )}
        {stage === "aguardando" && !loading && (
          <>
            <ExpWaitingPanel guard={(list, action, all) => alertGate.ask(alertsOfOrders(list, buildShippingNotes(all?.length ? all : orders)), action)} storeId={effectiveStore} onRefresh={() => void load()} reloadKey={orders.length} packagesBySale={shipmentPackages} />
            <p className="text-base font-black text-pos-text uppercase pt-2">
              Pedidos parados nesta etapa ({filtered.length})
            </p>
          </>
        )}
        {loading ? (

          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-10 w-10 animate-spin text-exp-prep" />
          </div>
        ) : groups.length === 0 ? (
          <div className="text-center py-20">
            <Package className="h-16 w-16 mx-auto text-pos-muted-text/40" />
            <p className="mt-3 text-xl font-bold text-pos-muted-text">{emptyListMessage(stage, search, productSearch)}</p>
          </div>
        ) : (
          groups.map(([key, list], gi) => {
            const unified = list.length > 1 && !!list[0].expedition_group_id;
            const canUnify = stage === "preparacao" && list.length > 1 && !unified;
            // Na CONFERÊNCIA um envio unificado é conferido como UM pedido só.
            const cards = stage === "conferencia" && unified ? [mergeExpeditionGroup(list)] : list;
            return (


              <div
                key={key}
                className={`space-y-2 ${gi > 0 ? "pt-4 mt-4 border-t-4 border-dashed border-pos-border" : ""}`}
              >
                {(unified || canUnify) && (
                  <div className="flex items-center gap-4 px-5 py-4 rounded-xl bg-exp-prep/15 border-4 border-exp-prep/50 shadow-pos-card flex-wrap">
                    <Layers className="h-8 w-8 text-exp-prep shrink-0" />
                    <span className="text-xl md:text-2xl font-black text-pos-text">
                      {list.length} pedidos de {list[0].customer_name || "mesmo cliente"}
                      {unified ? " — ENVIO UNIFICADO" : ""}
                    </span>
                    {canUnify ? (
                      <Button size="lg" className="ml-auto bg-exp-prep hover:bg-exp-prep/90 text-white font-black text-base" onClick={() => unifyGroup(list)}>
                        <Layers className="h-5 w-5 mr-2" /> Unificar em 1 envio
                      </Button>
                    ) : (
                      unified && (
                        <Button size="lg" variant="outline" className="ml-auto font-bold" onClick={() => undoUnify(list)}>
                          Desfazer unificação
                        </Button>
                      )
                    )}
                  </div>
                )}



                {cards.map((o) => (
                  <div
                    key={o.id}
                    className={`rounded-xl bg-pos-card border-2 ${stageStyles[stage].ring} shadow-pos-card overflow-hidden`}
                  >
                    {notesFor(o).length > 0 && <div className="px-4 pt-4"><ShippingNotesBlock notes={notesFor(o)} /></div>}
                    <div className="p-4 cursor-pointer" onClick={() => toggleExpand(o)}>
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        {stage !== "conferencia" && stage !== "concluido" && (
                          <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              checked={selected.has(o.id)}
                              onCheckedChange={() => toggleSelect(o.id)}
                              disabled={o.is_avulso && !o.avulso_ready}
                            />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          {freightDates[o.id] && <div className="flex flex-wrap items-center gap-2 mb-2"><span className="text-sm text-muted-foreground">Última cotação: {freightDate(freightDates[o.id])}</span>{stage === "conferencia" && !isStorePickupOrder(o) && !/motot[aá]xi/i.test(o.shipping_carrier || "") && <Button size="sm" variant="outline" onClick={async (event) => { event.stopPropagation(); if (await askAlert([o], "recotar o frete deste envio")) setConferenceOrder(o); }}><RefreshCw className="h-3.5 w-3.5 mr-1" />Recotar fretes</Button>}</div>}
                          {stage === "conferencia" && freightSummaries[o.id]?.cheapest && <p className="text-sm font-semibold text-pos-muted-text mb-2">Mais barato: {freightSummaries[o.id].cheapest.carrier} {freightSummaries[o.id].cheapest.service} {brl(Number(freightSummaries[o.id].cheapest.price))}{freightSummaries[o.id].cheapest.delivery_days != null ? ` · ${freightSummaries[o.id].cheapest.delivery_days} dias` : ""}{freightSummaries[o.id].selected ? ` — Selecionado: ${freightSummaries[o.id].selected.carrier} ${freightSummaries[o.id].selected.service} ${brl(Number(freightSummaries[o.id].selected.price))}` : ""}</p>}
                          {correiosShipments[o.id]?.codigo_objeto && <Badge className="mb-2 bg-sky-600 text-white text-sm font-black">Correios · {correiosShipments[o.id].codigo_objeto}</Badge>}
                          {stage !== "concluido" && partialBadgeText(shipmentPackages[o.id]?.length || 0, remainingPairs(o.items)) && (
                            <Badge className="mb-2 ml-0 flex w-fit items-center gap-1 border-2 border-amber-600 bg-amber-400 px-3 py-1 text-base font-black text-amber-950">
                              <Package className="h-4 w-4" />{partialBadgeText(shipmentPackages[o.id].length, remainingPairs(o.items))}
                            </Badge>
                          )}
                          <div className="mb-3 flex flex-wrap gap-2" aria-label="Gateway do pagamento">
                            {[...new Set((o.group_order_ids?.length ? list.filter((sale) => o.group_order_ids?.includes(sale.id)) : [o]).map((sale) => sale.payment_gateway))].map((gateway) => (
                              <Badge key={gateway || "unknown"} variant="outline" className={`max-w-full min-h-12 px-4 py-2 border-2 rounded-md text-lg font-black uppercase whitespace-normal break-words ${gateway ? "bg-exp-prep/15 border-exp-prep text-exp-prep" : "bg-pos-elevated border-pos-border text-pos-muted-text"}`}>
                                <CreditCard className="h-6 w-6 mr-2 shrink-0" />
                                {expeditionGatewayLabel(gateway)}
                              </Badge>
                            ))}
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            {hasMaximumExpeditionPriority(o) && (
                              <Badge variant="destructive" className="text-base font-black">URGENTE — PRIORIDADE MÁXIMA</Badge>
                            )}
                            <span className="text-2xl font-black text-pos-text truncate">
                              {o.customer_name || "Sem nome"}
                            </span>
                            <Badge className={`${stageStyles[stage].chip} text-white text-sm font-bold`}>
                              {ORIGIN_LABEL[o.origin]}
                            </Badge>
                            {allStores && o.store_name && (
                              <Badge variant="outline" className="text-sm font-black border-violet-500 text-violet-600">
                                <Store className="h-4 w-4 mr-1" />
                                {o.store_name.toUpperCase()}
                              </Badge>
                            )}
                            {isSedexOrder(o) && (
                              <Badge className="bg-orange-500 text-white text-sm font-black">SEDEX</Badge>
                            )}
                            {o.shipping_type === "correios" && (
                              <Badge className="bg-sky-600 text-white text-sm font-black">CORREIOS</Badge>
                            )}
                            {o.shipping_type === "transportadora" && (
                              <Badge className="bg-purple-600 text-white text-sm font-black">TRANSPORTADORA</Badge>
                            )}
                            {isStorePickupOrder(o) && (
                              <Badge className="bg-violet-600 text-white text-sm font-black">
                                <Store className="h-4 w-4 mr-1" />
                                RETIRADA
                                {o.pickup_store_name ? ` — ${o.pickup_store_name.toUpperCase()}` : " NA LOJA"}
                                {o.pickup_date
                                  ? ` · ${new Date(`${String(o.pickup_date).slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`
                                  : ""}
                              </Badge>
                            )}
                            {isValadaresOrder(o) && (
                              <Badge className="bg-emerald-600 text-white text-sm font-black">
                                VALADARES, MG
                              </Badge>
                            )}
                            {stage === "aguardando" && (
                              <Badge
                                className={`text-sm font-black text-white ${
                                  isWaitingIncomplete(o) ? "bg-amber-500" : "bg-exp-done"
                                }`}
                              >
                                {isWaitingIncomplete(o)
                                  ? "AGUARDANDO RESTANTE DOS PRODUTOS"
                                  : "COMPLETO — PRONTO PARA CONFERÊNCIA"}
                              </Badge>
                            )}
                            {o.expedition_stock_missing && (
                              <Badge className="bg-destructive text-destructive-foreground text-base font-black px-4 py-2 uppercase">
                                ⛔ FALTA DE ESTOQUE — FALAR COM A CLIENTE (NÃO TROCAR O MODELO)
                              </Badge>
                            )}
                            {o.expedition_waiting_products && stage !== "aguardando" && (
                              <Badge className="bg-destructive text-destructive-foreground text-base font-black px-4 py-2 uppercase">
                                ⚠ AGUARDANDO PRODUTO PRA FAZER ENVIO — NÃO CONCLUIR
                              </Badge>
                            )}
                            {refundFlags[o.id] && stage !== "concluido" && (
                              <Badge className={`text-base font-black px-4 py-2 uppercase h-auto whitespace-normal rounded-xl ${refundFlagNotice(refundFlags[o.id]).block ? "bg-destructive text-destructive-foreground" : "bg-amber-500 text-black hover:bg-amber-500"}`}>
                                {refundFlagNotice(refundFlags[o.id]).text}
                              </Badge>
                            )}
                            {exchangeLocks[o.id] && (
                              <Badge className={`text-base font-black px-4 py-2 uppercase h-auto whitespace-normal rounded-xl ${exchangeLocks[o.id].tone === "action" ? "bg-emerald-400 text-black hover:bg-emerald-400" : "bg-destructive text-destructive-foreground"}`}>
                                {exchangeLocks[o.id].tone === "action" ? "📦 " : ""}TROCA {exchangeLocks[o.id].code}{exchangeLocks[o.id].reason ? ` — ${exchangeLocks[o.id].reason}` : ""}
                              </Badge>
                            )}
                            {exchangeLocks[o.id]?.tone === "action" && exchangeLocks[o.id].saleId && (
                              <Button size="sm" className="bg-emerald-400 text-black hover:bg-emerald-300 font-black" onClick={() => setFinalizeSaleId(exchangeLocks[o.id].saleId)}>
                                Conferir e finalizar a troca
                              </Button>
                            )}
                            {o.is_test && (
                              <Badge className="bg-fuchsia-600 text-white text-sm font-black">TESTE</Badge>
                            )}
                            {o.is_avulso && (
                              <Badge className="bg-amber-500 text-white text-sm font-black">AVULSO</Badge>
                            )}
                            {o.is_avulso && !o.avulso_ready && stage === "novo" && (
                              <Badge variant="outline" className="text-sm font-bold border-amber-500 text-amber-600">
                                Dados pendentes
                              </Badge>
                            )}
                            {o.event_name && (
                              <Badge variant="outline" className="text-sm font-bold">{o.event_name}</Badge>
                            )}
                          </div>
                          <div className="mt-1 text-base font-semibold text-pos-muted-text flex items-center gap-3 flex-wrap">
                            <ItemsCount order={o} onRetry={() => void load()} />
                            <span>{brl(o.total)}</span>
                            {priceAdj[o.id] && (
                              <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <Badge className="bg-rose-600 text-white text-sm font-black">
                                  NOTA REDUZIDA -{brl(priceAdj[o.id].refund_amount)}
                                </Badge>
                                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => revertPriceAdj(o.id)}>
                                  Desfazer
                                </Button>
                              </span>
                            )}
                            {stage === "concluido" ? (
                              <>
                                <span className="flex items-center gap-1">
                                  <Clock className="h-4 w-4" />
                                  Pago: {o.paid_at ? new Date(o.paid_at).toLocaleString("pt-BR") : "—"}
                                </span>
                                <span className="flex items-center gap-1 text-exp-done">
                                  <CheckCircle2 className="h-4 w-4" />
                                  Concluído: {o.expedition_finished_at ? new Date(o.expedition_finished_at).toLocaleString("pt-BR") : "—"}
                                </span>
                                {(o as any).shipped_at && (
                                  <span className="flex items-center gap-1">
                                    <Truck className="h-4 w-4" />
                                    Enviado: {new Date((o as any).shipped_at).toLocaleString("pt-BR")}{(o as any).shipped_source === "transportadora" ? " · transportadora" : ""}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span>{new Date(o.created_at).toLocaleString("pt-BR")}</span>
                            )}
                            {o.delivery_method && (
                              <span className="flex items-center gap-1">
                                <Truck className="h-4 w-4" /> {o.delivery_method}
                              </span>
                            )}
                          </div>

                          <div className="mt-1 text-sm font-bold text-pos-muted-text flex items-center gap-3 flex-wrap">
                            {o.seller_label && (
                              <span className="flex items-center gap-1">
                                <User className="h-4 w-4" />
                                {o.seller_label}
                                <span className="font-medium opacity-70">
                                  ({o.seller_source === "sale" ? "vendedora da venda" : o.seller_source === "link" ? "enviou o link/PIX" : "atendimento"})
                                </span>
                              </span>
                            )}
                            {o.resolved_phone && (
                              <span className="flex items-center gap-1">
                                <MessageCircle className="h-4 w-4" /> {o.resolved_phone}
                              </span>
                            )}
                            {o.wa_instance_label && (
                              <Badge variant="outline" className="text-xs font-bold">
                                {o.wa_instance_label}
                              </Badge>
                            )}
                          </div>

                          {o.payment_details?.physical_stock_check && (
                            <p className="mt-2 text-base font-black text-destructive">CONFERIR BEGE 35 FISICAMENTE NA PÉROLA/CENTRO — BIPAGEM OBRIGATÓRIA</p>
                          )}
                          {(o.is_store_pickup || o.pickup_date) && (
                            <div className="mt-2 rounded-lg px-4 py-2 border-4 bg-stage-awaiting-pickup/15 border-stage-awaiting-pickup text-stage-awaiting-pickup">
                              <div className="text-lg font-black uppercase tracking-wide">
                                📍 RETIRADA NA LOJA
                                {o.pickup_date ? ` — ${o.pickup_date.split("-").reverse().join("/")}` : ""}
                              </div>
                            </div>
                          )}

                          {o.payment_on_delivery && (
                            <div className="mt-2 rounded-lg px-4 py-3 border-4 bg-stage-awaiting-mototaxi text-white border-stage-awaiting-mototaxi">
                              <div className="text-xl font-black uppercase tracking-wide">
                                🏍 PAGAMENTO NA ENTREGA — NÃO ENTREGAR SEM RECEBER
                              </div>
                              <div className="text-base font-black uppercase mt-1">
                                Cobrar {brl(o.total)}
                                {o.expected_payment_method ? ` · ${o.expected_payment_method}` : ""}
                              </div>
                            </div>
                          )}

                          {o.has_gift && (
                            <div
                              className={`mt-2 rounded-lg px-4 py-3 border-4 ${
                                o.gift_after_completion
                                  ? "bg-destructive text-destructive-foreground border-destructive"
                                  : "bg-amber-400 text-amber-950 border-amber-600"
                              }`}
                            >
                              <div className="text-xl font-black uppercase tracking-wide">
                                🎁 BRINDE: {o.gift_description?.trim() || "não especificado"}
                              </div>
                              {o.gift_after_completion && (
                                <div className="text-base font-black uppercase mt-1">
                                  ⚠ Brinde não foi adicionado antes da expedição ser concluída
                                </div>
                              )}
                            </div>
                          )}

                          {o.shipping_address?.city && (
                            <div className="mt-1 text-sm font-medium text-pos-muted-text flex items-center gap-1">
                              <MapPin className="h-4 w-4" />
                              {o.shipping_address.address}, {o.shipping_address.number} — {o.shipping_address.neighborhood}, {o.shipping_address.city}/{o.shipping_address.state}
                            </div>
                          )}
                          {o.tracking_code && (
                            <a
                              href={trackingLink(o.tracking_code)}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="mt-1 inline-block text-base font-bold text-exp-done underline"
                            >
                              {packageWithCode(shipmentPackages[o.id] || [], o.tracking_code) ? `Rastreio do ${packageWithCode(shipmentPackages[o.id] || [], o.tracking_code)!.label} (já enviado)` : "Rastreio"}: {o.tracking_code}
                            </a>
                          )}
                        </div>

                        {/* Itens não carregados: nenhuma ação do cartão fica disponível (editar produtos apagaria os itens reais; avançar moveria o pedido sem os itens). */}
                        <fieldset disabled={!!o.load_gaps?.includes("items")} title={o.load_gaps?.includes("items") ? "Itens não carregados: use “tentar de novo” antes de mexer neste pedido" : undefined} className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0 disabled:opacity-50" onClick={(e) => e.stopPropagation()}>
                          {o.payment_on_delivery && (
                            <Button
                              size="lg"
                              className="bg-exp-done text-white text-base font-black"
                              onClick={() => setDeliveryPayOrder(o)}
                            >
                              <CheckCircle2 className="h-5 w-5 mr-1" /> RECEBIDO NA ENTREGA
                            </Button>
                          )}

                          <Button
                            size="lg"
                            variant="outline"
                            className={`border-2 text-base font-black ${
                              isSedexOrder(o)
                                ? "border-orange-500 bg-orange-500 text-white hover:bg-orange-500/90"
                                : "border-orange-500 text-orange-600"
                            }`}
                            onClick={() => toggleSedex(o)}
                            title="Prioridade de embalagem e envio"
                          >
                            <Truck className="h-5 w-5 mr-1" />
                            {isSedexOrder(o) ? "SEDEX MARCADO" : "MARCAR SEDEX"}
                          </Button>


                          {o.resolved_phone && (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 border-emerald-500 text-emerald-600 text-base font-black"
                              onClick={() => setChatOrder(o)}
                              title={o.wa_instance_label ? `Conversa em ${o.wa_instance_label}` : "Abrir conversa"}
                            >
                              <MessageCircle className="h-5 w-5 mr-1" /> WHATSAPP
                            </Button>
                          )}

                          {stage === "novo" && o.is_avulso ? (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 border-amber-500 text-amber-600 text-base font-black"
                              onClick={() => setAvulsoOrder(o)}
                            >
                              <Pencil className="h-5 w-5 mr-1" /> EDITAR PEDIDO
                            </Button>
                          ) : (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 border-exp-prep text-exp-prep text-base font-black"
                              onClick={() => setEditOrder(o)}
                              title="Editar dados do pedido / NF-e"
                            >
                              <Pencil className="h-5 w-5 mr-1" /> EDITAR DADOS
                            </Button>
                          )}

                          {(stage === "novo" || stage === "preparacao" || stage === "conferencia") && (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 border-exp-pick text-exp-pick text-base font-black"
                              onClick={() => setItemsOrder(o)}
                              title="Adicionar, trocar ou remover produtos do pedido"
                            >
                              <Package className="h-5 w-5 mr-1" /> EDITAR PRODUTOS
                            </Button>
                          )}
                          {prevStage(o.expedition_stage) && (
                            <Button
                              size="lg"
                              variant="outline"
                              className="text-base font-black"
                              disabled={busyId === o.id}
                              onClick={() => goBack(o)}
                              title="Voltar para a etapa anterior"
                            >
                              <ChevronLeft className="h-5 w-5 mr-1" /> VOLTAR
                            </Button>
                          )}

                          {stage === "novo" && (
                            <Button
                              size="lg"
                              className="bg-exp-new hover:bg-exp-new/90 text-white text-base font-black"
                              disabled={busyId === o.id || (o.is_avulso && !o.avulso_ready)}
                              title={o.is_avulso && !o.avulso_ready ? "Complete os dados do pedido avulso" : undefined}
                              onClick={() => advance(o)}
                            >
                              {busyId === o.id ? <Loader2 className="h-5 w-5 animate-spin" /> : <PlayCircle className="h-5 w-5 mr-1" />}
                              INICIAR EXPEDIÇÃO
                            </Button>
                          )}
                          {stage === "preparacao" && (
                            <Button
                              size="lg"
                              className="bg-exp-prep hover:bg-exp-prep/90 text-white text-base font-black"
                              disabled={busyId === o.id}
                              onClick={() => advance(o)}
                            >
                              IR PARA SEPARAÇÃO <ChevronRight className="h-5 w-5" />
                            </Button>
                          )}
                          {stage === "separacao" && (
                            <div className="flex gap-2 flex-wrap">
                              <Button
                                size="lg"
                                variant="outline"
                                className="border-amber-500 text-amber-600 text-base font-black"
                                disabled={busyId === o.id}
                                onClick={async () => {
                                  if (!(await askAlert([o], "mandar este pedido para Aguardando"))) return;
                                  setBusyId(o.id);
                                  try { await moveVisibleItems([o], "aguardando"); await load(); }
                                  catch (e: any) { toast.error(e.message || "Erro ao mover produto"); }
                                  finally { setBusyId(null); }
                                }}
                              >
                                <PauseCircle className="h-5 w-5 mr-1" /> AGUARDANDO
                              </Button>
                              <Button
                                size="lg"
                                className="bg-exp-pick hover:bg-exp-pick/90 text-white text-base font-black"
                                disabled={busyId === o.id}
                                onClick={async () => {
                                  if (!(await askAlert([o], "mandar este pedido para a Conferência"))) return;
                                  setBusyId(o.id);
                                  try { await moveVisibleItems([o], "conferencia"); await load(); }
                                  catch (e: any) { toast.error(e.message || "Erro ao mover produto"); }
                                  finally { setBusyId(null); }
                                }}
                              >
                                CONFERÊNCIA <ChevronRight className="h-5 w-5" />
                              </Button>
                            </div>
                          )}
                           {stage === "aguardando" && (
                            <Button
                              size="lg"
                               className="bg-exp-check hover:bg-exp-check/90 text-white text-base font-black"
                              disabled={busyId === o.id}
                               onClick={async () => {
                                 if (!(await askAlert([o], "avançar este produto para a Conferência"))) return;
                                 setBusyId(o.id);
                                 try {
                                   await moveExpeditionOrders([o], "conferencia", "waiting");
                                   await load();
                                 } catch (e: any) {
                                   toast.error(e.message || "Erro ao avançar produto");
                                   void load();
                                 } finally {
                                   setBusyId(null);
                                 }
                              }}
                            >
                               AVANÇAR PRODUTO PARA CONFERÊNCIA
                              <ChevronRight className="h-5 w-5" />
                            </Button>
                           )}
                           {stage === "conferencia" && (
                            <Button
                              size="lg"
                              className="bg-exp-check hover:bg-exp-check/90 text-white text-base font-black"
                              onClick={async () => { if (await askAlert([o], "abrir a conferência deste envio")) setConferenceOrder(o); }}
                            >
                              <ScanBarcode className="h-5 w-5 mr-1" /> CONFERIR E FINALIZAR
                            </Button>
                          )}
                          {stage === "concluido" && (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 text-base font-black"
                              onClick={(event) => { event.stopPropagation(); setExpanded(o.id); }}
                              title="Reimprimir a etiqueta sem mudar a etapa nem a data"
                            >
                              <Printer className="h-5 w-5 mr-1" /> IMPRIMIR ETIQUETA
                            </Button>
                          )}
                          {stage === "concluido" && <ExpDeliveryReceiptActions order={o} storeName={o.pickup_store_name || o.store_name || storeName} />}
                          {stage === "concluido" && o.resolved_phone && (
                            <>
                              <Button
                                size="lg"
                                variant="outline"
                                className="border-2 border-emerald-600 text-emerald-700 text-base font-black"
                                onClick={() => setWaFullOrder(o)}
                                title="Abrir o WhatsApp completo do PDV nesta cliente"
                              >
                                <MessageCircle className="h-5 w-5 mr-1" /> WHATSAPP PDV
                              </Button>
                              <Button
                                size="lg"
                                variant="outline"
                                className="border-2 border-exp-done text-exp-done text-base font-black"
                                onClick={() => setTrackingOrder(o)}
                                title="Reenviar a mensagem de rastreio no WhatsApp"
                              >
                                <Send className="h-5 w-5 mr-1" /> ENVIAR RASTREIO
                              </Button>
                            </>
                          )}
                          {isAdmin && (
                            <Button
                              size="lg"
                              variant="outline"
                              className="border-2 text-base font-black"
                              onClick={() => setNoteOrder(o)}
                              title="Escrever, editar ou limpar o aviso do envio (só administrador)"
                            >
                              <AlertTriangle className="h-5 w-5 mr-1" /> AVISO
                            </Button>
                          )}
                          {canRefund && !o.is_avulso && !refundFlags[o.id] && !extrasFailed.includes("refunds") && (stage === "aguardando" || o.expedition_waiting_products || o.expedition_stock_missing) && (
                            <RefundDialog
                              source="pos_sale"
                              sourceId={o.id}
                              label={`Pedido ${o.id.slice(0, 8)}`}
                              customerName={o.customer_name}
                              initialReason="cancelamento_antes_envio"
                              triggerLabel="Sem produto — estornar"
                              triggerClassName="inline-flex h-11 items-center gap-1 rounded-md border-2 border-amber-500 px-4 text-base font-black uppercase text-amber-600 hover:bg-amber-500/10"
                              onDone={() => void load()}
                            />
                          )}
                          <Button
                            size="lg"
                            variant="outline"
                            className="border-2 border-destructive text-destructive text-base font-black"
                            disabled={!!exchangeLocks[o.id] || extrasFailed.includes("locks")}
                            onClick={() => setDeleteOrder(o)}
                            title={extrasFailed.includes("locks") ? "A trava de produto de troca não carregou: atualize a tela antes de excluir" : "Excluir/estornar este pedido da expedição"}
                          >
                            <Trash2 className="h-5 w-5 mr-1" /> EXCLUIR
                          </Button>
                        </fieldset>
                      </div>
                    </div>

                    {expanded === o.id && (
                      <div className="border-t-2 border-pos-border bg-pos-elevated p-4 space-y-2">
                        {stage === "preparacao" && !isStorePickupOrder(o) && <ExpCorreiosShipmentPanel saleId={o.id} onTracking={() => load()} guard={(action) => askAlert([o], action)} />}
                        {shipmentPackages[o.id]?.length > 0 && <div className="mb-3"><PackageHistory packages={shipmentPackages[o.id]} remaining={stage === "concluido" ? [] : remainingItems(o.items)} remainingReady={stage === "conferencia"} /></div>}
                        {stage === "concluido" && <ExpCorreiosShipmentPanel saleId={o.id} printOnly finishedAt={o.expedition_finished_at} />}
                        {o.items.map((it) => (
                          <div key={it.id} className="flex items-start justify-between gap-3 py-2 border-b border-pos-border/60 last:border-0">
                            <ExpandedItemPhoto it={it} />
                            <div className="flex-1 min-w-0">
                              <p className="text-lg font-bold text-pos-text">{it.product_name}</p>
                              {stage === "conferencia" ? (
                                <div className="mt-2 flex items-stretch gap-3 flex-wrap">
                                  <div className="rounded-lg border-4 border-exp-check bg-exp-check/10 px-4 py-1 min-w-0">
                                    <p className="text-[11px] font-black uppercase tracking-widest text-pos-muted-text">
                                      Cor
                                    </p>
                                    <p className="text-2xl font-black leading-tight text-pos-text break-words">
                                      {variantColorLabel(it.variant_name, it.size) || "SEM COR"}
                                    </p>
                                  </div>
                                  <div className="rounded-lg border-4 border-exp-check bg-exp-check/10 px-5 py-1 text-center">
                                    <p className="text-[11px] font-black uppercase tracking-widest text-pos-muted-text">
                                      Tamanho
                                    </p>
                                    <p className="text-4xl font-black leading-tight text-pos-text">
                                      {sizeDisplayLabel(it.size)}
                                    </p>
                                  </div>
                                </div>
                              ) : (
                                <p className="text-base font-semibold text-pos-muted-text">
                                  {[it.variant_name, it.size && `Tam ${it.size}`, it.sku].filter(Boolean).join(" • ")}
                                </p>
                              )}
                              {stage === "aguardando" && (
                                <p
                                  className={`text-sm font-black mt-1 ${
                                    pickedQty(it) >= (Number(it.quantity) || 0) ? "text-exp-done" : "text-amber-600"
                                  }`}
                                >
                                  {pickedQty(it) >= (Number(it.quantity) || 0)
                                    ? `✔ Separado (${pickedQty(it)} de ${it.quantity})`
                                    : `Falta separar ${(Number(it.quantity) || 0) - pickedQty(it)} de ${it.quantity}`}
                                </p>
                              )}
                              {stage === "separacao" && it.barcode && (
                                <p className="text-sm font-bold text-exp-pick flex items-center gap-1 mt-1">
                                  <Store className="h-4 w-4" />
                                  {(stockByBarcode[it.barcode] || []).length
                                    ? stockByBarcode[it.barcode].map((s) => `${s.store}: ${s.stock}`).join(" | ")
                                    : "Sem estoque localizado"}
                                </p>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-lg font-black text-pos-text">{it.quantity}x</p>
                              <p className="text-base font-semibold text-pos-muted-text">{brl(it.total_price)}</p>
                            </div>
                          </div>
                        ))}
                        {o.notes && <p className="text-base font-semibold text-pos-muted-text">Obs: {o.notes}</p>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })
        )}
        {stage === "concluido" && !loading && orders.length > 0 && (
          <div className="flex flex-col items-center gap-2 py-4">
            <p role="status" className="text-base font-semibold text-pos-muted-text">
              {orders.length} concluído(s) carregado(s){concludedMore ? " — há mais no período" : " — fim da lista do período"}
            </p>
            {concludedMore && (
              <Button size="lg" variant="outline" className="text-base font-black" disabled={loadingMore} onClick={() => void load(true, true)}>
                {loadingMore ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : null}Carregar mais {CONCLUDED_PAGE}
              </Button>
            )}
          </div>
        )}
      </div>

      {conferenceOrder && (
        <ExpConferenceDialog
          storeId={storeId}

          order={conferenceOrder}
          notes={notesFor(conferenceOrder)}
          open={!!conferenceOrder}
          onOpenChange={(v) => !v && setConferenceOrder(null)}
          onRefresh={() => load()}
          onFinished={() => {
            setConferenceOrder(null);
            load();
          }}
        />
      )}

      {avulsoOrder && (
        <ExpAvulsoEditDialog
          order={avulsoOrder}
          storeId={storeId}
          open={!!avulsoOrder}
          onOpenChange={(v) => !v && setAvulsoOrder(null)}
          onSaved={() => {
            setAvulsoOrder(null);
            load();
          }}
        />
      )}

      {editOrder && (
        <ExpOrderEditDialog
          order={editOrder}
          storeId={storeId}
          open={!!editOrder}
          onOpenChange={(v) => !v && setEditOrder(null)}
          onSaved={() => {
            setEditOrder(null);
            load();
          }}
        />
      )}

      {alertGate.dialog}
      {noteOrder && (
        <ShippingNoteEditDialog
          open
          targets={(noteOrder.group_order_ids?.length ? noteOrder.group_order_ids.map((id) => orders.find((x) => x.id === id)).filter((x): x is ExpOrder => !!x) : [noteOrder]).map((x) => ({ saleId: x.id, label: shippingNoteLabel(x), text: x.shipping_notes || "" }))}
          onOpenChange={(v) => !v && setNoteOrder(null)}
          onSaved={() => void load(true)}
        />
      )}
      {itemsOrder && (
        <ExpItemsEditDialog
          order={itemsOrder}
          storeId={itemsOrder.store_id || storeId}
          open={!!itemsOrder}
          onOpenChange={(v) => !v && setItemsOrder(null)}
          onSaved={() => {
            setItemsOrder(null);
            load();
          }}
        />
      )}


      <ExpPriceAdjustmentDialog
        open={priceAdjOpen}
        onOpenChange={setPriceAdjOpen}
        orders={bulkSelectedOrders.map((o) => ({ id: o.id, customer_name: o.customer_name, total: Number(o.total) || 0 }))}
        onDone={() => { setSelected(new Set()); load(); }}
      />
      <ExpDeleteOrderDialog
        order={deleteOrder}
        open={!!deleteOrder}
        onOpenChange={(v) => !v && setDeleteOrder(null)}
        onDeleted={() => {
          setDeleteOrder(null);
          load();
          loadCounts();
        }}
      />

      <ExpDeliveryPaymentDialog
        open={!!deliveryPayOrder}
        onOpenChange={(v) => !v && setDeliveryPayOrder(null)}
        order={deliveryPayOrder}
        onDone={() => {
          setDeliveryPayOrder(null);
          load();
          loadCounts();
        }}
      />


      {chatOrder && (
        <WhatsAppChatDialog
          open={!!chatOrder}
          onOpenChange={(v) => !v && setChatOrder(null)}
          order={{
            id: chatOrder.id,
            instagramHandle: chatOrder.instagram || chatOrder.customer_name || "",
            whatsapp: chatOrder.resolved_phone || "",
            products: [],
            stage: "paid",
            createdAt: new Date(chatOrder.created_at),
            updatedAt: new Date(chatOrder.created_at),
          } as any}
          wide
        />
      )}

      {waFullOrder && (
        <POSTaskWhatsAppDialog
          open={!!waFullOrder}
          onOpenChange={(v) => !v && setWaFullOrder(null)}
          storeId={waFullOrder.store_id || storeId}
          customerPhone={waFullOrder.resolved_phone || undefined}
        />
      )}

      <ExpTrackingSendDialog
        order={trackingOrder}
        open={!!trackingOrder}
        onOpenChange={(v) => {
          if (!v) setTrackingOrder(null);
          else return;
          load();
        }}
      />

      {finalizeSaleId && (
        <FinalizeExchangePicker open initialSaleId={finalizeSaleId} onCancel={() => setFinalizeSaleId(null)} onDone={() => { setFinalizeSaleId(null); load(); }} />
      )}
    </div>
  );
}

export default POSExpedition;

/** Thumbnail for an expanded order item; batch cache dedupes keys of the same order. */
function ExpandedItemPhoto({ it }: { it: { barcode: string | null; sku: string | null; product_name: string | null } }) {
  const k = itemPhotoKey(it);
  const photos = useItemPhotos([k]);
  if (!photos.enabled) return null;
  return <ItemPhotoThumb photo={photos.get(k)} size={48} alt={it.product_name || ""} />;
}
