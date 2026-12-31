import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { QuotedMessageData } from "@/components/chat/QuotedMessagePreview";
import { useChargebackRegistry } from "@/hooks/useChargebackRegistry";
import { useExchangeRegistry, invalidateExchangeRegistry } from "@/hooks/useExchangeRegistry";
import { CustomerChargebackBadge } from "@/components/pos/CustomerChargebackBadge";
import { CustomerExchangeBadge } from "@/components/pos/CustomerExchangeBadge";
import { CustomerOrderActions } from "@/components/pos/CustomerOrderActions";
import { Phone, MessageCircle, Users, Pencil, Check, ChevronLeft, X, Send, PhoneOff, User, Package, Truck, MoreVertical, ShoppingBag, UserPlus, Trash2, QrCode, CreditCard, Archive, BarChart3, ArrowRightLeft, FileText, HeadphonesIcon, ArrowLeft, CircleDashed, MapPin, Mail, Calendar, Store, Coins, Columns2, Rows3, RefreshCw, Undo2 } from "lucide-react";
import { POSWhatsAppLanes } from "./POSWhatsAppLanes";
import { TransferLaneMenu } from "@/components/chat/TransferLaneMenu";
import { useChatConversationLanes, type ManualChatLane } from "@/hooks/useChatConversationLanes";
import { CHAT_LANE_META, laneAutoKey } from "@/lib/chat/conversationLanes";
import { getFinishedAtFor } from "@/lib/finishedConversationsCache";
import { POSWhatsAppViewModeDialog, readViewMode, saveViewMode, type POSWhatsAppViewMode } from "./POSWhatsAppViewModeDialog";
import { useCurrentUserId } from "@/hooks/useCurrentUserId";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { supabase } from "@/integrations/supabase/client";
import { resolveChatContacts, invalidateChatContactsCache } from "@/lib/chatContactsCache";
import { usePdvStoreEvents } from "@/hooks/usePdvStoreEvents";
import { useWaMessageBroadcast } from "@/hooks/useWaMessageBroadcast";
import { fetchConversationRows } from "@/lib/chat/fetchConversations";
import { mergeConversationRows } from "@/lib/chat/conversationSync";
import { useWaListSyncConfig, useWaListEventSync, fullResyncMsOf } from "@/lib/chat/waListSync";
import { WaReconnectingNotice } from "@/components/chat/WaReconnectingNotice";
import { CONVERSATION_LIST_REFRESH_WINDOW_MS, shouldRefreshConversationList } from "@/lib/chat/conversationListRefresh";

const LIST_FULL_RESYNC_MS = 10 * 60_000;
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { WhatsAppNumberSelector } from "@/components/WhatsAppNumberSelector";
import { ConversationList } from "@/components/chat/ConversationList";
import { ChatView } from "@/components/chat/ChatView";
import { CrossInstanceHistoryNotice } from "@/components/chat/CrossInstanceHistoryNotice";
import { AttendantNudgeCard } from "@/components/chat/AttendantNudgeCard";
import { ProductWaitlistDialog } from "@/components/chat/ProductWaitlistDialog";
import { ProductArrivalCard } from "@/components/chat/ProductArrivalCard";
import { BlockContactButton } from "@/components/chat/BlockContactButton";
import { EraseContactButton } from "@/components/chat/EraseContactButton";
import { useProductWaitlist } from "@/hooks/useProductWaitlist";
import { Message, Conversation, ChatFilter, StageFilter, InstanceFilter, ConversationStatusFilter } from "@/components/chat/ChatTypes";
import { useConversationEnrichment } from "@/hooks/useConversationEnrichment";
import { useSupportPhones } from "@/hooks/useSupportPhones";
import { uploadMediaToStorage } from "@/components/MediaAttachmentPicker";
import { POSProductCatalogSender } from "./POSProductCatalogSender";
import { POSLiveOrderPanel } from "./POSLiveOrderPanel";
import { CentralLinkPanel } from "./CentralLinkPanel";
import { FinishSupportButton } from "@/components/exchange-desk/FinishSupportButton";
import { NewConversationDialog } from "./NewConversationDialog";
import { useCrmPhoneLookup } from "@/hooks/useCrmPhoneLookup";
import { useCashbackLookup } from "@/hooks/useCashbackLookup";
import { CustomerActivePrizesBadge } from "@/components/prizes/CustomerActivePrizes";
import { toast } from "sonner";
import { extractDeleteFailureReason } from "@/lib/edgeFunctionError";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { CreateSupportTicketDialog } from "@/components/CreateSupportTicketDialog";
import { ExportConversationDialog } from "@/components/chat/ExportConversationDialog";
import { POSWhatsAppCheckoutDialog } from "./POSWhatsAppCheckoutDialog";
import { PendingCheckoutOrdersBar } from "./PendingCheckoutOrdersBar";
import { POSWhatsAppPixDialog } from "./POSWhatsAppPixDialog";
import { NewExchangePicker } from "./NewExchangePicker";
import { AgencyLaneCards } from "./agency/AgencyLaneCards";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";
import { POSGenerateBoletoDialog } from "./POSGenerateBoletoDialog";
import { POSWhatsAppSellerGate } from "./POSWhatsAppSellerGate";
import { SellerTaskReminderPopup } from "./SellerTaskReminderPopup";



import { ChannelLinkBar } from "@/components/chat/ChannelLinkBar";
import { POSFinishConversationDialog } from "./POSFinishConversationDialog";
import { posSendText } from "@/lib/pos/posWhatsappSend";
import { POSWhatsAppDashboard } from "./POSWhatsAppDashboard";
import { TransferConversationDialog } from "@/components/chat/TransferConversationDialog";
import { POSSendTemplateDialog } from "./POSSendTemplateDialog";
import { POSStatusDialog } from "./POSStatusDialog";
import { AgentFilterSelector } from "@/components/chat/AgentFilterSelector";
import { MultiInstanceFilter } from "@/components/chat/MultiInstanceFilter";
import { useConversationAssignments } from "@/hooks/useConversationAssignments";
import { BulkMessageDialog, BulkRecipient } from "@/components/chat/BulkMessageDialog";
import { useChatSender, type SendRoute } from "@/hooks/chat/useChatSender";
import { useChatMessages } from "@/hooks/chat/useChatMessages";
import { useArchivedMessages } from "@/hooks/chat/useArchivedMessages";
import { TeamChatPanel } from "@/components/chat/TeamChatPanel";
import { ContactTagsPopover } from "@/components/chat/ContactTagsPopover";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useWhatsAppViewStore } from "@/stores/whatsappViewStore";
import { PixPendingTabsBar } from "./PixPendingTabsBar";
import { PixPaidGlobalAlert } from "./PixPaidGlobalAlert";
import { usePixNotificationStore } from "@/stores/pixNotificationStore";
import { CustomerChatNotesPanel } from "./CustomerChatNotesPanel";
import { POSCustomerOrdersPanel } from "./POSCustomerOrdersPanel";
import { isSalePaid, getSalePaymentState } from "@/lib/salePaymentState";
import { loadMpSalePayments } from "@/lib/mpSalePayment";

interface Props {
  storeId: string;
  initialFilter?: "unanswered" | "new";
  /** Abre já na conversa deste telefone (usado na Expedição / tarefas). */
  initialPhone?: string;
  /** Instância exata da conversa aberta pela fila de suporte/tarefas. */
  initialWhatsappNumberId?: string | null;
  /** Já existe um Dialog externo: não abre o Dialog interno do modo Linhas. */
  embeddedInDialog?: boolean;
  onExitFullScreen?: () => void;
}

/** IDs de conversa do Instagram são numéricos longos (telefone BR tem no máx. 13 dígitos). */
const isInstagramConvKey = (k: string) => /^\d{14,}$/.test(k);
interface IgLinkCandidate { phone: string; name?: string; instagram?: string; confirmed: boolean }
interface IgLinkState { igUserId: string; username: string; candidates: IgLinkCandidate[]; chosen: IgLinkCandidate | null }
const igResolveCache = new Map<string, IgLinkState>();

interface CrmCustomerData {
  name?: string;
  instagram?: string;
  tags?: string[];
  profilePicUrl?: string;
  cpf?: string;
  address?: string;
  email?: string;
  /** customers_unified.id (via crm_customers_v) — usado para chargeback/trocas. */
  unifiedId?: string;
  cashback?: {
    totalAvailable: number;
    count: number;
    couponCode: string;
    amount: number;
    minPurchase: number;
    generatedAt: string;
    expiresAt: string;
  };

  orders: {
    id: string;
    orderName?: string;
    status?: string;
    trackingCode?: string;
    totalPrice?: number;
    createdAt?: string;
    storeName?: string;
    channelLabel?: string;
    modality?: "Presencial" | "Online";
    /** pos_sale = venda registrada no PDV (permite troca/devolução e chargeback). */
    kind?: "pos_sale" | "expedition";
    hasMpPayment?: boolean;
    mpPaymentError?: string;
    paymentState?: "paid" | "unpaid" | "refunded" | "unknown";
    shipped?: boolean;
    items?: { name: string; variant?: string; size?: string; quantity?: number }[];
  }[];
}

export function POSWhatsApp({ storeId, initialFilter, initialPhone, initialWhatsappNumberId, embeddedInDialog = false, onExitFullScreen }: Props) {
  const currentUserId = useCurrentUserId();
  const sender = useChatSender();

  // Sinaliza que o chat de WhatsApp está aberto (esconde o botão flutuante de tarefas).
  useEffect(() => {
    const { enter, leave } = useWhatsAppViewStore.getState();
    enter();
    return () => leave();
  }, []);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  // Assinatura do último conjunto de conversas renderizado. Usada pelo polling de
  // segurança para NÃO re-renderizar a lista (evita "piscar") quando o refetch
  // traz exatamente os mesmos dados.
  const convSigRef = useRef('');
  const groupHeadsRef = useRef<Map<string, any>>(new Map());
  const [waMsgTick, setWaMsgTick] = useState(0);
  // Interruptor app_settings.wa_list_sync_mode ("legacy" padrão | "event").
  const listSyncCfg = useWaListSyncConfig();
  const listEventMode = listSyncCfg?.mode === 'event';
  const listFullResyncMsRef = useRef(LIST_FULL_RESYNC_MS);
  listFullResyncMsRef.current = listEventMode ? fullResyncMsOf(listSyncCfg) : LIST_FULL_RESYNC_MS;
  const [teamChatActive, setTeamChatActive] = useState(false);
  const initialPhoneDigits = (initialPhone || "").replace(/\D/g, "");
  const [selectedPhone, setSelectedPhone] = useState<string | null>(initialPhoneDigits || null);
  const [selectedConvNumberId, setSelectedConvNumberId] = useState<string | null>(initialWhatsappNumberId || null);
  // Aberto já numa conversa (Expedição/Estornos): descobre a instância da última mensagem
  // dessa pessoa; sem isso a busca procurava só mensagens "sem instância" e vinha vazia.
  useEffect(() => {
    if (!initialPhoneDigits || initialPhoneDigits.length >= 15) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("whatsapp_messages")
        .select("whatsapp_number_id")
        .eq("phone", initialPhoneDigits)
        .not("whatsapp_number_id", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const id = (data as any)?.whatsapp_number_id as string | undefined;
      if (!cancelled && id) setSelectedConvNumberId((cur) => cur ?? id);
    })();
    return () => { cancelled = true; };
  }, [initialPhoneDigits]);
  const [selectedConvKey, setSelectedConvKey] = useState<string | null>(initialPhoneDigits ? `${initialPhoneDigits}__${initialWhatsappNumberId || "none"}` : null);
  const [selectedConvChannel, setSelectedConvChannel] = useState<string | null>(null);
  // Grupos: o mesmo grupo é entregue por várias instâncias (cada número nosso que
  // participa recebe uma parte das mensagens). Filtrar por instância esconderia
  // metade da conversa, então em grupo lemos TODAS as instâncias.
  const isGroupChat = !!selectedPhone && selectedPhone.replace(/\D/g, '').length >= 15;
  const messagesNumberId = isGroupChat ? undefined : selectedConvNumberId;
  const { messages, setMessages, refresh: refreshMessages, hasOlder, loadOlder, loadingOlder, isLoading: messagesLoading } = useChatMessages(selectedPhone, messagesNumberId);
  // Histórico arquivado sob demanda ("Ler msgs antigas") — fora do polling.
  const archiveLoader = useArchivedMessages(selectedPhone, messagesNumberId, messages);
  // Conversa que só existe no arquivo: tabela viva vazia → carrega o arquivo sozinho.
  const autoArchiveKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedPhone || messagesLoading || messages.length > 0) return;
    if (archiveLoader.messages.length > 0 || archiveLoader.loading || archiveLoader.exhausted) return;
    const k = `${selectedPhone}|${messagesNumberId ?? ''}`;
    if (autoArchiveKeyRef.current === k) return;
    autoArchiveKeyRef.current = k;
    archiveLoader.load();
  }, [selectedPhone, messagesNumberId, messagesLoading, messages.length, archiveLoader]);
  const chatMessages = useMemo(
    () => (archiveLoader.messages.length > 0 ? [...archiveLoader.messages, ...messages] : messages),
    [archiveLoader.messages, messages],
  );
  const [newMessage, setNewMessage] = useState("");
  // Termo de busca JÁ com debounce (os campos de busca guardam o texto localmente
  // e só propagam aqui após uma pausa na digitação — a tela-mãe não redesenha a cada tecla).
  const [searchQuery, setSearchQuery] = useState(initialPhoneDigits ? initialPhoneDigits.slice(-8) : "");
  // Envio em andamento POR conversa (telefone+instância). Antes era um único booleano
  // global: enviar no chat A travava o botão de enviar do chat B aberto em seguida.
  const [sendingByConv, setSendingByConv] = useState<Record<string, boolean>>({});
  const sendingRef = useRef<Set<string>>(new Set());
  // Conversa realmente aberta AGORA (fonte da verdade síncrona, sem esperar render).
  // Impede que a mensagem otimista / rascunho de um chat "vaze" para outro chat
  // aberto logo em seguida enquanto o envio anterior ainda está em andamento.
  const activeConvRef = useRef<{ phone: string | null; numberId: string | null }>({ phone: null, numberId: null });
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [stageFilter, setStageFilter] = useState<StageFilter>("all");
  const [instanceFilter, setInstanceFilter] = useState<InstanceFilter>("all");
  const [statusFilter, setStatusFilter] = useState<ConversationStatusFilter>(initialFilter === "unanswered" ? "awaiting_reply" : initialFilter === "new" ? "not_started" : "all");
  const [sendVia, setSendVia] = useState<"zapi" | "meta">("zapi");
  const [chatContacts, setChatContacts] = useState<Record<string, string>>({});
  const [contactPhotos, setContactPhotos] = useState<Record<string, string>>({});
  const [contactTagsMap, setContactTagsMap] = useState<Record<string, string[]>>({});
  const [selectedTagFilters, setSelectedTagFilters] = useState<string[]>([]);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");
  const [crmData, setCrmData] = useState<CrmCustomerData | null>(null);
  const [igLink, setIgLink] = useState<IgLinkState | null>(null);
  const [igLinkReload, setIgLinkReload] = useState(0);
  const igLinkPhone = igLink && igLink.igUserId === selectedPhone ? igLink.chosen?.phone ?? null : null;
  const [showCrmPanel, setShowCrmPanel] = useState(false);
  const [showOrdersModal, setShowOrdersModal] = useState(false);

  // Chargebacks e trocas/devoluções do cliente (selo no modal + ações por venda)
  const { byPhone: cbByPhone, byCpf: cbByCpf, refresh: refreshChargebacks } = useChargebackRegistry();
  const { byPhone: exByPhone, byCpf: exByCpf, bySale: exBySale, refresh: refreshExchanges } = useExchangeRegistry();
  const customerChargebacks = useMemo(() => {
    const seen = new Set<string>();
    return [...cbByPhone(selectedPhone), ...cbByCpf(crmData?.cpf)].filter((c) =>
      seen.has(c.id) ? false : (seen.add(c.id), true),
    );
  }, [cbByPhone, cbByCpf, selectedPhone, crmData?.cpf]);
  const customerExchanges = useMemo(() => {
    const seen = new Set<string>();
    return [...exByPhone(selectedPhone), ...exByCpf(crmData?.cpf)].filter((e) =>
      seen.has(e.id) ? false : (seen.add(e.id), true),
    );
  }, [exByPhone, exByCpf, selectedPhone, crmData?.cpf]);
  const refreshRiskRegistries = useCallback(() => {
    invalidateExchangeRegistry();
    void refreshChargebacks();
    void refreshExchanges();
  }, [refreshChargebacks, refreshExchanges]);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  const [pendingOrdersRefresh, setPendingOrdersRefresh] = useState(0);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showPix, setShowPix] = useState(false);
  const [showBoleto, setShowBoleto] = useState(false);
  const [showReverse, setShowReverse] = useState(false);
  const [showNewConversation, setShowNewConversation] = useState(false);
  const [showStatusDialog, setShowStatusDialog] = useState(false);
  const [supportFilterActive, setSupportFilterActive] = useState(false);
  const [showSellerGate, setShowSellerGate] = useState(true);
  const [showTaskPopup, setShowTaskPopup] = useState(false);
  // Versão visual do atendimento (Tradicional x Linhas), lembrada no aparelho por loja.
  const [viewMode, setViewMode] = useState<POSWhatsAppViewMode | null>(() => readViewMode(storeId));
  // Marcações manuais de linha (Etapa 2) — só carrega na versão em Linhas.
  const laneMarks = useChatConversationLanes(viewMode === "lanes");
  const getManualLane = useCallback(
    (phone: string, numberId?: string | null) => laneMarks.getMark(phone, numberId)?.lane ?? null,
    [laneMarks],
  );

  const sellerKey = `pos_whatsapp_seller_id_${storeId}`;
  const sellerNameKey = `pos_whatsapp_seller_name_${storeId}`;
  const sellerLinkedKey = `pos_whatsapp_seller_linked_${storeId}`;
  const [selectedSellerId, setSelectedSellerId] = useState<string | null>(() => sessionStorage.getItem(sellerKey));
  const [selectedSellerName, setSelectedSellerName] = useState<string | null>(() => sessionStorage.getItem(sellerNameKey));
  const [sellerLinkedUserId, setSellerLinkedUserId] = useState<string | null>(() => sessionStorage.getItem(sellerLinkedKey));
  const [showFinishDialog, setShowFinishDialog] = useState(false);
  const [bulkFinishPhones, setBulkFinishPhones] = useState<{ phone: string; numberId: string | null }[]>([]);
  const [showBulkFinishDialog, setShowBulkFinishDialog] = useState(false);
  const [bulkMessageRecipients, setBulkMessageRecipients] = useState<BulkRecipient[]>([]);
  const [showBulkMessageDialog, setShowBulkMessageDialog] = useState(false);
  const [showDashboard, setShowDashboard] = useState(() => !!sessionStorage.getItem(sellerKey) && !initialPhoneDigits);

  const [showTransferDialog, setShowTransferDialog] = useState(false);
  const [showSendTemplate, setShowSendTemplate] = useState(false);
  const [showWaitlistDialog, setShowWaitlistDialog] = useState(false);
  const [showSupportPanel, setShowSupportPanel] = useState(false);
  const [centralLinkTool, setCentralLinkTool] = useState<{ type: "troca" | "devolucao"; saleId?: string } | null>(null);
  const auxiliaryToolOpen = showCheckout || showPix || showBoleto || showReverse || showCatalog || showWaitlistDialog || showExportDialog || showSupportPanel || !!centralLinkTool;
  const sideToolOpen = auxiliaryToolOpen || showOrdersModal;
  const [multiInstanceFilter, setMultiInstanceFilter] = useState<string[]>([]);

  // Espera de produtos: clientes aguardando reposição de uma variação específica.
  const waitlist = useProductWaitlist();

  const resetSideTools = useCallback(() => {
    setShowCheckout(false);
    setShowPix(false);
    setShowBoleto(false);
    setShowReverse(false);
    setShowCatalog(false);
    setShowWaitlistDialog(false);
    setShowExportDialog(false);
    setShowSupportPanel(false);
    setCentralLinkTool(null);
  }, []);

  // Voltar ao chat = ferramentas fechadas e ficha completa como painel padrão.
  // No celular a ficha cobre o chat inteiro, então "Voltar ao chat" precisa fechá-la.
  const closeSideTools = useCallback(() => {
    resetSideTools();
    const isMobile = typeof window !== "undefined" && window.innerWidth < 768;
    setShowOrdersModal(!isMobile);
  }, [resetSideTools]);

  const openSideTool = useCallback((tool: "checkout" | "pix" | "boleto" | "reverse" | "catalog" | "waitlist" | "export" | "support" | "customer") => {
    resetSideTools();
    setShowOrdersModal(tool === "customer");
    if (tool === "checkout") setShowCheckout(true);
    if (tool === "pix") setShowPix(true);
    if (tool === "boleto") setShowBoleto(true);
    if (tool === "reverse") setShowReverse(true);
    if (tool === "catalog") setShowCatalog(true);
    if (tool === "waitlist") setShowWaitlistDialog(true);
    if (tool === "export") setShowExportDialog(true);
    if (tool === "support") setShowSupportPanel(true);
  }, [resetSideTools]);

  const openCentralLink = useCallback((type: "troca" | "devolucao", saleId?: string) => {
    resetSideTools();
    setShowOrdersModal(false);
    setCentralLinkTool({ type, saleId });
  }, [resetSideTools]);


  useEffect(() => {
    if (!selectedConvKey) {
      setShowOrdersModal(false);
      return;
    }
    closeSideTools();
  }, [selectedConvKey, closeSideTools]);

  // Live filter (pedidos da Live / eventos)
  const [liveFilterActive, setLiveFilterActive] = useState(false);
  const [liveStageMap, setLiveStageMap] = useState<Record<string, { stageTitle: string; eventName?: string; orderId: string; eventId: string; createdAt?: string; isPaid?: boolean }>>({});
  // Live ghost rows: live orders that don't have an existing conversation yet
  const [liveGhostRows, setLiveGhostRows] = useState<Array<{ phone: string; name?: string; stageTitle: string; eventName?: string; orderId: string; eventId: string; createdAt?: string; isPaid?: boolean; updatedAt: string; whatsapp_number_id?: string | null }>>([]);

  // Conversation enrichment (finished/archived/etc.) — declared early so the
  // live ghost-row memo below can exclude finalized/archived phones.
  const { enrichConversations, finishConversation, finishConversationsBulk, reopenConversation, archiveConversation, unarchiveConversation, finishedPhones, finishedAtByPhone, archivedPhones, awaitingPaymentPhones, resolveAiTransfer, ensureFinished } = useConversationEnrichment();

  // Mover para outra linha. Se a conversa estava Finalizada, reabre primeiro
  // (para todas as atendentes) — senão a marcação manual seria ignorada.
  const moveConversationLane = useCallback(async (phone: string, numberId: string | null | undefined, lane: ManualChatLane) => {
    const wasFinished = Boolean(getFinishedAtFor(finishedAtByPhone, phone, numberId));
    if (wasFinished) {
      try {
        await reopenConversation(phone, numberId ?? null);
        setConversations(prev => prev.map(c => (laneAutoKey(c.phone) === laneAutoKey(phone) && (c.whatsapp_number_id ?? null) === (numberId ?? null)) ? { ...c, isFinished: false } : c));
      } catch (e) {
        console.warn("[moveConversationLane] reopen failed", e);
        toast.error("Não foi possível reabrir a conversa finalizada");
        return;
      }
    }
    await laneMarks.setLane(phone, numberId, lane);
    toast.success(`Movida para ${CHAT_LANE_META[lane].title}`);
  }, [laneMarks, finishedAtByPhone, reopenConversation]);



  const liveRefreshRef = useRef<() => void>(() => {});
  usePdvStoreEvents(storeId, "live_changed", () => liveRefreshRef.current());
  // Same projection and ordering; only the 60s timer is replaced by private per-store events.
  useEffect(() => {
    let cancelled = false;
    const loadLive = async () => {
      try {
        const { STAGES } = await import("@/types/order");
        const stageMap = Object.fromEntries(STAGES.map(s => [s.id, s.title]));

        const { data: events } = await supabase
          .from("events")
          .select("id, name, is_active, default_store_id, channel, whatsapp_number_id")
          .eq("is_active", true);

        // Restrict live orders to the WhatsApp instances this POS actually has access to,
        // so the "Pedidos da Live" badge matches the conversations that are visible here.
        const { data: storeNums } = await supabase
          .from("pos_store_whatsapp_numbers")
          .select("whatsapp_number_id")
          .eq("store_id", storeId);
        const accessibleNumberIds = new Set(
          (storeNums || []).map((r: any) => r.whatsapp_number_id).filter(Boolean)
        );
        const noInstanceRestriction = accessibleNumberIds.size === 0;

        const eventList = (events || []).filter((e: any) => {
          // Virtual/unscoped stores (no assigned instances) keep seeing everything.
          if (noInstanceRestriction) return true;
          // Events explicitly tied to this store stay visible.
          if (e.default_store_id === storeId) return true;
          // Otherwise only events whose instance is accessible to this POS.
          if (e.whatsapp_number_id) return accessibleNumberIds.has(e.whatsapp_number_id);
          return false;
        });
        if (eventList.length === 0) { if (!cancelled) { setLiveStageMap({}); setLiveGhostRows([]); } return; }
        const eventIds = eventList.map((e: any) => e.id);
        const eventNameById = Object.fromEntries(eventList.map((e: any) => [e.id, e.name]));
        const eventWnById: Record<string, string | null> = Object.fromEntries(eventList.map((e: any) => [e.id, e.whatsapp_number_id]));

        const { data: orders } = await supabase
          .from("orders")
          .select("id, event_id, stage, is_paid, created_at, updated_at, customer:customers(instagram_handle, whatsapp)")
          .in("event_id", eventIds)
          .order("created_at", { ascending: false })
          .limit(1000);

        const map: Record<string, { stageTitle: string; eventName?: string; orderId: string; eventId: string; createdAt?: string; isPaid?: boolean }> = {};
        const ghosts: Array<{ phone: string; name?: string; stageTitle: string; eventName?: string; orderId: string; eventId: string; createdAt?: string; isPaid?: boolean; updatedAt: string; whatsapp_number_id?: string | null }> = [];

        // Group all orders per phone (last-8 key). orders are newest-first by created_at.
        const byKey: Record<string, any[]> = {};
        for (const o of (orders || []) as any[]) {
          const ph = o.customer?.whatsapp;
          if (!ph) continue;
          const digits = String(ph).replace(/\D/g, "");
          if (digits.length < 8) continue;
          (byKey[digits.slice(-8)] ||= []).push({ ...o, _digits: digits });
        }
        for (const list of Object.values(byKey)) {
          // Show the order the conversation is actually about: the NEWEST UNPAID order
          // (what Livete is chasing) wins; otherwise fall back to the newest order.
          const o = list.find((x) => !x.is_paid) || list[0];
          const entry = {
            stageTitle: stageMap[o.stage] || o.stage || "Live",
            eventName: eventNameById[o.event_id],
            orderId: o.id,
            eventId: o.event_id,
            createdAt: o.created_at,
            isPaid: !!o.is_paid,
          };
          map[o._digits.slice(-8)] = entry;
          const normalized = o._digits.startsWith("55") ? o._digits : `55${o._digits}`;
          ghosts.push({
            phone: normalized,
            name: o.customer?.instagram_handle,
            ...entry,
            updatedAt: o.updated_at,
            whatsapp_number_id: eventWnById[o.event_id] || null,
          });
        }
        if (!cancelled) { setLiveStageMap(current => JSON.stringify(current) === JSON.stringify(map) ? current : map); setLiveGhostRows(current => JSON.stringify(current) === JSON.stringify(ghosts) ? current : ghosts); }
      } catch (e) {
        console.error("loadLive error", e);
      }
    };
    let running = false;
    let again = false;
    const refresh = async () => {
      if (running) { again = true; return; }
      running = true;
      do { again = false; await loadLive(); } while (again && !cancelled && !document.hidden);
      running = false;
    };
    liveRefreshRef.current = () => void refresh();
    void refresh();
    return () => { cancelled = true; liveRefreshRef.current = () => {}; };
  }, [storeId]);

  // Helpers consumed by ConversationList
  const livePhoneKey = (p: string) => String(p || "").replace(/\D/g, "").slice(-8);
  const isLiveCustomer = useCallback((phone: string) => !!liveStageMap[livePhoneKey(phone)], [liveStageMap]);
  const liveStageByPhone = useMemo(() => {
    const out: Record<string, { stageTitle: string; eventName?: string; orderId: string; eventId: string; createdAt?: string; isPaid?: boolean }> = {};
    for (const c of conversations) {
      const k = livePhoneKey(c.phone);
      if (liveStageMap[k]) out[c.phone] = liveStageMap[k];
    }
    for (const g of liveGhostRows) {
      const k = livePhoneKey(g.phone);
      if (liveStageMap[k] && !out[g.phone]) out[g.phone] = liveStageMap[k];
    }
    return out;
  }, [conversations, liveStageMap, liveGhostRows]);

  // Ghost rows não passam pelo enrichConversations, então resolvemos o status
  // de "finalizada" desses telefones sob demanda (lote + cache compartilhado).
  useEffect(() => {
    if (liveGhostRows.length) ensureFinished(liveGhostRows.map(g => g.phone));
  }, [liveGhostRows, ensureFinished]);

  // Ghost conversations: live orders whose phones aren't in real conversations.
  // Injected only when liveFilterActive so they don't pollute other tabs.
  const ghostConversations = useMemo<Conversation[]>(() => {

    if (!liveFilterActive) return [];
    const existingKeys = new Set(conversations.map(c => livePhoneKey(c.phone)));
    return liveGhostRows
      .filter(g => !existingKeys.has(livePhoneKey(g.phone)))
      // A finalized/archived conversation must NEVER reappear as a live ghost row,
      // even when its real conversation is filtered out of this store's list.
      .filter(g => !finishedPhones.has(livePhoneKey(g.phone)))
      .filter(g => !archivedPhones.has(g.phone))
      .map(g => ({
        phone: g.phone,
        lastMessage: `📦 ${g.stageTitle}${g.eventName ? ` · ${g.eventName}` : ''} — sem conversa ainda`,
        lastMessageAt: new Date(g.updatedAt),
        unreadCount: 0,
        customerName: g.name,
        isGroup: false,
        hasUnansweredMessage: false,
        whatsapp_number_id: g.whatsapp_number_id ?? null,
        conversationStatus: 'not_started' as const,
        conversationKey: `ghost:${g.phone}`,
      }));
  }, [liveFilterActive, liveGhostRows, conversations, finishedPhones, archivedPhones]);

  const mergedConversations = useMemo<Conversation[]>(
    () => {
      const merged = ghostConversations.length ? [...ghostConversations, ...conversations] : conversations;
      // Always keep the list strictly chronological (most recent first), even when
      // live ghost rows are injected on top of real conversations.
      return [...merged].sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
    },
    [ghostConversations, conversations]
  );

  // Marca conversas cujo cliente está aguardando reposição de produto, para
  // movê-las à aba "Espera Produtos" e removê-las das métricas de atendimento aberto.
  const waitSuffixes = waitlist.waitingSuffixes;
  const flagWait = useCallback(
    (list: Conversation[]) =>
      waitSuffixes.size === 0
        ? list
        : list.map((c) =>
            waitSuffixes.has(String(c.phone || "").replace(/\D/g, "").slice(-8))
              ? { ...c, isAwaitingProduct: true }
              : c,
          ),
    [waitSuffixes],
  );
  const mergedConversationsFlagged = useMemo(
    () => flagWait(mergedConversations),
    [mergedConversations, flagWait],
  );
  const conversationsFlagged = useMemo(
    () => flagWait(conversations),
    [conversations, flagWait],
  );


  // Badge count must match what the "Pedidos da Live" filter actually shows:
  // exclude finalized/archived conversations so finishing chats lowers the number.
  const liveCount = useMemo(() => {
    const counted = new Set<string>();
    for (const c of conversations) {
      const k = livePhoneKey(c.phone);
      if (!liveStageMap[k]) continue;
      if (finishedPhones.has(k)) continue;
      if (archivedPhones.has(c.phone)) continue;
      counted.add(k);
    }
    for (const g of liveGhostRows) {
      const k = livePhoneKey(g.phone);
      if (!liveStageMap[k]) continue;
      if (counted.has(k)) continue;
      if (finishedPhones.has(k)) continue;
      if (archivedPhones.has(g.phone)) continue;
      counted.add(k);
    }
    return counted.size;
  }, [conversations, liveStageMap, liveGhostRows, finishedPhones, archivedPhones]);

  // Quote/reply
  const [quotedMessage, setQuotedMessage] = useState<QuotedMessageData | null>(null);

  // Store-specific WhatsApp number IDs
  const [storeNumberIds, setStoreNumberIds] = useState<string[]>([]);
  const [selectedSendNumberId, setSelectedSendNumberId] = useState<string | null>(null);

  const { numbers: metaNumbers, fetchNumbers } = useWhatsAppNumberStore();
  const { hasActiveSupport, supportCount } = useSupportPhones();
  const { isAdmin, viewAsUserId, setViewAsUserId, getAssignedTo, getAssignedName, assignConversation } = useConversationAssignments();

  // Stable per-seller identity for conversation ownership/visibility.
  //  - Prefer the seller's linked auth user id (when cadastrada).
  //  - Fall back to the seller's own id (pos_sellers.id) — always present after the gate —
  //    so vendedoras SEM linked_user_id (ex.: Valéria, Viviane) também têm uma identidade
  //    própria e estável entre aparelhos, em vez de caírem na conta logada do device
  //    (o que misturava/escondia conversas entre vendedoras).
  const sellerViewerId = sellerLinkedUserId || selectedSellerId || null;

  // Auto-attribute a conversation to whoever is sending (first interaction wins).
  // Recebe a conversa-ALVO explicitamente (capturada no início do envio), e não a
  // "selecionada agora" — assim um envio concluído após trocar de chat atribui o chat certo.
  const autoAssignConversation = useCallback((phone: string, whatsappNumberId: string | null) => {
    const userId = sellerViewerId || currentUserId;
    if (!userId) return;
    assignConversation({
      phone,
      whatsappNumberId,
      userId,
      name: selectedSellerName || null,
      onlyIfUnassigned: true,
    });
  }, [sellerViewerId, currentUserId, selectedSellerName, assignConversation]);

  // ── Notificações de PIX/checkout pendente (abas estilo navegador) ──────────
  const pixInit = usePixNotificationStore((s) => s.init);
  const pixSetActivePhone = usePixNotificationStore((s) => s.setActivePhone);
  const pixOpenRequest = usePixNotificationStore((s) => s.openRequest);
  const pixClearOpenRequest = usePixNotificationStore((s) => s.clearOpenRequest);

  // Inicializa/escopa as abas de pagamento para a LOJA atual deste módulo.
  useEffect(() => {
    pixInit(storeId);
  }, [storeId, pixInit]);

  // Informa ao store qual conversa está aberta (pra decidir piscar x abrir modal).
  useEffect(() => {
    pixSetActivePhone(selectedPhone);
  }, [selectedPhone, pixSetActivePhone]);

  // Quando uma aba é clicada, abre a conversa correspondente.
  useEffect(() => {
    if (!pixOpenRequest) return;
    // Sai do dashboard / chat de equipe para que o chat realmente apareça.
    setShowDashboard(false);
    setTeamChatActive(false);
    handleSelectConversation(pixOpenRequest.phone, pixOpenRequest.numberId);
    pixClearOpenRequest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixOpenRequest]);

  // Alerta "na agência agora": "Atender agora" abre a conversa já na tela de Reversa.
  const agencyOpenRequest = useAgencyAlertStore((s) => s.openRequest);
  const agencyClearOpenRequest = useAgencyAlertStore((s) => s.clearOpenRequest);
  useEffect(() => {
    if (!agencyOpenRequest) return;
    setShowDashboard(false);
    setTeamChatActive(false);
    void handleSelectConversation(agencyOpenRequest.phone, agencyOpenRequest.numberId);
    agencyClearOpenRequest();
    // Depois que a conversa abre (a troca de conversa fecha as ferramentas laterais).
    window.setTimeout(() => openSideTool("reverse"), 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyOpenRequest]);




  // CRM phone lookup for conversation names
  const conversationPhones = useMemo(() => conversations.map(c => c.phone), [conversations]);
  const { crmMap, deleteWhatsApp } = useCrmPhoneLookup(conversationPhones);
  const { cashbackMap } = useCashbackLookup(conversationPhones);

  useEffect(() => { fetchNumbers(); }, [fetchNumbers]);

  // Load store-specific WhatsApp numbers
  const [storeNumbersLoaded, setStoreNumbersLoaded] = useState(false);
  useEffect(() => {
    setStoreNumbersLoaded(false);
    const loadStoreNumbers = async () => {
      const { data } = await supabase
        .from('pos_store_whatsapp_numbers')
        .select('whatsapp_number_id')
        .eq('store_id', storeId);
      setStoreNumberIds((data || []).map((d: any) => d.whatsapp_number_id));
      setStoreNumbersLoaded(true);
    };
    loadStoreNumbers();
  }, [storeId]);

  // Reset seller when storeId changes
  useEffect(() => {
    const savedId = sessionStorage.getItem(`pos_whatsapp_seller_id_${storeId}`);
    const savedName = sessionStorage.getItem(`pos_whatsapp_seller_name_${storeId}`);
    const savedLinked = sessionStorage.getItem(`pos_whatsapp_seller_linked_${storeId}`);
    setSelectedSellerId(savedId);
    setSelectedSellerName(savedName);
    setSellerLinkedUserId(savedLinked);
    setShowSellerGate(!savedId);
    setShowDashboard(!!savedId);
  }, [storeId]);

  // Lembra a vendedora sempre que estiver ativa (inclusive já persistida na
  // sessão). O popup só aparece se houver tarefas pendentes. Sem limite diário.
  useEffect(() => {
    if (!selectedSellerId) return;
    setShowTaskPopup(true);
  }, [selectedSellerId]);


  // Numbers assigned to this store
  const storeNumbers = useMemo(() => {
    if (storeNumberIds.length === 0) return metaNumbers;
    return metaNumbers.filter(n => storeNumberIds.includes(n.id));
  }, [metaNumbers, storeNumberIds]);

  // Map whatsapp_number_id -> @username das contas de Instagram (para rotular
  // cada DM com a conta correta no chat). Usa o store completo, pois contas de
  // IG não ficam atreladas às instâncias de WhatsApp da loja.
  const igUsernameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of metaNumbers) {
      if (n.provider === 'instagram' && n.instagram_username) {
        map[n.id] = n.instagram_username;
      }
    }
    return map;
  }, [metaNumbers]);

  // Resolve the instance this conversation already belongs to. Prefer the id set
  // on selection, but fall back to the instance stamped on the loaded messages so
  // a conversation with history NEVER shows the "choose instance" selector — it's
  // locked to whichever instance first/last talked to this contact.
  const messageBoundNumberId = useMemo<string | null>(() => {
    if (selectedConvNumberId) return selectedConvNumberId;
    for (let i = messages.length - 1; i >= 0; i--) {
      const id = (messages[i] as any)?.whatsapp_number_id;
      if (id) return id;
    }
    return null;
  }, [selectedConvNumberId, messages]);

  const conversationBoundNumber = useMemo(
    () => messageBoundNumberId ? metaNumbers.find((number) => number.id === messageBoundNumberId) ?? null : null,
    [metaNumbers, messageBoundNumberId]
  );

  const selectedSendNumber = useMemo(
    () => conversationBoundNumber ?? storeNumbers.find((number) => number.id === selectedSendNumberId) ?? null,
    [conversationBoundNumber, storeNumbers, selectedSendNumberId]
  );

  useEffect(() => {
    const isSocialConversation = selectedConvChannel === "instagram" || selectedConvChannel === "messenger";

    if (isSocialConversation) {
      if (selectedSendNumberId !== null) setSelectedSendNumberId(null);
      if (sendVia !== "meta") setSendVia("meta");
      return;
    }

    if (selectedConvNumberId) {
      const matchedNumber = metaNumbers.find((number) => number.id === selectedConvNumberId);
      if (matchedNumber && sendVia !== (matchedNumber.provider === "meta" ? "meta" : "zapi")) {
        setSendVia(matchedNumber.provider === "meta" ? "meta" : "zapi");
      }
      return;
    }

    if (storeNumbers.length === 0) {
      setSelectedSendNumberId(null);
      return;
    }

    if (selectedSendNumberId && storeNumbers.some((number) => number.id === selectedSendNumberId)) {
      return;
    }

    if (storeNumbers.length > 1) {
      setSelectedSendNumberId(null);
      return;
    }

    const fallbackNumber = storeNumbers.find((number) => number.provider === sendVia) ?? storeNumbers[0] ?? null;
    setSelectedSendNumberId(fallbackNumber?.id ?? null);
    if (fallbackNumber) {
      setSendVia(fallbackNumber.provider === "meta" ? "meta" : "zapi");
    }
  }, [metaNumbers, storeNumbers, selectedConvNumberId, selectedSendNumberId, sendVia, selectedConvChannel]);

  useEffect(() => {
    if (!selectedPhone) {
      setSelectedConvChannel(null);
    }
  }, [selectedPhone]);

  // Mantém a referência síncrona da conversa aberta alinhada ao estado
  // (cobre fechamentos via setSelectedPhone(null), troca de instância no modal etc.).
  useEffect(() => {
    activeConvRef.current = { phone: selectedPhone, numberId: selectedConvNumberId ?? null };
  }, [selectedPhone, selectedConvNumberId]);

  // Load chat contacts (apenas dos telefones visíveis) + photos + group names
  useEffect(() => {
    if (conversations.length === 0) return;
    let alive = true;
    const load = async () => {
      const phones = conversations.map(c => c.phone).filter(Boolean);
      const [{ rows }, groupsRes] = await Promise.all([
        resolveChatContacts(phones),
        supabase.from("whatsapp_groups").select("group_id, name"),
      ]);
      if (!alive) return;
      const data = rows;
      if (data) {
        const nameMap: Record<string, string> = {};
        const photoMap: Record<string, string> = {};
        const tagsMap: Record<string, string[]> = {};
        const phonesWithoutPhotos: string[] = [];
        for (const c of data as any[]) {
          if (c.custom_name) nameMap[c.phone] = c.custom_name;
          else if (c.display_name) nameMap[c.phone] = c.display_name;
          if (c.profile_pic_url) photoMap[c.phone] = c.profile_pic_url;
          else phonesWithoutPhotos.push(c.phone);
          if (c.tags && Array.isArray(c.tags) && c.tags.length > 0) tagsMap[c.phone] = c.tags;
        }
        // Nome de grupo: o `chat_contacts.display_name` é atualizado a CADA mensagem
        // recebida com o nome real do grupo, então ele é a fonte mais fresca.
        // A tabela `whatsapp_groups` (sincronizada de tempos em tempos) serve
        // apenas de reserva para grupos que ainda não têm nome resolvido.
        if (groupsRes.data) {
          for (const g of groupsRes.data as any[]) {
            if (g.group_id && g.name && !nameMap[g.group_id]) {
              nameMap[g.group_id] = g.name;
            }
          }
        }
        setChatContacts(prev => ({ ...prev, ...nameMap }));
        setContactPhotos(prev => ({ ...prev, ...photoMap }));
        setContactTagsMap(prev => ({ ...prev, ...tagsMap }));

        // Fetch missing profile pics from Z-API (batch of 20)
        if (phonesWithoutPhotos.length > 0) {
          try {
            const zapiNum = metaNumbers.find(n => n.provider === 'zapi');
            if (!zapiNum?.id) return;
            const resp = await supabase.functions.invoke("zapi-profile-picture", {
              body: { phones: phonesWithoutPhotos.slice(0, 20), whatsapp_number_id: zapiNum?.id },
            });
            if (resp.data?.photos) {
              const validPhotos: Record<string, string> = {};
              for (const [phone, url] of Object.entries(resp.data.photos)) {
                if (url && url !== 'null' && typeof url === 'string' && url.startsWith('http')) {
                  validPhotos[phone] = url;
                }
              }
              if (Object.keys(validPhotos).length > 0) {
                setContactPhotos(prev => ({ ...prev, ...validPhotos }));
              }
            }
          } catch (e) {
            console.error("Error fetching profile pics:", e);
          }
        }
      }
    };
    load();
    return () => { alive = false; };
  }, [metaNumbers, conversations]);

  // Fetch profile pics for conversation phones not yet in chat_contacts
  const fetchedPhonesRef = useMemo(() => new Set<string>(), []);
  useEffect(() => {
    if (conversations.length === 0) return;
    const missingPhones = conversations
      .filter(c => !c.isGroup && !contactPhotos[c.phone] && !fetchedPhonesRef.has(c.phone))
      .map(c => c.phone)
      .slice(0, 20);
    const zapiNum2 = metaNumbers.find(n => n.provider === 'zapi');
    if (missingPhones.length === 0 || !zapiNum2?.id) return;
    missingPhones.forEach(p => fetchedPhonesRef.add(p));
    supabase.functions.invoke("zapi-profile-picture", {
      body: { phones: missingPhones, whatsapp_number_id: zapiNum2?.id },
    }).then(resp => {
      if (resp.data?.photos) {
        const validPhotos: Record<string, string> = {};
        for (const [phone, url] of Object.entries(resp.data.photos)) {
          if (url && url !== 'null' && typeof url === 'string' && (url as string).startsWith('http')) {
            validPhotos[phone] = url as string;
          }
        }
        if (Object.keys(validPhotos).length > 0) {
          setContactPhotos(prev => ({ ...prev, ...validPhotos }));
        }
      }
    }).catch(e => console.error("Error fetching conversation pics:", e));
  }, [conversations, contactPhotos, metaNumbers]);

  // Load CRM data when phone is selected
  const selectedContactName = selectedPhone ? (chatContacts[selectedPhone] || null) : null;
  const selectedContactPhoto = selectedPhone ? (contactPhotos[selectedPhone] || null) : null;
  useEffect(() => {
    if (!selectedPhone) {
      setCrmData(null);
      setShowCrmPanel(false);
      return;
    }
    // Conversa do Instagram ligada a um cliente: usa o WhatsApp do cadastro.
    const lookupPhone = (isInstagramConvKey(selectedPhone) && igLinkPhone) ? igLinkPhone : selectedPhone;

    const loadCrmData = async () => {
      const cleanPhone = lookupPhone.replace(/\D/g, '');
      const suffix = cleanPhone.slice(-8);
      
      // Search customers, pos_customers, zoppy_customers, campaign_leads and PDV/live sales
      const [customerRes, expRes, posRes, zoppyRes, leadRes, posSalesRes] = await Promise.all([
        supabase
          .from("customers")
          .select("id, instagram_handle, tags, whatsapp")
          .or(`whatsapp.ilike.%${suffix}%`)
          .limit(1)
          .maybeSingle(),
        supabase
          .from("expedition_orders")
          .select("id, shopify_order_name, expedition_status, freight_tracking_code, total_price, shopify_created_at, customer_cpf, shipping_address")
          .or(`customer_phone.ilike.%${suffix}%`)
          .order("shopify_created_at", { ascending: false })
          .limit(5),
        supabase
          .from("pos_customers")
          .select("id, name, whatsapp, email, cpf, address, address_number, neighborhood, city, state, cep, complement")
          .or(`whatsapp.ilike.%${suffix}%`)
          .limit(1)
          .maybeSingle(),
        supabase
          .from("crm_customers_v")
          .select("id, first_name, last_name, phone, email")
          // Igualdade no sufixo indexado (phone_suffix8) em vez de ilike '%...%'
          // — evita seq scan na tabela de ~177k clientes unificados.
          .eq("phone_suffix8", suffix)
          .limit(1)
          .maybeSingle(),
        supabase
          .from("campaign_leads")
          .select("id, name, phone, email, campaign_id")
          .or(`phone.ilike.%${suffix}%`)
          .limit(1)
          .maybeSingle(),
        // Vendas do PDV / Live / Online registradas em pos_sales (independe do Tiny)
        supabase
          .from("pos_sales")
          .select("id, sale_type, status, total, tracking_code, tiny_order_number, nfce_number, invoice_number, customer_cpf, created_at, store_id, paid_at, shipped_at, mercadopago_payment_id")
          .eq("phone_suffix8", suffix)
          .order("created_at", { ascending: false })
          .limit(20),
      ]);

      const customer = customerRes.data;
      const expOrders = expRes.data;
      const posCustomer = posRes.data as any;
      const zoppyCustomer = zoppyRes.data as any;
      const lead = leadRes.data;
      const posSales = (posSalesRes.data || []) as any[];

      if (!customer && (!expOrders || expOrders.length === 0) && !posCustomer && !zoppyCustomer && !lead && posSales.length === 0) {
        setCrmData(null);
        return;
      }

      // Determine best name with priority
      const resolvedName = chatContacts[selectedPhone]
        || posCustomer?.name
        || (zoppyCustomer ? `${zoppyCustomer.first_name || ''} ${zoppyCustomer.last_name || ''}`.trim() : null)
        || lead?.name
        || customer?.instagram_handle;

      // CPF: prioriza cadastro do PDV, depois vendas do PDV/live, depois pedidos de expedição
      const resolvedCpf = posCustomer?.cpf
        || posSales.find((s) => s.customer_cpf)?.customer_cpf
        || (expOrders || []).find((o: any) => o.customer_cpf)?.customer_cpf
        || undefined;

      // Endereço montado a partir do cadastro do PDV ou do shipping_address de um pedido
      let resolvedAddress: string | undefined;
      if (posCustomer?.address) {
        resolvedAddress = [
          posCustomer.address,
          posCustomer.address_number,
          posCustomer.complement,
          posCustomer.neighborhood,
          posCustomer.city && posCustomer.state ? `${posCustomer.city}/${posCustomer.state}` : posCustomer.city || posCustomer.state,
          posCustomer.cep,
        ].filter(Boolean).join(', ');
      } else {
        const ship = (expOrders || []).find((o: any) => o.shipping_address)?.shipping_address as any;
        if (ship && typeof ship === 'object') {
          resolvedAddress = [
            ship.address1 || ship.street || ship.logradouro,
            ship.number || ship.numero,
            ship.complement || ship.complemento,
            ship.neighborhood || ship.bairro,
            (ship.city || ship.cidade) && (ship.province_code || ship.state || ship.uf)
              ? `${ship.city || ship.cidade}/${ship.province_code || ship.state || ship.uf}`
              : ship.city || ship.cidade,
            ship.zip || ship.cep,
          ].filter(Boolean).join(', ') || undefined;
        }
      }

      const resolvedEmail = posCustomer?.email || zoppyCustomer?.email || lead?.email || undefined;

      // Pedidos de expedição (site/envios) — sempre canal Online
      const expeditionOrders = (expOrders || []).map((o: any) => ({
        id: o.id,
        orderName: o.shopify_order_name || undefined,
        status: o.expedition_status,
        trackingCode: o.freight_tracking_code || undefined,
        totalPrice: o.total_price || undefined,
        createdAt: o.shopify_created_at || undefined,
        storeName: "Site (Online)",
        channelLabel: "Site",
        modality: "Online" as const,
        kind: "expedition" as const,
        items: [] as { name: string; variant?: string; size?: string; quantity?: number }[],
      }));

      // Nomes das lojas + itens das vendas do PDV
      const saleIds = posSales.map((s) => s.id);
      const storeIds = Array.from(new Set(posSales.map((s) => s.store_id).filter(Boolean)));
      const [storesRes, itemsRes, mpPayments] = await Promise.all([
        storeIds.length
          ? supabase.from("pos_stores").select("id, name").in("id", storeIds)
          : Promise.resolve({ data: [] as any[] }),
        saleIds.length
          ? supabase
              .from("pos_sale_items")
              .select("id, sale_id, product_name, variant_name, size, quantity")
              .in("sale_id", saleIds)
          : Promise.resolve({ data: [] as any[] }),
        loadMpSalePayments(supabase, posSales),
      ]);
      const storeNameById = new Map<string, string>(
        (storesRes.data || []).map((st: any) => [st.id, st.name]),
      );
      const itemsBySale = new Map<string, { id?: string; name: string; variant?: string; size?: string; quantity?: number }[]>();
      for (const it of (itemsRes.data || []) as any[]) {
        const arr = itemsBySale.get(it.sale_id) || [];
        arr.push({
          id: it.id,
          name: it.product_name || "Produto",
          variant: it.variant_name || undefined,
          size: it.size || undefined,
          quantity: it.quantity || undefined,
        });
        itemsBySale.set(it.sale_id, arr);
      }

      // Vendas registradas no PDV (PDV / Live / Online)
      const saleTypeLabels: Record<string, string> = { live: "Live", pos: "PDV", online: "Online" };
      const posOrders = posSales.map((s) => {
        const ref = s.tiny_order_number || s.nfce_number || s.invoice_number;
        const typeLabel = saleTypeLabels[s.sale_type] || (s.sale_type ? String(s.sale_type) : "Venda");
        // PDV = venda presencial na loja; Live e Online = canais online
        const modality: "Presencial" | "Online" = s.sale_type === "pos" ? "Presencial" : "Online";
        return {
          id: s.id,
          orderName: ref ? `${typeLabel} #${ref}` : typeLabel,
          status: s.status,
          trackingCode: s.tracking_code || undefined,
          totalPrice: s.total != null ? Number(s.total) : undefined,
          createdAt: s.created_at || undefined,
          storeName: (s.store_id && storeNameById.get(s.store_id)) || undefined,
          channelLabel: typeLabel,
          modality,
          kind: "pos_sale" as const,
          hasMpPayment: !!mpPayments.get(s.id)?.paymentId,
          mpPaymentError: mpPayments.get(s.id)?.error ?? undefined,
          paymentState: getSalePaymentState(s),
          shipped: !!s.shipped_at || ["shipped", "delivered"].includes(String(s.status || "")),
          items: itemsBySale.get(s.id) || [],
        };
      });

      // Junta tudo e ordena por data (mais recente primeiro)
      const allOrders = [...posOrders, ...expeditionOrders].sort((a, b) => {
        const da = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const db = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return db - da;
      });

      // Cashback disponível (cupons ativos: não usados e dentro da validade)
      let resolvedCashback: CrmCustomerData["cashback"] | undefined;
      const { data: cbRows } = await supabase.rpc("lookup_cashback_by_phones" as any, {
        p_phones: [lookupPhone],
      });
      const cbRow = (cbRows || [])[0] as any;
      if (cbRow && Number(cbRow.total_available) > 0) {
        resolvedCashback = {
          totalAvailable: Number(cbRow.total_available) || 0,
          count: Number(cbRow.cashback_count) || 0,
          couponCode: cbRow.coupon_code,
          amount: Number(cbRow.cashback_amount) || 0,
          minPurchase: Number(cbRow.min_purchase) || 0,
          generatedAt: cbRow.generated_at,
          expiresAt: cbRow.expires_at,
        };
      }

      setCrmData({
        name: resolvedName || undefined,
        instagram: customer?.instagram_handle,
        tags: customer?.tags || [],
        profilePicUrl: contactPhotos[selectedPhone],
        cpf: resolvedCpf,
        address: resolvedAddress,
        email: resolvedEmail,
        unifiedId: zoppyCustomer?.id || undefined,
        cashback: resolvedCashback,
        orders: allOrders,
      });
      setShowCrmPanel(true);
    };


    loadCrmData();
    // Depende só do nome/foto DESTA conversa (texto), não dos mapas inteiros —
    // antes cada atualização da lista refazia as 6+ consultas da ficha.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPhone, selectedContactName, selectedContactPhoto, igLinkPhone]);

  // Helper to map RPC rows to Conversation objects (same pattern as Chat page)
  const mapRowsToConvs = useMemo(() => (rows: any[]) => {
    const convs: Conversation[] = [];
    const phoneMessages = new Map<string, { direction: string }[]>();
    // GRUPOS: o mesmo grupo chega por várias instâncias (cada número nosso que
    // participa recebe uma parte). Isso criava várias linhas do mesmo grupo, cada
    // uma com pedaço da conversa. Aqui colapsamos em UMA só linha (a instância com
    // a mensagem mais recente) somando os não lidos — o chat já lê todas as instâncias.
    const collapsedRows = (() => {
      const isGroupRow = (r: any) =>
        r.is_group || String(r.phone || '').includes('@g.us') || String(r.phone || '').includes('-');
      const byGroup = new Map<string, any>();
      const out: any[] = [];
      for (const r of rows) {
        // Espelhos/arquivados (só com "mostrar espelhos") ficam como linhas próprias.
        if (!isGroupRow(r) || (r.group_state && r.group_state !== 'normal')) { out.push(r); continue; }
        const key = String(r.phone);
        const prev = byGroup.get(key);
        if (!prev) {
          byGroup.set(key, { ...r, unread_count: Number(r.unread_count) || 0 });
          continue;
        }
        const unread = (Number(prev.unread_count) || 0) + (Number(r.unread_count) || 0);
        const newer = new Date(r.last_message_at).getTime() > new Date(prev.last_message_at).getTime();
        byGroup.set(key, {
          ...(newer ? r : prev),
          unread_count: unread,
          has_outgoing: prev.has_outgoing || r.has_outgoing,
          has_incoming: prev.has_incoming || r.has_incoming,
        });
      }
      // Mensagem do grupo pode ter sido gravada por instância de fora da loja:
      // usa a cabeça mais recente e a soma de não lidos de TODAS as instâncias.
      const heads = groupHeadsRef.current;
      for (const [key, r] of byGroup) {
        const h = heads.get(key);
        if (!h) continue;
        const merged: any = { ...r, unread_count: Number(h.unread_count) || 0 };
        if (h.last_message_at && new Date(h.last_message_at).getTime() > new Date(r.last_message_at).getTime()) {
          merged.last_message = h.last_message;
          merged.last_message_at = h.last_message_at;
          merged.direction = h.last_direction;
          merged.sender_name = h.sender_name ?? r.sender_name;
        }
        byGroup.set(key, merged);
      }
      for (const r of byGroup.values()) out.push(r);
      return out;
    })();
    for (const row of collapsedRows) {
      const phone = row.phone;
      const rowNumberId = row.whatsapp_number_id || null;
      const convKey = `${phone}__${rowNumberId || 'none'}`;
      const isGroup = row.is_group || phone.includes('@g.us') || phone.includes('-');

      // Build minimal direction list for enrichment
      const msgs: { direction: string }[] = [{ direction: row.direction }];
      if (row.has_outgoing && row.direction === 'incoming') {
        msgs.push({ direction: 'outgoing' });
      }
      phoneMessages.set(convKey, msgs);

      const senderNameFromRPC = row.sender_name || null;
      // Para GRUPOS, nunca usar o nome do remetente (autor da última mensagem)
      // como nome do grupo. Usa apenas o nome real conhecido (chat_contacts) e,
      // se desconhecido, um rótulo neutro derivado do group_id — jamais nome de pessoa.
      const groupFallbackName = (() => {
        const digits = String(phone).replace(/\D/g, '');
        const suffix = digits.slice(-4);
        return suffix ? `Grupo ${suffix}` : 'Grupo';
      })();
      const customerName = isGroup
        ? (chatContacts[phone] || groupFallbackName)
        : (chatContacts[phone] || crmMap.get(phone)?.name || senderNameFromRPC);
      convs.push({
        phone,
        lastMessage: row.last_message,
        lastMessageAt: new Date(row.last_message_at),
        unreadCount: Number(row.unread_count),
        customerName,
        isGroup,
        hasUnansweredMessage: row.direction === 'incoming',
        whatsapp_number_id: rowNumberId,
        isDispatchOnly: row.is_dispatch_only || false,
        // Quando o RPC não informa, assumimos que houve mensagem do cliente
        // (nunca esconder uma conversa por falta de dado).
        hasIncoming: (row as any).has_incoming === false ? false : true,
        lastIsMassDispatch: (row as any).last_is_mass_dispatch === true,
        channel: (row as any).channel || null,
        groupState: (row as any).group_state || undefined,
      });
    }
    return { convs, phoneMessages };
  }, [chatContacts, crmMap]);

  // Coalescência das recargas: nunca há duas consultas da lista em paralelo.
  // Se algo pedir recarga enquanto uma está em andamento, ela é enfileirada e
  // executada UMA vez ao final (com os filtros mais recentes).
  const listLoadInFlightRef = useRef(false);
  const listReloadPendingRef = useRef(false);
  const listSyncRef = useRef<{ paramsKey: string; since: number | null; lastFullAt: number }>({ paramsKey: '', since: null, lastFullAt: 0 });
  // Linhas cruas da última consulta (resumo por telefone+instância).
  const [listRows, setListRows] = useState<{ regular: any[]; dispatch: any[]; hidden?: any[] } | null>(null);
  // Chats de grupo de instâncias não responsáveis (espelhos) e grupos arquivados.
  const [showGroupMirrors, setShowGroupMirrors] = useState(false);

  // Load conversations via RPC (summaries, not raw messages)
  useEffect(() => {
    // Espera as instâncias da loja: sem isso, a 1ª carga saía com "todas as
    // instâncias do sistema" (dezenas de milhares de linhas) e era descartada.
    if (!storeNumbersLoaded) return;
    if (listLoadInFlightRef.current) {
      listReloadPendingRef.current = true;
      return;
    }
    listLoadInFlightRef.current = true;
    const loadConversations = async () => {
      // Determine which number IDs to query (store-specific filtering)
      const needsDispatch = statusFilter === 'dispatch';

      // Atualização INCREMENTAL: mensagem nova / poll de segurança não baixa mais a
      // lista inteira (~2,5 MB) — só as conversas alteradas desde a última leitura.
      // Carga completa apenas ao trocar loja/filtro/espelhos ou a cada 10 min.
      const paramsKey = `${storeNumberIds.join(',')}|${statusFilter}|${showGroupMirrors}`;
      const sync = listSyncRef.current;
      const canIncremental = storeNumberIds.length > 0 && sync.paramsKey === paramsKey
        && sync.since !== null
        && (listFullResyncMsRef.current <= 0 || Date.now() - sync.lastFullAt < listFullResyncMsRef.current);
      if (canIncremental) {
        const startedAt = Date.now();
        const since = new Date(sync.since! - 2 * 60_000).toISOString();
        const calls = storeNumberIds.flatMap((id) => [
          (supabase.rpc as any)('get_conversations_since', { p_number_id: id, p_dispatch_only: false, p_since: since }),
          ...(needsDispatch ? [(supabase.rpc as any)('get_conversations_since', { p_number_id: id, p_dispatch_only: true, p_since: since })] : []),
        ]);
        const results = await Promise.all(calls);
        if (!results.some((r: any) => r?.error)) {
          const regularInc: any[] = []; const dispatchInc: any[] = [];
          results.forEach((r: any, i: number) => {
            const isDispatch = needsDispatch && i % 2 === 1;
            (isDispatch ? dispatchInc : regularInc).push(...((r.data || []) as any[]));
          });
          sync.since = startedAt;
          if (regularInc.length || dispatchInc.length) {
            setListRows((prev) => prev ? {
              ...prev,
              regular: mergeConversationRows(prev.regular, regularInc),
              dispatch: needsDispatch ? mergeConversationRows(prev.dispatch, dispatchInc) : prev.dispatch,
            } : prev);
          }
          return;
        }
        // erro no incremental: cai para a carga completa abaixo
      }
      const fullStartedAt = Date.now();

      // Fase 2 — UMA chamada por recarga (antes eram até 7):
      // `get_conversations_multi` recebe TODAS as instâncias da loja de uma vez e
      // lê a tabela-resumo `whatsapp_conversations` (1 linha por telefone+instância,
      // mantida por trigger) em vez de agregar ~90 mil mensagens. A busca é
      // paginada por trás dos panos, então o corte de 1000 linhas da API não
      // esconde mais conversas de instâncias com muito volume.
      //
      // Regras preservadas do comportamento anterior:
      //  - 1 instância na loja  → só ela (sem conversas "sem instância");
      //  - várias instâncias    → todas elas + conversas sem instância apenas se a
      //                           loja tiver provider zapi (legado);
      //  - nenhuma configurada  → todas as instâncias do sistema.
      const scope = storeNumberIds.length === 0
        ? { numberIds: null as string[] | null, includeUnassigned: true }
        : storeNumberIds.length === 1
          ? { numberIds: storeNumberIds, includeUnassigned: false }
          : { numberIds: storeNumberIds, includeUnassigned: storeNumbers.some(n => n.provider === 'zapi') };

      const [regular, dispatch, heads, hidden] = await Promise.all([
        fetchConversationRows({ ...scope, dispatchOnly: false }),
        needsDispatch ? fetchConversationRows({ ...scope, dispatchOnly: true }) : Promise.resolve({ rows: [], error: null }),
        // Cabeças dos grupos considerando TODAS as instâncias (~80 linhas).
        (supabase.rpc as any)('get_group_conversation_heads').then((r: any) => r, () => ({ data: null })),
        showGroupMirrors
          ? (supabase.rpc as any)('get_hidden_group_conversations', { p_number_ids: scope.numberIds, p_limit: 200 }).then((r: any) => r, () => ({ data: null }))
          : Promise.resolve({ data: [] }),
      ]);

      if (regular.error) { console.error('Error loading conversations:', regular.error); return; }
      const headMap = new Map<string, any>();
      for (const h of ((heads as any)?.data || []) as any[]) headMap.set(String(h.phone), h);
      groupHeadsRef.current = headMap;
      // Só guarda as linhas cruas; a derivação (nomes, CRM, filtros, enriquecimento)
      // acontece no effect abaixo SEM nova ida ao servidor.
      setListRows({ regular: regular.rows as any[], dispatch: dispatch.rows as any[], hidden: (((hidden as any)?.data) || []) as any[] });
      listSyncRef.current = { paramsKey, since: fullStartedAt, lastFullAt: fullStartedAt };
    };

    loadConversations()
      .catch((e) => console.error('Error loading conversations:', e))
      .finally(() => {
        listLoadInFlightRef.current = false;
        if (listReloadPendingRef.current) {
          listReloadPendingRef.current = false;
          setWaMsgTick((t) => t + 1);
        }
      });
    // NOTA: `selectedPhone`, `chatContacts`, `crmMap` etc. NÃO entram aqui de
    // propósito — mudar nome/CRM/filtro local NÃO refaz a consulta da lista;
    // só o effect de derivação abaixo roda de novo (em memória).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeNumbersLoaded, storeNumberIds, storeNumbers, statusFilter, waMsgTick, showGroupMirrors]);

  // Deriva a lista exibida a partir das linhas cruas em memória. Roda quando
  // chegam linhas novas OU quando muda algo local (nomes, CRM, filtros de
  // instância, status de finalização/arquivo...) — sem consulta ao servidor.
  useEffect(() => {
    if (!listRows) return;
    {
      const regularResults: Array<{ data: any[] }> = [{ data: listRows.regular }, ...(listRows.hidden?.length ? [{ data: listRows.hidden }] : [])];
      const dispatchResults: Array<{ data: any[] }> = listRows.dispatch.length ? [{ data: listRows.dispatch }] : [];


      // ── TEMP DEBUG (Novas/Não-lidas investigation) ──────────────────────
      // Ative no console: window.__debugPhoneSuffix = '88191295'
      const dbgSuffix: string | null = (typeof window !== 'undefined' && (window as any).__debugPhoneSuffix) || null;
      const matchesDbg = (p: string) =>
        !!dbgSuffix && String(p || '').replace(/\D/g, '').slice(-8) === dbgSuffix;
      const dbgOn = !!dbgSuffix;

      if (dbgOn) {
        console.groupCollapsed(`[NOVAS-DEBUG] loadConversations tick — sufixo=${dbgSuffix}`);
        console.log('storeId=', storeId, 'storeNumberIds=', storeNumberIds, 'multiInstanceFilter=', multiInstanceFilter, 'statusFilter=', statusFilter);
        regularResults.forEach((r: any, i: number) => {
          const rows = r?.data || [];
          const hit = rows.filter((row: any) => matchesDbg(row.phone));
          console.log(`  call#${i} regular → ${rows.length} rows; hits:`, hit);
        });
        dispatchResults.forEach((r: any, i: number) => {
          const rows = r?.data || [];
          const hit = rows.filter((row: any) => matchesDbg(row.phone));
          console.log(`  call#${i} dispatch → ${rows.length} rows; hits:`, hit);
        });
      }

      // Une todos os resultados e deduplica por (telefone + instância).
      const mergedByKey = new Map<string, any>();
      let dbgWinner: any = null;
      let dbgDropped: any[] = [];
      for (const res of [...regularResults, ...dispatchResults]) {
        for (const row of (res.data || [])) {
          const key = `${row.phone}__${row.whatsapp_number_id || 'none'}`;
          if (dbgOn && matchesDbg(row.phone)) {
            if (!mergedByKey.has(key)) dbgWinner = { key, row };
            else dbgDropped.push({ key, row, winner: mergedByKey.get(key) });
          }
          if (!mergedByKey.has(key)) mergedByKey.set(key, row);
        }
      }
      let allRows = Array.from(mergedByKey.values());
      if (dbgOn) {
        console.log('  mergedByKey WINNER:', dbgWinner);
        if (dbgDropped.length) console.log('  mergedByKey DROPPED por dedupe:', dbgDropped);
      }

      // Hide Instagram comment-only conversations (Live/Post/Reel comments)
      const isCommentMessage = (msg?: string | null) => {
        if (!msg) return false;
        return /^(💬\s*Coment[áa]rio|\[ig_post\]|\[ig_reel\])/i.test(msg.trim());
      };
      if (dbgOn) {
        const dropped = allRows.filter((r: any) => matchesDbg(r.phone) && isCommentMessage(r.last_message));
        if (dropped.length) console.log('  DROPPED por isCommentMessage:', dropped);
      }
      allRows = allRows.filter((row: any) => !isCommentMessage(row.last_message));

      // Client-side filter by store's assigned WhatsApp numbers (when more than 1)
      if (storeNumberIds.length > 1) {
        if (dbgOn) {
          const dropped = allRows.filter((row: any) => {
            if (!matchesDbg(row.phone)) return false;
            const rowNumId = row.whatsapp_number_id;
            if (rowNumId) return !storeNumberIds.includes(rowNumId);
            return !storeNumbers.some(n => n.provider === 'zapi');
          });
          if (dropped.length) console.log('  DROPPED por storeNumberIds:', dropped);
        }
        allRows = allRows.filter((row: any) => {
          const rowNumId = row.whatsapp_number_id;
          if (rowNumId) return storeNumberIds.includes(rowNumId);
          return storeNumbers.some(n => n.provider === 'zapi');
        });
      }

      // Multi-instance filter (user-selected)
      if (multiInstanceFilter.length > 0) {
        if (dbgOn) {
          const dropped = allRows.filter((row: any) =>
            matchesDbg(row.phone) && !multiInstanceFilter.includes(row.whatsapp_number_id));
          if (dropped.length) console.log('  DROPPED por multiInstanceFilter:', dropped);
        }
        allRows = allRows.filter((row: any) =>
          multiInstanceFilter.includes(row.whatsapp_number_id)
        );
      }

      const { convs, phoneMessages } = mapRowsToConvs(allRows);
      convs.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
      const enriched = enrichConversations(convs, phoneMessages);

      if (dbgOn) {
        const hits = enriched.filter(c => matchesDbg(c.phone));
        console.log('  ENRIQUECIDO (linhas para o sufixo):', hits.map(c => ({
          phone: c.phone,
          whatsapp_number_id: c.whatsapp_number_id,
          conversationStatus: c.conversationStatus,
          isFinished: c.isFinished,
          isArchived: c.isArchived,
          isDispatchOnly: c.isDispatchOnly,
          isAwaitingProduct: (c as any).isAwaitingProduct,
          isAwaitingPayment: c.isAwaitingPayment,
          unreadCount: c.unreadCount,
          lastMessage: c.lastMessage,
        })));
        (window as any).__lastEnriched = enriched;
      }

      // Guarda anti-flicker: só troca o estado (e re-renderiza a lista) se algo
      // realmente mudou. Sem isso, o polling de segurança faria a lista "piscar"
      // a cada 20s mesmo quando nada novo chegou.
      const itemSig = (c: Conversation) =>
        `${c.conversationKey ?? c.phone}:${c.lastMessageAt.getTime()}:${c.unreadCount}:${c.lastMessage ?? ''}:${c.isFinished ? 1 : 0}:${c.isArchived ? 1 : 0}:${c.isAwaitingPayment ? 1 : 0}:${c.customerName ?? ''}:${c.conversationStatus ?? ''}:${c.isAiTransferred ? 1 : 0}:${c.instanceLabel ?? ''}`;
      const itemSigs = enriched.map(itemSig);
      const sig = itemSigs.join('|');
      if (sig !== convSigRef.current) {
        convSigRef.current = sig;
        // Preserva a identidade dos objetos que NÃO mudaram: os cards memoizados
        // dessas conversas não são redesenhados (só os que realmente mudaram).
        setConversations(prev => {
          const prevByKey = new Map<string, { sig: string; conv: Conversation }>();
          for (const c of prev) prevByKey.set(c.conversationKey ?? c.phone, { sig: itemSig(c), conv: c });
          return enriched.map((c, i) => {
            const p = prevByKey.get(c.conversationKey ?? c.phone);
            return p && p.sig === itemSigs[i] && p.conv.whatsapp_number_id === c.whatsapp_number_id ? p.conv : c;
          });
        });
        if (dbgOn) console.log('[NOVAS-DEBUG] setConversations aplicado');
      } else if (dbgOn) {
        console.log('[NOVAS-DEBUG] signature idêntica → setConversations SUPRIMIDO');
      }
      if (dbgOn) console.groupEnd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listRows, chatContacts, crmMap, storeNumberIds, storeNumbers, statusFilter, multiInstanceFilter, enrichConversations, mapRowsToConvs, sellerViewerId]);

  // Refs para o filtro do broadcast (não precisam re-assinar o canal).
  const storeNumberIdsRef = useRef<string[]>(storeNumberIds);
  storeNumberIdsRef.current = storeNumberIds;
  const listDirtyWhileHiddenRef = useRef(false);
  // Throttle das recargas por broadcast: no máximo 1 a cada 4 s (com disparo
  // final garantido). Em horário de pico chegam várias mensagens por segundo
  // nas instâncias da loja; sem isso a lista recarregava quase continuamente.
  const BROADCAST_RELOAD_MIN_MS = CONVERSATION_LIST_REFRESH_WINDOW_MS;
  const lastBroadcastReloadRef = useRef(0);
  const broadcastReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestListReload = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      listDirtyWhileHiddenRef.current = true;
      return;
    }
    const since = Date.now() - lastBroadcastReloadRef.current;
    if (since >= BROADCAST_RELOAD_MIN_MS) {
      lastBroadcastReloadRef.current = Date.now();
      setWaMsgTick((t) => t + 1);
      return;
    }
    if (broadcastReloadTimerRef.current) return; // já há um disparo final agendado
    broadcastReloadTimerRef.current = setTimeout(() => {
      broadcastReloadTimerRef.current = null;
      lastBroadcastReloadRef.current = Date.now();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        listDirtyWhileHiddenRef.current = true;
        return;
      }
      setWaMsgTick((t) => t + 1);
    }, BROADCAST_RELOAD_MIN_MS - since);
  }, []);
  useEffect(() => () => {
    if (broadcastReloadTimerRef.current) clearTimeout(broadcastReloadTimerRef.current);
  }, []);

  // Bump conversation list when a NEW WA message arrives for one of THIS store's
  // instances (messages of the open chat are handled by useChatMessages above).
  //
  // Fase 2 — filtro no cliente:
  //  - `wa_msg_update` (✓✓ status / mídia) NÃO recarrega a lista: só o chat
  //    aberto reage a isso; a contagem de não lidas se acerta no poll de 60 s.
  //  - mensagem de instância de OUTRA loja é ignorada (antes, qualquer mensagem
  //    do sistema inteiro recarregava a lista de todas as lojas).
  //  - aba oculta: não recarrega; marca como "sujo" e recarrega ao voltar.
  //  - no máximo 1 recarga a cada 4 s (throttle acima).
  const storeListEventFilter = (p: any) => {
      if (!shouldRefreshConversationList(p)) return false;
      const ids = storeNumberIdsRef.current;
      if (ids.length === 0) return true;
      if (!p.whatsapp_number_id) return true;
      if ((p as any).is_group || String(p.phone || '').replace(/\D/g, '').length >= 15) return true;
      return ids.includes(p.whatsapp_number_id);
  };
  // Modo por evento: a mensagem nova pede a incremental NA HORA (a própria
  // carga já não roda duas em paralelo e junta pedidos que chegam no meio).
  // Ressincroniza ao reconectar o canal, voltar a aba, voltar a internet ou
  // acordar o computador. Sem relógio de recarga.
  useWaListEventSync({
    active: listEventMode,
    refresh: () => setWaMsgTick((t) => t + 1),
    filter: storeListEventFilter,
  });

  useWaMessageBroadcast(() => {
    requestListReload();
  }, {
    debounceMs: CONVERSATION_LIST_REFRESH_WINDOW_MS,
    filter: (p) => {
      if (listEventMode) return false;
      if (!shouldRefreshConversationList(p)) return false;
      const ids = storeNumberIdsRef.current;
      if (ids.length === 0) return true; // loja sem instâncias configuradas vê tudo
      if (!p.whatsapp_number_id) return true; // sem instância (IG/legado): decide no filtro da lista
      // Grupo: a mensagem pode ter sido gravada por instância de outra loja.
      if ((p as any).is_group || String(p.phone || '').replace(/\D/g, '').length >= 15) return true;
      return ids.includes(p.whatsapp_number_id);
    },
  });

  // Polling de SEGURANÇA da lista de conversas (a cada 60 s; antes 20 s). Rede
  // de segurança para quando o broadcast em tempo real é perdido (rede/carga).
  // Pausado enquanto a aba está oculta; ao voltar, recarrega imediatamente se
  // algo chegou nesse meio-tempo. Não pisca a tela: o refetch é silencioso e a
  // guarda de assinatura acima evita re-render quando nada mudou.
  useEffect(() => {
    // Modo por evento: sem polling (a volta da aba é tratada por useWaListEventSync).
    if (listEventMode) return;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        listDirtyWhileHiddenRef.current = true;
        return;
      }
      setWaMsgTick((t) => t + 1);
    };
    const interval = setInterval(tick, 60000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && listDirtyWhileHiddenRef.current) {
        listDirtyWhileHiddenRef.current = false;
        setWaMsgTick((t) => t + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [listEventMode]);


  // Re-enrich conversations when finish/archive/payment status changes (lightweight, no DB reload)
  // This handles cross-device realtime updates without disrupting the current UI
  useEffect(() => {
    setConversations(prev => {
      if (prev.length === 0) return prev;
      // Só cria objetos novos para as conversas que REALMENTE mudaram — assim
      // os cards memoizados das demais não são redesenhados.
      let changed = false;
      const next = prev.map(c => {
        const finishedAt = getFinishedAtFor(finishedAtByPhone, c.phone, c.whatsapp_number_id);
        const isFinished = Boolean(finishedAt && c.lastMessageAt.getTime() <= new Date(finishedAt).getTime());
        const isArchived = archivedPhones.has(c.phone);
        const isAwaitingPayment = awaitingPaymentPhones.has(c.phone);
        if (c.isFinished === isFinished && c.isArchived === isArchived && c.isAwaitingPayment === isAwaitingPayment) return c;
        changed = true;
        return { ...c, isFinished, isArchived, isAwaitingPayment };
      });
      return changed ? next : prev;
    });
  }, [finishedPhones, finishedAtByPhone, archivedPhones, awaitingPaymentPhones]);

  // Backwards-compat shim: legacy call sites pass (phone, numberId) but the new hook
  // re-loads automatically when selectedPhone/selectedConvNumberId change. We expose
  // refresh() for explicit post-send refetches.
  const loadMessages = (_phone?: string, _numberId?: string | null) => refreshMessages();


  const getSelectedChannel = () => {
    if (selectedConvChannel) return selectedConvChannel;
    if (!selectedPhone) return null;

    return conversations.find((conversation) => {
      const conversationKey = conversation.conversationKey || `${conversation.phone}__${conversation.whatsapp_number_id || 'none'}`;
      return conversationKey === (selectedConvKey || `${selectedPhone}__${selectedConvNumberId || 'none'}`);
    })?.channel || null;
  };

  const getResolvedSendNumber = () => {
    if (conversationBoundNumber) return conversationBoundNumber;
    if (selectedSendNumberId) {
      return storeNumbers.find((number) => number.id === selectedSendNumberId) ?? null;
    }
    if (storeNumbers.length === 1) {
      return storeNumbers[0] ?? null;
    }
    return null;
  };

  const getCurrentSendRoute = () => {
    const channel = getSelectedChannel();
    const isSocialConversation = channel === "instagram" || channel === "messenger";

    if (isSocialConversation) {
      const metaNumber = conversationBoundNumber
        ?? storeNumbers.find((number) => number.id === selectedSendNumberId)
        ?? storeNumbers.find((number) => number.provider === "meta")
        ?? null;

      return {
        channel,
        provider: "meta" as const,
        number: metaNumber,
        numberId: metaNumber?.id ?? null,
      };
    }

    const number = getResolvedSendNumber();
    if (!number) return null;

    return {
      channel: "whatsapp" as const,
      provider:
        number.provider === "meta"
          ? ("meta" as const)
          : number.provider === "wasender"
            ? ("wasender" as const)
            : number.provider === "uazapi"
              ? ("uazapi" as const)
              : ("zapi" as const),
      number,
      numberId: number.id,
    };
  };




  const normalizePhoneKey = (phone: string | null | undefined) => String(phone || '').replace(/\D/g, '').slice(-8);

  const handleSelectConversationImpl = async (phone: string, whatsappNumberId?: string | null, channelHint?: string | null) => {
    const conversationKey = `${phone}__${whatsappNumberId || 'none'}`;
    const selectedConversation = mergedConversations.find((conversation) => {
      const key = conversation.conversationKey || `${conversation.phone}__${conversation.whatsapp_number_id || 'none'}`;
      return key === conversationKey;
    }) || null;
    const conversationChannel = selectedConversation?.channel || channelHint || null;

    // Atualiza a referência síncrona ANTES de qualquer await: um envio ainda em
    // andamento no chat anterior passa a saber, na hora, que não é mais o chat aberto.
    activeConvRef.current = { phone, numberId: whatsappNumberId ?? null };
    setTeamChatActive(false);
    setQuotedMessage(null);
    setNewMessage("");
    setSelectedPhone(phone);
    setSelectedConvNumberId(whatsappNumberId ?? null);
    setSelectedConvKey(conversationKey);
    setSelectedConvChannel(conversationChannel);
    loadMessages(phone, whatsappNumberId);

    if (conversationChannel === "instagram" || conversationChannel === "messenger") {
      setSelectedSendNumberId(null);
      setSendVia("meta");
    } else if (whatsappNumberId) {
      const matchedNumber = metaNumbers.find((number) => number.id === whatsappNumberId);
      const isStoreNumber = storeNumbers.some((number) => number.id === whatsappNumberId);
      setSelectedSendNumberId(isStoreNumber ? whatsappNumberId : null);
      setSendVia(matchedNumber?.provider === 'meta' ? 'meta' : 'zapi');
    } else {
      if (storeNumbers.length === 1) {
        setSelectedSendNumberId(storeNumbers[0].id);
        setSendVia(storeNumbers[0].provider === 'meta' ? 'meta' : 'zapi');
      } else {
        setSelectedSendNumberId(null);
        setSendVia('zapi');
      }
    }

    // Track seller assignment (opened_at)
    if (selectedSellerId) {
      await supabase.from("chat_seller_assignments").upsert({
        phone,
        seller_id: selectedSellerId,
        store_id: storeId,
        opened_at: new Date().toISOString(),
      } as any, { onConflict: 'phone' });
    }
  };
  // Versão ESTÁVEL (mesma referência entre renders) para os filhos memoizados:
  // a implementação real (que muda a cada render) fica numa ref.
  const selectConvImplRef = useRef(handleSelectConversationImpl);
  selectConvImplRef.current = handleSelectConversationImpl;
  const handleSelectConversation = useCallback(
    (phone: string, whatsappNumberId?: string | null) => selectConvImplRef.current(phone, whatsappNumberId),
    [],
  );

  // Build SendRoute compatible with useChatSender
  const buildSendRoute = (): SendRoute | null => {
  const selectedChannel = getSelectedChannel();
    const useMessenger = selectedChannel === "instagram" || selectedChannel === "messenger";
    const internal = getCurrentSendRoute();
    if (!internal) return null;
    return {
      channel: useMessenger ? (selectedChannel as "instagram" | "messenger") : "whatsapp",
      provider: internal.provider,
      numberId: internal.numberId,
    };
  };



  const buildSendHooks = () => ({
    onBeforeSend: async (phone: string) => {
      await reopenConversation(phone, selectedConvNumberId ?? null);
    },
    onAfterSend: async (phone: string) => {
      if (selectedSellerId) {
        await supabase.from("chat_seller_assignments")
          .update({ first_reply_at: new Date().toISOString() } as any)
          .eq("phone", phone)
          .eq("seller_id", selectedSellerId)
          .is("first_reply_at", null);
      }
      resolveAiTransfer(phone);
    },
  });

  // ── Envio com "alvo travado" ─────────────────────────────────────────────
  // Todo envio captura a conversa-ALVO (telefone+instância) no instante do clique.
  // A partir daí, qualquer efeito visual (mensagem otimista, rascunho restaurado,
  // refresh do histórico) só é aplicado se essa conversa AINDA for a aberta —
  // caso a atendente tenha trocado de chat no meio do envio, nada é desenhado
  // no chat errado (o histórico do chat certo mostra a mensagem ao ser reaberto).
  type SendTarget = { phone: string; numberId: string | null };
  const convKeyOf = (phone: string | null, numberId: string | null | undefined) => `${phone ?? ''}__${numberId || 'none'}`;
  const isActiveConv = (t: SendTarget) =>
    activeConvRef.current.phone === t.phone && (activeConvRef.current.numberId || null) === (t.numberId || null);
  const markSending = (key: string, on: boolean) => {
    if (on) sendingRef.current.add(key); else sendingRef.current.delete(key);
    setSendingByConv((prev) => {
      if (!!prev[key] === on) return prev;
      const next = { ...prev };
      if (on) next[key] = true; else delete next[key];
      return next;
    });
  };

  // Insere a mensagem otimista IMEDIATAMENTE (com relógio de "enviando"), sem
  // esperar a resposta do provedor. Devolve o id local para atualizar/remover depois.
  const appendOptimistic = (
    target: SendTarget,
    text: string,
    extra: { media_type?: string; media_url?: string; whatsapp_number_id?: string | null },
  ): string => {
    const id = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (!isActiveConv(target)) return id;
    setMessages((prev) => [
      ...prev,
      {
        id,
        phone: target.phone,
        message: text,
        direction: "outgoing",
        status: "sending",
        created_at: new Date().toISOString(),
        whatsapp_number_id: extra.whatsapp_number_id ?? target.numberId ?? undefined,
        sender_name: selectedSellerName || undefined,
        ...(extra.media_type ? { media_type: extra.media_type } : {}),
        ...(extra.media_url ? { media_url: extra.media_url } : {}),
      } as Message,
    ]);
    return id;
  };
  const patchOptimistic = (target: SendTarget, id: string, patch: Partial<Message>) => {
    if (!isActiveConv(target)) return;
    setMessages((prev) => prev.map((m) => (m.id === id ? ({ ...m, ...patch } as Message) : m)));
  };
  const removeOptimistic = (target: SendTarget, id: string) => {
    if (!isActiveConv(target)) return;
    setMessages((prev) => prev.filter((m) => m.id !== id));
  };
  const refreshIfActive = (target: SendTarget) => {
    if (isActiveConv(target)) refreshMessages();
  };
  const notifyFailureElsewhere = (target: SendTarget, preview: string) => {
    if (isActiveConv(target)) return;
    toast.error(`Envio falhou para ${target.phone}`, { description: preview.slice(0, 120), duration: 8000 });
  };

  /** Devolve `false` quando o envio NÃO foi aceito (o composer mantém o rascunho). */
  const handleSendMessage = async (overrideText?: string): Promise<boolean> => {
    const source = overrideText !== undefined ? overrideText : newMessage;
    const phone = selectedPhone;
    if (!source.trim() || !phone) return false;
    const target: SendTarget = { phone, numberId: selectedConvNumberId ?? null };
    const key = convKeyOf(target.phone, target.numberId);
    if (sendingRef.current.has(key)) {
      toast.info("Aguarde: a mensagem anterior desta conversa ainda está sendo enviada.");
      return false;
    }
    const messageText = source.trim();
    const route = buildSendRoute();
    if (!route) {
      toast.error("Selecione a instância correta desta conversa antes de enviar.");
      return false;
    }
    const quotedId = quotedMessage?.message_id || null;
    markSending(key, true);
    setNewMessage("");
    setQuotedMessage(null);
    const optimisticId = appendOptimistic(target, messageText, { whatsapp_number_id: route.numberId });
    try {
      const result = await sender.sendText({
        phone: target.phone,
        message: messageText,
        route,
        quotedMessageId: quotedId,
        senderUserId: sellerLinkedUserId || currentUserId || null,
        senderName: selectedSellerName || null,
        hooks: buildSendHooks(),
      });
      if (!result.success) {
        removeOptimistic(target, optimisticId);
        // Devolve o texto ao composer SÓ se ainda estamos no mesmo chat.
        if (isActiveConv(target)) setNewMessage(messageText);
        else notifyFailureElsewhere(target, messageText);
        return false;
      }
      patchOptimistic(target, optimisticId, { status: "sent", message_id: result.messageId ?? undefined });
      autoAssignConversation(target.phone, target.numberId);
      refreshIfActive(target);
      return true;
    } catch (e) {
      console.error("[handleSendMessage] unexpected", e);
      removeOptimistic(target, optimisticId);
      if (isActiveConv(target)) setNewMessage(messageText);
      else notifyFailureElsewhere(target, messageText);
      return false;
    } finally {
      markSending(key, false);
    }
  };

  const handleSendAudio = async (audioUrl: string) => {
    const phone = selectedPhone;
    if (!phone) return;
    const target: SendTarget = { phone, numberId: selectedConvNumberId ?? null };
    const key = convKeyOf(target.phone, target.numberId);
    if (sendingRef.current.has(key)) {
      toast.info("Aguarde: a mensagem anterior desta conversa ainda está sendo enviada.");
      return;
    }
    const route = buildSendRoute();
    if (!route) {
      toast.error("Selecione a instância correta desta conversa antes de enviar.");
      return;
    }
    const quotedId = quotedMessage?.message_id || null;
    markSending(key, true);
    setQuotedMessage(null);
    const optimisticId = appendOptimistic(target, "[áudio]", { media_type: "audio", media_url: audioUrl, whatsapp_number_id: route.numberId });
    try {
      const result = await sender.sendAudio({
        phone: target.phone,
        mediaUrl: audioUrl,
        route,
        quotedMessageId: quotedId,
        senderUserId: sellerLinkedUserId || currentUserId || null,
        senderName: selectedSellerName || null,
        hooks: buildSendHooks(),
      });
      if (result.success) {
        patchOptimistic(target, optimisticId, { status: "sent", message_id: result.messageId ?? undefined });
        autoAssignConversation(target.phone, target.numberId);
        refreshIfActive(target);
        toast.success("Áudio enviado!");
      } else {
        removeOptimistic(target, optimisticId);
        notifyFailureElsewhere(target, "[áudio]");
      }
    } catch (e) {
      console.error("[handleSendAudio] unexpected", e);
      removeOptimistic(target, optimisticId);
    } finally {
      markSending(key, false);
    }
  };

  const handleSendMedia = async (mediaUrl: string, mediaType: string, caption?: string) => {
    const phone = selectedPhone;
    if (!phone) return;
    const target: SendTarget = { phone, numberId: selectedConvNumberId ?? null };
    const key = convKeyOf(target.phone, target.numberId);
    if (sendingRef.current.has(key)) {
      toast.info("Aguarde: a mensagem anterior desta conversa ainda está sendo enviada.");
      return;
    }
    const route = buildSendRoute();
    if (!route) {
      toast.error("Selecione a instância correta desta conversa antes de enviar.");
      return;
    }
    const quotedId = quotedMessage?.message_id || null;
    markSending(key, true);
    setQuotedMessage(null);
    const label = caption || `[${mediaType}]`;
    const optimisticId = appendOptimistic(target, label, { media_type: mediaType, media_url: mediaUrl, whatsapp_number_id: route.numberId });
    try {
      const result = await sender.sendMedia({
        phone: target.phone,
        mediaUrl,
        mediaType,
        caption,
        route,
        quotedMessageId: quotedId,
        senderUserId: sellerLinkedUserId || currentUserId || null,
        senderName: selectedSellerName || null,
        hooks: buildSendHooks(),
      });
      if (result.success) {
        const sentMediaType = result.mediaType || mediaType;
        patchOptimistic(target, optimisticId, {
          status: "sent",
          message_id: result.messageId ?? undefined,
          media_type: sentMediaType,
          ...(caption ? {} : { message: `[${sentMediaType}]` }),
        });
        autoAssignConversation(target.phone, target.numberId);
        refreshIfActive(target);
        toast.success(sentMediaType === "document" ? "Arquivo enviado!" : "Mídia enviada!");
      } else {
        removeOptimistic(target, optimisticId);
        notifyFailureElsewhere(target, label);
      }
    } catch (e) {
      console.error("[handleSendMedia] unexpected", e);
      removeOptimistic(target, optimisticId);
    } finally {
      markSending(key, false);
    }
  };


  const handleDeleteMessage = async (msg: any) => {
    if (!selectedPhone) throw new Error('No phone selected');

    // Resolve which provider owns this conversation/message so we call the correct API.
    const numberId = msg.whatsapp_number_id || selectedSendNumber?.id || selectedSendNumberId || null;
    const numberRec =
      metaNumbers.find((n) => n.id === numberId) ||
      storeNumbers.find((n) => n.id === numberId) ||
      selectedSendNumber ||
      null;
    const provider = (numberRec?.provider as string) || 'zapi';

    // No external message id (older messages) — local-only removal.
    if (!msg.message_id) {
      await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
      toast.warning('Apagada apenas no sistema', {
        description: 'Esta mensagem não tem identificador do WhatsApp e não pode ser apagada no celular do cliente.',
      });
      loadMessages(selectedPhone, selectedConvNumberId);
      return;
    }

    let res: { error?: unknown; data?: any };
    if (provider === 'uazapi') {
      res = await supabase.functions.invoke('uazapi-message-actions', {
        body: { action: 'delete', whatsapp_number_id: numberId, msgId: msg.message_id, phone: selectedPhone },
      });
    } else if (provider === 'wasender') {
      res = await supabase.functions.invoke('wasender-message-actions', {
        body: { action: 'delete', whatsapp_number_id: numberId, msgId: msg.message_id },
      });
    } else if (provider === 'meta' || provider === 'instagram' || provider === 'messenger') {
      // Meta Cloud API / social channels don't support deleting a sent message — local-only.
      await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
      toast.warning('Apagada apenas no sistema', {
        description: 'Este canal não permite apagar a mensagem no aparelho do cliente.',
      });
      loadMessages(selectedPhone, selectedConvNumberId);
      return;
    } else {
      res = await supabase.functions.invoke('zapi-delete-message', {
        body: { phone: selectedPhone, messageId: msg.message_id, dbMessageId: msg.id, whatsapp_number_id: numberId },
      });
    }

    if (res.error || res.data?.error) {
      const reason = await extractDeleteFailureReason(res);
      console.warn('[delete] provider delete failed, removing locally. Reason:', reason, res.error || res.data?.error);
      await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
      toast.warning('Apagada apenas no sistema', {
        description: `O WhatsApp não apagou no celular do cliente. Motivo: ${reason}`,
        duration: 10000,
      });
    } else {
      // Provider-specific functions (uazapi/wasender) don't touch the DB — remove locally.
      await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
      toast.success('Apagada para todos', {
        description: 'A mensagem foi removida também do WhatsApp do cliente.',
      });
    }
    loadMessages(selectedPhone, selectedConvNumberId);
  };

  const handleEditMessage = async (msg: any, newText: string) => {
    if (!msg.message_id || !selectedPhone) throw new Error('No message_id');
    const numberId = msg.whatsapp_number_id || selectedSendNumber?.id || selectedSendNumberId || null;
    const numberRec =
      metaNumbers.find((n) => n.id === numberId) ||
      storeNumbers.find((n) => n.id === numberId) ||
      selectedSendNumber ||
      null;
    const provider = (numberRec?.provider as string) || 'zapi';

    let res: { error?: unknown; data?: any };
    if (provider === 'uazapi') {
      res = await supabase.functions.invoke('uazapi-message-actions', {
        body: { action: 'edit', whatsapp_number_id: numberId, msgId: msg.message_id, text: newText },
      });
    } else if (provider === 'wasender') {
      res = await supabase.functions.invoke('wasender-message-actions', {
        body: { action: 'edit', whatsapp_number_id: numberId, msgId: msg.message_id, text: newText },
      });
    } else {
      res = await supabase.functions.invoke('zapi-edit-message', {
        body: { phone: selectedPhone, messageId: msg.message_id, newMessage: newText, dbMessageId: msg.id, whatsapp_number_id: numberId },
      });
    }
    if (res.error) throw res.error;
    if (res.data?.error) throw new Error(res.data.error);
    // Provider functions (uazapi/wasender) don't update the DB — persist the edit locally.
    if (provider === 'uazapi' || provider === 'wasender') {
      await supabase.from('whatsapp_messages').update({ message: newText }).eq('id', msg.id);
    }
    loadMessages(selectedPhone, selectedConvNumberId);
  };

  const handleSaveContactName = async () => {
    if (!selectedPhone) return;
    const name = editNameValue.trim();
    try {
      await supabase.from("chat_contacts").upsert({ phone: selectedPhone, custom_name: name || null }, { onConflict: "phone" });
      invalidateChatContactsCache(selectedPhone);
      setChatContacts(prev => {
        const next = { ...prev };
        if (name) next[selectedPhone] = name;
        else delete next[selectedPhone];
        return next;
      });
      setIsEditingName(false);
      toast.success("Nome atualizado!");
    } catch { toast.error("Erro ao salvar"); }
  };

  const selectedConversation = useMemo(
    () =>
      (selectedPhone
        ? mergedConversations.find(c => c.conversationKey === selectedConvKey)
          || mergedConversations.find(c => normalizePhoneKey(c.phone) === normalizePhoneKey(selectedPhone))
        : null) || null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mergedConversations, selectedConvKey, selectedPhone],
  );
  // Conversa do Instagram: liga ao cliente da live pelo @ (1 consulta ao abrir, cache em memória).
  const igUsername = useMemo(() => {
    if (!selectedPhone || !isInstagramConvKey(selectedPhone)) return null;
    const raw = String(selectedConversation?.customerName || chatContacts[selectedPhone] || "").trim();
    return raw.startsWith("@") ? raw : null;
  }, [selectedPhone, selectedConversation?.customerName, chatContacts]);
  useEffect(() => {
    if (!selectedPhone || !igUsername) { setIgLink(null); return; }
    const key = `${selectedPhone}|${igUsername}|${igLinkReload}`;
    const cached = igResolveCache.get(key);
    if (cached) { setIgLink(cached); return; }
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc("resolve_instagram_customer" as any, {
        p_username: igUsername,
        p_ig_user_id: selectedPhone,
      });
      if (cancelled || error) return;
      const candidates = ((data || []) as any[]).map((r) => ({
        phone: String(r.phone || "").replace(/\D/g, ""),
        name: r.name || undefined,
        instagram: r.instagram || undefined,
        confirmed: !!r.confirmed,
      })).filter((c) => c.phone.length >= 10);
      const value: IgLinkState = {
        igUserId: selectedPhone,
        username: igUsername,
        candidates,
        chosen: candidates.length === 1 || candidates[0]?.confirmed ? candidates[0] : null,
      };
      igResolveCache.set(key, value);
      setIgLink(value);
    })();
    return () => { cancelled = true; };
  }, [selectedPhone, igUsername, igLinkReload]);
  const saveIgLink = useCallback(async (phone: string, status: "confirmed" | "rejected") => {
    if (!igLink) return;
    await supabase.from("instagram_customer_links" as any).upsert(
      { ig_user_id: igLink.igUserId, username_norm: igLink.username.replace(/^@/, "").toLowerCase(), phone, status, updated_at: new Date().toISOString() } as any,
      { onConflict: "ig_user_id,phone" } as any,
    );
    igResolveCache.clear();
    setIgLinkReload((n) => n + 1);
  }, [igLink]);
    // Abre a conversa de WhatsApp (não Instagram) do cliente ligado, na instância em que já há histórico.
  const openWhatsAppForPhone = async (ph: string) => {
    const key = normalizePhoneKey(ph);
    const existing = mergedConversations.find((c: any) =>
      normalizePhoneKey(c.phone) === key && c.channel !== "instagram" && c.channel !== "messenger" && !isInstagramConvKey(String(c.phone || "")));
    if (existing) {
      await handleSelectConversationImpl(existing.phone, (existing as any).whatsapp_number_id ?? null);
      return;
    }
    let numberId: string | null = null;
    let phone = ph;
    try {
      const { data } = await supabase
        .from("whatsapp_messages")
        .select("phone, whatsapp_number_id")
        .eq("phone", ph)
        .not("whatsapp_number_id", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) { numberId = (data as any).whatsapp_number_id; phone = (data as any).phone || ph; }
    } catch { /* abre sem instância: o seletor aparece */ }
    if (numberId && !storeNumbers.some((n) => n.id === numberId) && !metaNumbers.some((n) => n.id === numberId && n.provider !== "instagram")) numberId = null;
    await handleSelectConversationImpl(phone, numberId);
  };
  const selectedChannel = getSelectedChannel();
  const requiresInstanceSelection = selectedChannel !== "instagram" && selectedChannel !== "messenger" && !selectedSendNumber;
  const totalUnread = useMemo(() => conversations.reduce((sum, c) => sum + c.unreadCount, 0), [conversations]);
  const isSendingCurrent = !!sendingByConv[convKeyOf(selectedPhone, selectedConvNumberId)];

  // Lista visível (filtro de instâncias escolhido pela atendente) — memoizada para
  // que a lista/linhas (memoizadas) não sejam redesenhadas a cada render da tela-mãe.
  const visibleConversations = useMemo(
    () => (multiInstanceFilter.length > 0
      ? mergedConversationsFlagged.filter(c => multiInstanceFilter.includes(c.whatsapp_number_id || ''))
      : mergedConversationsFlagged),
    [mergedConversationsFlagged, multiInstanceFilter],
  );

  // Callbacks ESTÁVEIS para a lista clássica (memoizada).
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const handleBulkFinishPhones = useCallback((phones: string[]) => {
    // Cada telefone é finalizado na instância da conversa correspondente.
    setBulkFinishPhones(phones.map(p => {
      const conv = conversationsRef.current.find(c => c.phone === p);
      return { phone: p, numberId: conv?.whatsapp_number_id ?? null };
    }));
    setShowBulkFinishDialog(true);
  }, []);
  const handleBulkMessagePhones = useCallback((phones: string[]) => {
    const recs = phones.map(p => {
      const conv = conversationsRef.current.find(c => c.phone === p);
      return { phone: p, whatsappNumberId: conv?.whatsapp_number_id || null };
    });
    setBulkMessageRecipients(recs);
    setShowBulkMessageDialog(true);
  }, []);
  const handleBulkMarkRead = useCallback(async (phones: string[]) => {
    if (!phones.length) return;
    try {
      const { error } = await supabase
        .from('whatsapp_messages')
        .update({ status: 'read' })
        .in('phone', phones)
        .eq('direction', 'incoming')
        .or('status.is.null,status.neq.read');
      if (error) throw error;
      toast.success(`${phones.length} conversa(s) marcada(s) como lida`);
    } catch (e) {
      console.error('bulk mark read error', e);
      toast.error('Erro ao marcar como lida');
    }
  }, []);
  const toggleSupportFilter = useCallback(() => setSupportFilterActive(prev => !prev), []);
  const toggleLiveFilter = useCallback(() => setLiveFilterActive(p => !p), []);
  const openTeamChat = useCallback(() => {
    setTeamChatActive(true);
    activeConvRef.current = { phone: null, numberId: null };
    setSelectedPhone(null);
    setSelectedConvKey(null);
    setSelectedConvNumberId(null);
    setSelectedConvChannel(null);
  }, []);

  const statusLabels: Record<string, string> = {
    pending: "Pendente",
    picking: "Separando",
    packing: "Embalando",
    ready_to_ship: "Pronto p/ envio",
    shipped: "Enviado",
    delivered: "Entregue",
    cancelled: "Cancelado",
    // Status de vendas do PDV (pos_sales)
    paid: "Pago",
    completed: "Concluído",
    refunded: "Estornado",
    canceled: "Cancelado",
    online_pending: "Checkout não finalizado",
  };

  const getInitials = (name?: string) => {
    if (!name) return "?";
    return name.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();
  };

  const crmEntry = selectedPhone ? crmMap.get(selectedPhone) : null;
  const crmSourceLabel = crmEntry?.source === 'pos_customer' ? 'PDV' 
    : crmEntry?.source === 'zoppy_customer' ? 'Zoppy'
    : crmEntry?.source === 'campaign_lead' ? 'Lead'
    : crmEntry?.source === 'customer' ? 'CRM' : null;

  const customerInfoPanel = crmData && showCrmPanel ? (
    <div className="border-b border-[#00a884]/20 bg-[#f0f2f5] dark:bg-[#111b21] px-3 py-2 flex-shrink-0">
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <User className="h-4 w-4 text-[#00a884]" />
          <div className="flex flex-col">
            <span className="text-xs font-bold text-foreground">
              {crmData.name || 'Cliente'}
            </span>
            {selectedPhone && (
              <span className="text-[10px] text-muted-foreground">{selectedPhone}</span>
            )}
          </div>
          {crmSourceLabel && (
            <Badge variant="outline" className="text-[8px] px-1 py-0 h-4 border-[#00a884]/30 text-[#00a884]">
              {crmSourceLabel}
            </Badge>
          )}
          {crmData.instagram && (
            <span className="text-[10px] text-muted-foreground">@{crmData.instagram}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-5 w-5 text-destructive/60 hover:text-destructive"
            title="Excluir WhatsApp do CRM"
            onClick={async () => {
              if (!selectedPhone) return;
              if (!confirm('Excluir este WhatsApp de todas as bases de clientes?')) return;
              await deleteWhatsApp(selectedPhone);
            }}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
          <Button variant="ghost" size="icon" className="h-5 w-5 text-muted-foreground" onClick={() => setShowCrmPanel(false)}>
            <X className="h-3 w-3" />
          </Button>
        </div>
      </div>
      {crmData.tags && crmData.tags.length > 0 && (
        <div className="flex gap-1 flex-wrap mb-1">
          {crmData.tags.map(t => (
            <Badge key={t} variant="secondary" className="text-[9px] bg-[#00a884]/20 text-[#00a884] border-0">{t}</Badge>
          ))}
        </div>
      )}
      {crmData.orders.length > 0 ? (
        <div className="space-y-1 max-h-24 overflow-y-auto">
          {crmData.orders.map(o => (
            <div key={o.id} className="flex items-center gap-2 text-[10px] text-muted-foreground bg-white dark:bg-[#202c33] rounded px-2 py-1">
              <Package className="h-3 w-3 text-pos-orange flex-shrink-0" />
              <span className="font-mono font-bold">{o.orderName || '—'}</span>
              <Badge variant="outline" className="text-[9px] border-muted text-muted-foreground">{statusLabels[o.status || ''] || o.status}</Badge>
              {o.trackingCode && (
                <span className="flex items-center gap-0.5">
                  <Truck className="h-3 w-3" /> {o.trackingCode}
                </span>
              )}
              {o.totalPrice && <span className="ml-auto">R$ {o.totalPrice.toFixed(2)}</span>}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[10px] text-muted-foreground">Nenhum pedido encontrado</p>
      )}
    </div>
  ) : crmData && !showCrmPanel ? (
    <div className="border-b border-[#00a884]/20 bg-[#f0f2f5] dark:bg-[#111b21] px-3 py-1 flex-shrink-0">
      <Button variant="ghost" size="sm" className="text-[10px] text-[#00a884] h-5 px-2 gap-1" onClick={() => setShowCrmPanel(true)}>
        <User className="h-3 w-3" /> Ver dados do cliente ({crmData.orders.length} pedido{crmData.orders.length !== 1 ? 's' : ''})
      </Button>
    </div>
  ) : null;

  // Add Live order panel above customer info when applicable
  const liveOrderRef = useMemo(
    () => (selectedPhone
      ? liveStageByPhone[selectedPhone]
        || Object.entries(liveStageByPhone).find(([phone]) => normalizePhoneKey(phone) === normalizePhoneKey(selectedPhone))?.[1]
      : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedPhone, liveStageByPhone],
  );
  const fullCustomerInfoPanel = (
    <>
      {liveOrderRef && (
        <POSLiveOrderPanel orderId={liveOrderRef.orderId} eventId={liveOrderRef.eventId} eventName={liveOrderRef.eventName} />
      )}
      {customerInfoPanel}
    </>
  );

  return (
    <div className="h-full flex flex-col bg-[#f0f2f5] dark:bg-[#111b21] min-w-0 overflow-hidden">
      {/* WhatsApp-style Header - simplified */}
      <div className="flex items-center justify-between px-3 py-1.5 sm:px-4 sm:py-3 bg-[#008069] dark:bg-[#202c33] flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {selectedPhone && (
            <Button variant="ghost" size="icon" className="h-8 w-8 text-white/80 hover:text-white hover:bg-white/10 md:hidden" onClick={() => setSelectedPhone(null)}>
              <ChevronLeft className="h-5 w-5" />
            </Button>
          )}
          {onExitFullScreen ? (
            <button
              onClick={onExitFullScreen}
              title="Sair (ESC)"
              className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/95 hover:bg-white text-[#054d44] text-xs font-semibold shadow-sm transition-all"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Sair do WhatsApp
              <kbd className="ml-1 px-1.5 py-0.5 text-[9px] rounded bg-[#054d44]/10 border border-[#054d44]/20 text-[#054d44]">ESC</kbd>
            </button>
          ) : (
            <>
              <MessageCircle className="h-5 w-5 text-white" />
              <span className="font-bold text-white">WhatsApp</span>
              <WaReconnectingNotice active={listEventMode} />
            </>
          )}
          {selectedSellerName && (
            <Badge className="bg-white/20 text-white border-0 text-[10px]">{selectedSellerName}</Badge>
          )}
          {totalUnread > 0 && <Badge className="bg-white text-[#008069] border-0 text-xs font-bold">{totalUnread}</Badge>}
        </div>
        <div className="flex items-center gap-1 flex-wrap">
          {/* Multi-instance filter */}
          <MultiInstanceFilter
            numbers={storeNumbers}
            selectedIds={multiInstanceFilter}
            onSelectedIdsChange={setMultiInstanceFilter}
            className="h-7 text-[10px] bg-white/10 border-white/20 text-white hover:bg-white/20"
          />
          {/* Agent filter (admins only) */}
          {isAdmin && (
            <AgentFilterSelector
              value={viewAsUserId}
              onValueChange={setViewAsUserId}
              className="h-7 text-[10px] bg-white/10 border-white/20 text-white"
            />
          )}
          {/* Versão visual: Tradicional x Linhas */}
          <Button
            variant="ghost"
            size="sm"
            className="text-white/80 hover:text-white hover:bg-white/10 gap-1 text-xs"
            onClick={() => {
              const next = viewMode === "lanes" ? "classic" : "lanes";
              setViewMode(next);
              saveViewMode(storeId, next);
              setTeamChatActive(false);
            }}
            title={viewMode === "lanes" ? "Mudar para a versão Tradicional" : "Mudar para a versão em Linhas"}
          >
            {viewMode === "lanes" ? <Columns2 className="h-4 w-4" /> : <Rows3 className="h-4 w-4" />}
            <span className="hidden sm:inline">{viewMode === "lanes" ? "Tradicional" : "Linhas"}</span>
          </Button>
          {/* Attendant switcher */}
          <Button
            variant="ghost"
            size="sm"
            className="text-white/80 hover:text-white hover:bg-white/10 gap-1 text-xs"
            onClick={() => {
              setSelectedSellerId(null);
              setSelectedSellerName(null);
              setSellerLinkedUserId(null);
              sessionStorage.removeItem(sellerKey);
              sessionStorage.removeItem(sellerNameKey);
              sessionStorage.removeItem(sellerLinkedKey);
              setShowSellerGate(true);
              setShowDashboard(false);
            }}
            title="Trocar Atendente"
          >
            <HeadphonesIcon className="h-4 w-4" />
            <span className="hidden sm:inline">Trocar</span>
          </Button>
          {selectedSellerId && (
            <Button
              variant="ghost"
              size="sm"
              className="text-white/80 hover:text-white hover:bg-white/10 gap-1 text-xs"
              onClick={() => setShowDashboard(true)}
            >
              <BarChart3 className="h-4 w-4" />
              <span className="hidden sm:inline">Dashboard</span>
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="text-white/80 hover:text-white hover:bg-white/10 gap-1 text-xs"
            onClick={() => setShowNewConversation(true)}
          >
            <UserPlus className="h-4 w-4" />
            <span className="hidden sm:inline">Nova Conversa</span>
          </Button>
          {storeNumbers.some((n) => n.provider === "uazapi" && n.is_active) && (
            <Button
              variant="ghost"
              size="sm"
              className="text-white/80 hover:text-white hover:bg-white/10 gap-1 text-xs"
              onClick={() => setShowStatusDialog(true)}
              title="Publicar Status"
            >
              <CircleDashed className="h-4 w-4" />
              <span className="hidden sm:inline">Status</span>
            </Button>
          )}
        </div>
      </div>

      {/* Dashboard view */}
      {showDashboard && selectedSellerId && selectedSellerName ? (
        <POSWhatsAppDashboard
          storeId={storeId}
          sellerId={selectedSellerId}
          sellerName={selectedSellerName}
          onGoToChat={(filter) => {
            setShowDashboard(false);
            if (filter) setStatusFilter(filter);
          }}
          onChangeSeller={() => {
            setSelectedSellerId(null);
            setSelectedSellerName(null);
            sessionStorage.removeItem(sellerKey);
            sessionStorage.removeItem(sellerNameKey);
            setShowDashboard(false);
            setShowSellerGate(true);
          }}
        />
      ) : (
      <>
      {/* Abas de PIX/checkout aguardando pagamento (estilo aba do navegador) */}
      <PixPendingTabsBar />
      {/* Alerta global de pagamento confirmado — só dentro do módulo WhatsApp */}
      <PixPaidGlobalAlert />
      {/* Content - Split view */}
      <div className="flex-1 flex overflow-hidden min-w-0">
        {/* Visão em Linhas (etapas de atendimento) */}
        {viewMode === "lanes" && !teamChatActive && !embeddedInDialog ? (
          <div className="flex-1 min-w-0 min-h-0">
            <POSWhatsAppLanes
              storeId={storeId}
              conversations={visibleConversations}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onSelectConversation={handleSelectConversation}
              selectedConversationKey={selectedConvKey}
              contactPhotos={contactPhotos}
              contactNames={chatContacts}
              igUsernameById={igUsernameById}
              getAssignedName={getAssignedName}
              liveStageMap={liveStageByPhone}
              hasActiveSupport={hasActiveSupport}
              finishedAtByPhone={finishedAtByPhone}
              getManualLane={getManualLane}
              onMoveLane={(conv, lane) => moveConversationLane(conv.phone, conv.whatsapp_number_id, lane)}
              onFinishLane={(conv) => {
                handleSelectConversation(conv.phone, conv.whatsapp_number_id);
                setShowFinishDialog(true);
              }}
              onClearManualLane={(conv) => laneMarks.clearLane(conv.phone)}
              onBulkMoveLane={async (convs, lane) => {
                let ok = 0;
                for (const conv of convs) {
                  try {
                    const wasFinished = Boolean(getFinishedAtFor(finishedAtByPhone, conv.phone, conv.whatsapp_number_id));
                    if (wasFinished) await reopenConversation(conv.phone, conv.whatsapp_number_id ?? null);
                    await laneMarks.setLane(conv.phone, conv.whatsapp_number_id, lane);
                    ok++;
                  } catch (e) {
                    console.warn("[bulkMoveLane] failed", conv.phone, e);
                  }
                }
                const moved = new Set(convs.map(c => `${laneAutoKey(c.phone)}|${c.whatsapp_number_id ?? ''}`));
                setConversations(prev => prev.map(c => moved.has(`${laneAutoKey(c.phone)}|${c.whatsapp_number_id ?? ''}`) ? { ...c, isFinished: false } : c));
                toast.success(`${ok} conversa${ok !== 1 ? "s" : ""} movida${ok !== 1 ? "s" : ""} para ${CHAT_LANE_META[lane].title}`);
              }}
              onBulkFinish={(convs) => {
                if (convs.length === 0) return;
                {
                  const seen = new Set<string>();
                  const targets: { phone: string; numberId: string | null }[] = [];
                  for (const c of convs) {
                    const k = `${c.phone}|${c.whatsapp_number_id ?? ''}`;
                    if (seen.has(k)) continue;
                    seen.add(k);
                    targets.push({ phone: c.phone, numberId: c.whatsapp_number_id ?? null });
                  }
                  setBulkFinishPhones(targets);
                }
                setShowBulkFinishDialog(true);
              }}
            />
          </div>
        ) : (
        <div className={cn(
          "flex flex-col min-h-0 overflow-hidden border-r border-[#e9edef] dark:border-[#313d45]",
          sideToolOpen ? "hidden" : (selectedPhone || teamChatActive) ? "hidden md:flex md:w-[35%] lg:w-[30%]" : "flex-1"
        )}>
          <div className="shrink-0 px-2 pt-1 empty:hidden"><AgencyLaneCards onOpen={(a) => handleSelectConversation(a.phone, a.whatsapp_number_id)} /></div>
          <ConversationList
            showGroupMirrors={showGroupMirrors}
            onShowGroupMirrorsChange={setShowGroupMirrors}
            conversations={visibleConversations}
            productArrivedCount={waitlist.arrivedCount}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelectConversation={handleSelectConversation}
            chatFilter={chatFilter}
            onChatFilterChange={setChatFilter}
            stageFilter={stageFilter}
            onStageFilterChange={setStageFilter}
            instanceFilter={instanceFilter}
            onInstanceFilterChange={setInstanceFilter}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            metaNumbers={storeNumbers}
            igUsernameById={igUsernameById}
            contactPhotos={contactPhotos}
            contactNames={chatContacts}
            selectedPhone={selectedPhone}
            selectedConversationKey={selectedConvKey}
            getAssignedName={getAssignedName}
            cashbackMap={cashbackMap}
            onBulkFinish={handleBulkFinishPhones}
            onBulkMessage={handleBulkMessagePhones}
            onBulkMarkRead={handleBulkMarkRead}
            hasActiveSupport={hasActiveSupport}
            supportFilterActive={supportFilterActive}
            onSupportFilterToggle={toggleSupportFilter}
            supportCount={supportCount}
            contactTagsMap={contactTagsMap}
            selectedTagFilters={selectedTagFilters}
            onSelectedTagFiltersChange={setSelectedTagFilters}
            liveFilterActive={liveFilterActive}
            onLiveFilterToggle={toggleLiveFilter}
            liveCount={liveCount}
            isLiveCustomer={isLiveCustomer}
            liveStageMap={liveStageByPhone}
            teamChatActive={teamChatActive}
            onTeamChatClick={openTeamChat}
          />
        </div>
        )}

        {/* Team Chat Panel takes precedence */}
        {teamChatActive ? (
          <TeamChatPanel onBack={() => setTeamChatActive(false)} />
        ) : selectedPhone ? (() => {
          const chatPanel = (
          <>
          {!auxiliaryToolOpen && (
            <CustomerChatNotesPanel
              phone={selectedPhone}
              storeId={storeId}
              authorName={selectedSellerName}
              queueSummary={(
                <AttendantNudgeCard
                  conversations={conversationsFlagged}
                  variant="compact"
                  arrivedCount={waitlist.arrivedCount}
                  onShowAwaiting={() => setStatusFilter("awaiting_reply")}
                  onShowFollowups={() => setStatusFilter("awaiting_customer")}
                  onShowArrived={() => setStatusFilter("awaiting_product")}
                />
              )}
            />
          )}
          <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden relative">
            <ProductArrivalCard
              arrived={waitlist.arrived}
              onOpenConversation={handleSelectConversation}
              onDismiss={waitlist.markNotified}
            />
            {/* Cabeçalho compacto: nome/telefone (clicável p/ pedidos) + instância + tags + ações */}
            <div className="flex items-center gap-1.5 px-2 py-1.5 border-b bg-muted/30 flex-shrink-0 flex-wrap">
              <Button variant="ghost" size="icon" className="h-7 w-7 hidden md:flex flex-shrink-0" onClick={() => setSelectedPhone(null)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Avatar className="h-8 w-8 flex-shrink-0">
                {contactPhotos[selectedPhone] ? <AvatarImage src={contactPhotos[selectedPhone]} /> : null}
                <AvatarFallback className="bg-[#dfe5e7] dark:bg-[#6b7b8a] text-[#54656f] dark:text-white text-xs font-bold">
                  {selectedConversation?.isGroup ? <Users className="h-4 w-4" /> : getInitials(selectedConversation?.customerName || selectedPhone)}
                </AvatarFallback>
              </Avatar>
              {isEditingName ? (
                <div className="flex items-center gap-1 flex-1 min-w-[140px]">
                  <Input
                    value={editNameValue}
                    onChange={e => setEditNameValue(e.target.value)}
                    className="h-7 text-sm flex-1"
                    autoFocus
                    onKeyDown={e => { if (e.key === "Enter") handleSaveContactName(); if (e.key === "Escape") setIsEditingName(false); }}
                  />
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={handleSaveContactName}>
                    <Check className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => { setShowCrmPanel(true); openSideTool("customer"); }}
                  className="flex flex-col min-w-0 flex-1 items-start text-left rounded-md px-1 py-0.5 hover:bg-muted/60 transition"
                  title="Ver pedidos do cliente"
                >
                  <span className="flex items-center gap-1 min-w-0 w-full">
                    <span className="text-sm font-semibold truncate">{selectedConversation?.customerName || selectedPhone}</span>
                    {selectedChannel === "instagram" && <span className="text-xs">📷</span>}
                    {selectedChannel === "messenger" && <span className="text-xs">💬</span>}
                  </span>
                  {selectedConversation?.customerName && (
                    <span className="text-[10px] text-muted-foreground truncate w-full">{selectedPhone}</span>
                  )}
                </button>
              )}
              {!isEditingName && (
                <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground flex-shrink-0" onClick={() => { setEditNameValue(selectedConversation?.customerName || ""); setIsEditingName(true); }} title="Editar nome">
                  <Pencil className="h-3 w-3" />
                </Button>
              )}

              {/* Quem está atendendo esta conversa */}
              {(() => {
                const key = selectedConvKey || `${selectedPhone}__${selectedConvNumberId || 'none'}`;
                const attendant = getAssignedName?.(key) ?? null;
                if (!attendant) return null;
                return (
                  <Badge
                    className="text-[10px] px-2 py-0.5 bg-violet-600 text-white font-semibold flex-shrink-0 gap-1 max-w-[180px] truncate"
                    title={`Atendimento com ${attendant}`}
                  >
                    <User className="h-3 w-3" /> {attendant}
                  </Badge>
                );
              })()}

              {/* Cashback disponível ao lado do nome */}
              {(() => {
                const cb = (selectedPhone ? cashbackMap?.get(selectedPhone) : undefined) || crmData?.cashback;
                const available = cb?.totalAvailable ?? 0;
                if (!available || available <= 0) return null;
                return (
                  <Badge
                    className="text-[10px] px-2 py-0.5 bg-emerald-500 text-white font-semibold flex-shrink-0 gap-1"
                    title="Cashback disponível para este cliente"
                  >
                    💰 R$ {available.toFixed(2).replace(".", ",")}
                  </Badge>
                );
              })()}

              {selectedPhone && <CustomerActivePrizesBadge phone={selectedPhone} />}

              {selectedPhone && !selectedConversation?.isGroup && (selectedChannel === "instagram" || !selectedChannel || selectedChannel === "whatsapp") && (
                <ChannelLinkBar
                  className="flex-shrink-0"
                  channel={selectedChannel === "instagram" ? "instagram" : "whatsapp"}
                  id={selectedPhone}
                  handleHint={selectedChannel === "instagram" ? selectedConversation?.customerName : null}
                  onOpenWhatsapp={(phone) => {
                    const key = phone.replace(/\D/g, "").slice(-8);
                    const existing = mergedConversations.find((c) => c.channel !== "instagram" && c.channel !== "messenger" && c.phone.replace(/\D/g, "").slice(-8) === key);
                    void handleSelectConversationImpl(existing?.phone || phone, existing ? (existing.whatsapp_number_id ?? null) : (storeNumbers[0]?.id ?? null));
                  }}
                  onOpenDirect={(ig, numberId) => { void handleSelectConversationImpl(ig, numberId, "instagram"); }}
                />
              )}
              {/* Instância da conversa */}
              {selectedChannel === "instagram" ? (() => {
                const igUser = messageBoundNumberId ? igUsernameById[messageBoundNumberId] : null;
                return (
                  <Badge variant="secondary" className="text-[10px] px-2 py-0.5 flex-shrink-0 max-w-[160px] truncate" title={igUser ? `Instagram @${igUser}` : 'Instagram'}>
                    📷 {igUser ? `@${igUser}` : 'Instagram'}
                  </Badge>
                );
              })() : selectedChannel === "messenger" ? (
                <Badge variant="secondary" className="text-[10px] px-2 py-0.5 flex-shrink-0">💬 Messenger</Badge>
              ) : conversationBoundNumber && viewMode === "lanes" && !selectedConversation?.isGroup ? (
                // Visão em Linhas: permite espiar o histórico desta pessoa em OUTRA instância
                // enquanto a janela estiver aberta. O card na tela principal não muda —
                // ao fechar a janela a seleção é descartada.
                <Select
                  value={conversationBoundNumber.id}
                  onValueChange={(id) => {
                    setSelectedConvNumberId(id);
                    const n = metaNumbers.find((number) => number.id === id);
                    setSelectedSendNumberId(storeNumbers.some((number) => number.id === id) ? id : null);
                    if (n) setSendVia(n.provider === 'meta' ? 'meta' : 'zapi');
                    loadMessages(selectedPhone, id);
                  }}
                >
                  <SelectTrigger
                    className="h-7 w-auto max-w-[190px] gap-1 rounded-full border-0 bg-[#00a884] px-2 text-[10px] font-medium text-white shadow-none focus:ring-0 [&>svg]:text-white"
                    title="Instância da conversa — troque para ver o histórico em outra instância (só nesta janela)"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[200]">
                    {metaNumbers
                      .filter((n) => n.provider !== 'instagram' && n.provider !== 'messenger')
                      .map((n) => (
                        <SelectItem key={n.id} value={n.id} className="text-xs">
                          {n.label}{n.id === selectedConvKey?.split('__')[1] ? ' (original)' : ''}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              ) : conversationBoundNumber ? (
                <Badge className="text-[10px] px-2 py-0.5 bg-[#00a884] text-white font-medium flex-shrink-0" title="Instância da conversa">
                  {conversationBoundNumber.label}
                </Badge>
              ) : storeNumbers.length > 1 ? (
                <WhatsAppNumberSelector
                  className="h-7 min-w-[160px] text-xs flex-shrink-0"
                  value={selectedSendNumberId}
                  onValueChange={(id) => {
                    setSelectedSendNumberId(id);
                    const matchedNumber = storeNumbers.find((number) => number.id === id);
                    if (matchedNumber) {
                      setSendVia(matchedNumber.provider === 'meta' ? 'meta' : 'zapi');
                    }
                  }}
                />
              ) : selectedSendNumber ? (
                <Badge className="text-[10px] px-2 py-0.5 bg-[#00a884] text-white font-medium flex-shrink-0">
                  {selectedSendNumber.label}
                </Badge>
              ) : null}

              {/* Tags */}
              {selectedConversation && !selectedConversation.isGroup && (
                <ContactTagsPopover phone={selectedPhone} compact />
              )}

              {/* Ações */}
              <div className="flex flex-wrap items-center justify-end gap-0.5 min-w-0 flex-1 basis-full sm:basis-auto ml-auto">
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-[#00a884]" onClick={() => openSideTool("checkout")} title="Gerar Link Checkout" disabled={requiresInstanceSelection}>
                  <CreditCard className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Checkout</span>
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-orange-500" onClick={() => openSideTool("boleto")} title="Gerar Boleto" disabled={requiresInstanceSelection}>
                  <FileText className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Boleto</span>
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-sky-600" onClick={() => openSideTool("reverse")} title="Etiqueta de logística reversa Correios" disabled={requiresInstanceSelection}>
                  <Truck className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Reversa</span>
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-emerald-600" onClick={() => openCentralLink("troca")} title="Link de troca da Central" disabled={requiresInstanceSelection}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Link troca</span>
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-rose-600" onClick={() => openCentralLink("devolucao")} title="Link de devolução da Central" disabled={requiresInstanceSelection}>
                  <Undo2 className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Link devolução</span>
                </Button>
                {selectedConversation && !selectedConversation.isGroup && (
                  <FinishSupportButton compact phone={selectedPhone} whatsappNumberId={selectedConvNumberId ?? null} />
                )}
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1" onClick={() => openSideTool("catalog")} title="Catálogo" disabled={requiresInstanceSelection}>
                  <ShoppingBag className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Catálogo</span>
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-amber-600 hover:text-amber-500" onClick={() => openSideTool("waitlist")} title="Aguardando produto">
                  <Package className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Aguarda</span>
                </Button>
                {selectedConversation && (
                  <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-muted-foreground hover:text-primary" onClick={() => openSideTool("export")} title="Exportar conversa em PDF">
                    <FileText className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Exportar PDF</span>
                  </Button>
                )}
                {selectedSendNumber?.provider === 'meta' && selectedChannel !== 'instagram' && selectedChannel !== 'messenger' && (
                  <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-violet-600 hover:text-violet-500" onClick={() => setShowSendTemplate(true)} title="Enviar Template Meta">
                    <FileText className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Template</span>
                  </Button>
                )}
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1" onClick={() => openSideTool("support")} title="Criar Suporte">
                  <HeadphonesIcon className="h-3.5 w-3.5" /><span className="hidden xl:inline">Criar Suporte</span>
                </Button>
                {viewMode === "lanes" && !selectedConversation?.isGroup && (
                  <TransferLaneMenu
                    currentLane={getManualLane(selectedPhone, selectedConvNumberId)}
                    hasManualMark={!!getManualLane(selectedPhone, selectedConvNumberId)}
                    onMove={(lane) => moveConversationLane(selectedPhone, selectedConvNumberId, lane)}
                    onFinish={() => setShowFinishDialog(true)}
                    onClearManual={() => laneMarks.clearLane(selectedPhone)}
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-xs gap-1 text-blue-500 hover:text-blue-400"
                  title="Transferir Conversa"
                  onClick={() => setShowTransferDialog(true)}
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Transferir</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-xs gap-1 text-muted-foreground hover:text-amber-600"
                  title="Arquivar Conversa"
                  onClick={async () => {
                    if (selectedPhone) {
                      const conv = conversations.find(c => c.phone === selectedPhone);
                      if (conv?.isArchived) {
                        await unarchiveConversation(selectedPhone);
                        toast.success("Conversa desarquivada");
                      } else {
                        await archiveConversation(selectedPhone, selectedSellerId || undefined);
                        toast.success("Conversa arquivada");
                        setSelectedPhone(null);
                        setMessages([]);
                      }
                    }
                  }}
                >
                  <Archive className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{conversations.find(c => c.phone === selectedPhone)?.isArchived ? 'Desarquivar' : 'Arquivar'}</span>
                </Button>
                {selectedConversation && !selectedConversation.isGroup && selectedChannel !== 'instagram' && selectedChannel !== 'messenger' && (
                  <BlockContactButton
                    phone={selectedPhone}
                    whatsappNumberId={messageBoundNumberId ?? selectedSendNumberId}
                    customerName={selectedConversation?.customerName}
                  />
                )}
                {selectedConversation && !selectedConversation.isGroup && (
                  <EraseContactButton
                    phone={selectedPhone}
                    instagramHandle={(selectedConversation as { instagram?: string | null })?.instagram ?? null}
                    customerName={selectedConversation?.customerName}
                    onErased={() => {
                      const erased = selectedPhone;
                      setConversations(prev => prev.filter(c => c.phone !== erased));
                      setSelectedPhone(null);
                      setMessages([]);
                    }}
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-xs gap-1 text-muted-foreground hover:text-destructive"
                  title="Finalizar Conversa"
                  onClick={() => setShowFinishDialog(true)}
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Finalizar</span>
                </Button>
              </div>
            </div>

            {selectedConversation && !selectedConversation.isGroup && selectedChannel !== "instagram" && selectedChannel !== "messenger" && (
              <CrossInstanceHistoryNotice
                phone={selectedPhone}
                currentNumberId={messageBoundNumberId}
                currentMessageCount={chatMessages.length}
                loading={messagesLoading}
                instances={metaNumbers.filter((n) => n.provider !== "instagram" && n.provider !== "messenger")}
                onView={(id) => {
                  setSelectedConvNumberId(id);
                  const n = metaNumbers.find((number) => number.id === id);
                  setSelectedSendNumberId(storeNumbers.some((number) => number.id === id) ? id : null);
                  if (n) setSendVia(n.provider === "meta" ? "meta" : "zapi");
                  loadMessages(selectedPhone, id);
                }}
              />
            )}

            {!selectedConversation?.isGroup && (
              <PendingCheckoutOrdersBar
                phone={selectedPhone}
                sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'}
                selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId}
                refreshKey={pendingOrdersRefresh}
              />
            )}

            <div className="relative flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">

              <ChatView
                messages={chatMessages}
                older={{ hasOlder, loadOlder, loading: loadingOlder }}
                archive={{
                  load: archiveLoader.load,
                  loading: archiveLoader.loading,
                  exhausted: archiveLoader.exhausted,
                  loadedCount: archiveLoader.messages.length,
                }}
                conversation={selectedConversation}
                newMessage={newMessage}
                onNewMessageChange={setNewMessage}
                onSendMessage={handleSendMessage}
                onSendAudio={handleSendAudio}
                onSendMedia={handleSendMedia}
                onDeleteMessage={handleDeleteMessage}
                onEditMessage={handleEditMessage}
                isSending={isSendingCurrent}
                hideTagsBar
                quotedMessage={quotedMessage}
                onQuoteMessage={setQuotedMessage}
                onCancelQuote={() => setQuotedMessage(null)}
                onExtraSent={() => loadMessages(selectedPhone, selectedConvNumberId)}
                onOpenParticipant={(phone) => {
                  const digits = String(phone || "").replace(/\D/g, "");
                  if (!digits) return;
                  const suffix = digits.slice(-8);
                  const match = mergedConversations.find(
                    (c) => !c.isGroup && String(c.phone || "").replace(/\D/g, "").slice(-8) === suffix,
                  );
                  handleSelectConversation(
                    match?.phone || digits,
                    match?.whatsapp_number_id ?? selectedConvNumberId,
                  );
                }}
              />
            </div>

          </div>

          {sideToolOpen && (
            <aside className="absolute inset-0 z-30 flex flex-col bg-card md:static md:z-auto md:h-full md:w-[35%] lg:w-[30%] md:shrink-0 md:border-l md:border-border/60">
              <div className={cn("flex h-11 shrink-0 items-center justify-between border-b border-border/60 px-2", !auxiliaryToolOpen && "md:hidden")}>
                <Button variant="ghost" size="sm" className="gap-1.5" onClick={closeSideTools}>
                  <ArrowLeft className="h-4 w-4" /> Voltar ao chat
                </Button>
                <Button variant="ghost" size="icon" className="md:hidden" aria-label="Fechar conversa" onClick={() => { resetSideTools(); setShowOrdersModal(false); setSelectedPhone(null); setSelectedConvKey(null); }}>
                  <X className="h-5 w-5" />
                </Button>
              </div>
              <div className="min-h-0 flex-1">
              {showOrdersModal && !auxiliaryToolOpen && <POSCustomerOrdersPanel
                phone={selectedPhone}
                customerName={selectedConversation?.customerName}
                photoUrl={contactPhotos[selectedPhone]}
                data={crmData}
                igLink={igLink && igLink.igUserId === selectedPhone && igLink.candidates.length > 0 ? {
                  chosen: igLink.chosen,
                  candidates: igLink.candidates,
                  onConfirm: (ph) => saveIgLink(ph, "confirmed"),
                  onReject: (ph) => saveIgLink(ph, "rejected"),
                  onOpenWhatsApp: (ph) => { void openWhatsAppForPhone(ph); },
                } : undefined}
                statusLabels={statusLabels}
                riskBadges={(customerChargebacks.length > 0 || customerExchanges.length > 0) ? <div className="flex flex-wrap gap-1">{customerExchanges.length > 0 && <CustomerExchangeBadge exchanges={customerExchanges} size="sm" />}{customerChargebacks.length > 0 && <CustomerChargebackBadge chargebacks={customerChargebacks} size="sm" />}</div> : null}
                liveOrderPanel={liveOrderRef ? <POSLiveOrderPanel orderId={liveOrderRef.orderId} eventId={liveOrderRef.eventId} eventName={liveOrderRef.eventName} /> : null}
                onVoucherChanged={(saleId, result) => setCrmData((old) => old ? { ...old, orders: old.orders.map((order) => order.id === saleId ? { ...order, totalPrice: result.total } : order) } : old)}
                renderOrderActions={(o) => o.kind === "pos_sale" ? <><div className="mb-1 flex flex-wrap gap-1"><Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => openCentralLink("troca", o.id)}>Link de troca</Button><Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => openCentralLink("devolucao", o.id)}>Link de devolução</Button></div><CustomerOrderActions saleId={o.id} saleLabel={`${o.orderName || "Venda"}${o.createdAt ? ` · ${new Date(o.createdAt).toLocaleDateString("pt-BR")}` : ""}`} saleTotal={o.totalPrice} hasMpPayment={o.hasMpPayment} mpPaymentError={o.mpPaymentError} sellerId={selectedSellerId} sellerName={selectedSellerName} customer={{ name: selectedConversation?.customerName || crmData?.name, phone: selectedPhone, cpf: crmData?.cpf, email: crmData?.email, unifiedId: crmData?.unifiedId }} chargebacks={customerChargebacks.filter((c) => c.pos_sale_id === o.id)} exchanges={exBySale(o.id)} onChanged={refreshRiskRegistries} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} /></> : null}
              />}
              {showCheckout && <POSWhatsAppCheckoutDialog embedded open onOpenChange={(value) => { if (!value) { closeSideTools(); setPendingOrdersRefresh((n) => n + 1); } }} storeId={storeId} phone={selectedPhone} customerName={selectedConversation?.customerName} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} />}
              {showPix && <POSWhatsAppPixDialog embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} storeId={storeId} phone={selectedPhone} customerName={selectedConversation?.customerName} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} />}
              {showBoleto && <POSGenerateBoletoDialog embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} storeId={storeId} phone={selectedPhone} customerName={selectedConversation?.customerName} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} />}
              {showReverse && <NewExchangePicker open customerPhone={selectedPhone} sellerId={selectedSellerId || undefined} onCancel={closeSideTools} onDone={() => { closeSideTools(); refreshRiskRegistries(); }} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} />}
              {showCatalog && <POSProductCatalogSender embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} storeId={storeId} phone={selectedPhone} sendVia={(selectedSendNumber?.provider as 'meta' | 'zapi' | 'uazapi' | 'wasender') ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} />}
              {showWaitlistDialog && <ProductWaitlistDialog embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} phone={selectedPhone} customerName={selectedConversation?.customerName} whatsappNumberId={selectedConvNumberId} storeId={storeId === "expedition" ? null : storeId} sellerName={selectedSellerName} onSaved={() => waitlist.refresh()} />}
              {showExportDialog && selectedConversation && <ExportConversationDialog embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} conversation={selectedConversation} />}
              {centralLinkTool && selectedPhone && <CentralLinkPanel key={`${centralLinkTool.type}-${centralLinkTool.saleId ?? ""}`} phone={selectedPhone} customerName={selectedConversation?.customerName} type={centralLinkTool.type} saleId={centralLinkTool.saleId} sendVia={selectedSendNumber?.provider ?? 'zapi'} selectedNumberId={selectedSendNumber?.id ?? selectedSendNumberId} onDone={closeSideTools} />}
              {showSupportPanel && <CreateSupportTicketDialog embedded open onOpenChange={(v) => { if (!v) closeSideTools(); }} phone={selectedPhone} customerName={selectedConversation?.customerName} onCreated={() => { closeSideTools(); if (viewMode === "lanes") moveConversationLane(selectedPhone, selectedConvNumberId, "support"); }} />}
              </div>
            </aside>
          )}
          </>
          );
          if (viewMode !== "lanes" || embeddedInDialog) return chatPanel;
          // Visão em Linhas: o chat abre em janela por cima das linhas, exceto quando já está em um Dialog externo.
          return (
            <Dialog open onOpenChange={(o) => { if (!o) { setSelectedPhone(null); setSelectedConvKey(null); } }}>
              <DialogContent className={cn(
                "w-[96vw] h-[88vh] p-0 gap-0 overflow-hidden border bg-background shadow-2xl block [&>button]:hidden",
                sideToolOpen ? "max-w-[1480px] sm:max-w-[1480px]" : "max-w-5xl sm:max-w-5xl",
              )}>
                <div className="flex h-full w-full min-h-0 bg-background">{chatPanel}</div>
              </DialogContent>
            </Dialog>
          );
        })() : viewMode === "lanes" ? null : (
          <div className="relative hidden md:flex flex-1 items-center justify-center bg-[#f0f2f5] dark:bg-[#222e35]">
            <ProductArrivalCard
              arrived={waitlist.arrived}
              onOpenConversation={handleSelectConversation}
              onDismiss={waitlist.markNotified}
            />
            <div className="flex flex-col items-center text-center text-[#667781]">
              <AttendantNudgeCard
                conversations={conversationsFlagged}
                variant="inline"
                arrivedCount={waitlist.arrivedCount}
                onShowAwaiting={() => setStatusFilter("awaiting_reply")}
                onShowFollowups={() => setStatusFilter("awaiting_customer")}
                onShowArrived={() => setStatusFilter("awaiting_product")}
              />
              <MessageCircle className="h-16 w-16 mx-auto mb-4 mt-6 opacity-30" />
              <p className="text-lg font-light">Selecione uma conversa</p>
              <p className="text-sm mt-1">para começar a atender</p>
            </div>
          </div>
        )}
      </div>
      </>
      )}

      {/* Send Template Dialog */}
      {selectedPhone && selectedSendNumber?.provider === 'meta' && (
        <POSSendTemplateDialog
          open={showSendTemplate}
          onOpenChange={setShowSendTemplate}
          phone={selectedPhone}
          customerName={selectedConversation?.customerName}
          whatsappNumberId={selectedSendNumberId}
        />
      )}

      {/* New Conversation Dialog */}
      <NewConversationDialog
        open={showNewConversation}
        onOpenChange={setShowNewConversation}
        instances={storeNumbers}
        onConversationCreated={(phone, whatsappNumberId) => {
          handleSelectConversation(phone, whatsappNumberId);
        }}
      />

      {/* Publicar Status (uazapi) */}
      <POSStatusDialog
        open={showStatusDialog}
        onOpenChange={setShowStatusDialog}
        numbers={storeNumbers}
      />


      {/* Seller Gate */}
      <POSWhatsAppSellerGate
        storeId={storeId}
        open={showSellerGate && !selectedSellerId}
        onSellerSelected={(id, name, linkedUserId) => {
          setSelectedSellerId(id);
          setSelectedSellerName(name);
          setSellerLinkedUserId(linkedUserId);
          sessionStorage.setItem(sellerKey, id);
          sessionStorage.setItem(sellerNameKey, name);
          if (linkedUserId) sessionStorage.setItem(sellerLinkedKey, linkedUserId);
          else sessionStorage.removeItem(sellerLinkedKey);
          setShowSellerGate(false);
          setShowDashboard(true);
          toast.success(`Vendedora: ${name}`);
          setShowTaskPopup(true);
        }}
        onSkip={() => setShowSellerGate(false)}
      />

      {/* Escolha da versão visual (só na 1ª vez neste aparelho, após escolher a vendedora) */}
      <POSWhatsAppViewModeDialog
        open={viewMode === null && !(showSellerGate && !selectedSellerId) && !showDashboard}
        onChoose={(mode) => {
          setViewMode(mode);
          saveViewMode(storeId, mode);
        }}
      />


      {selectedSellerId && (
        <SellerTaskReminderPopup
          open={showTaskPopup}
          onClose={() => {
            setShowTaskPopup(false);
          }}
          storeId={storeId}
          sellerId={selectedSellerId}
          sellerName={selectedSellerName || ""}
          onOpenWhatsApp={(phone) => { setSelectedPhone(phone); }}
        />
      )}


      {/* Finish Conversation Dialog */}
      <POSFinishConversationDialog
        open={showFinishDialog}
        onOpenChange={setShowFinishDialog}
        onFinish={async (reason, extras) => {
          if (selectedPhone) {
            // Resposta IMEDIATA: fecha o diálogo e marca como finalizada na
            // hora; a gravação segue em segundo plano (o cache já é otimista).
            setConversations(prev => prev.map(c =>
              c.phone === selectedPhone && (c.whatsapp_number_id ?? null) === (selectedConvNumberId ?? null) ? { ...c, isFinished: true } : c
            ));
            setShowFinishDialog(false);
            toast.success("Conversa finalizada");

            finishConversation(selectedPhone, reason, selectedSellerId || undefined, {
              ...extras,
              whatsappNumberId: selectedConvNumberId || null,
            }).catch((e) => {
              console.error('[finish] failed', e);
              toast.error('Não foi possível finalizar a conversa');
            });
            
            // Auto-send Review+Referral link when reason is 'compra' AND client actually purchased.
            const conv = conversations.find(c => c.phone === selectedPhone);
            if (reason === 'compra' && (extras as any)?.purchased === true) {
              const cashbackVal = (extras as any)?.cashback_value || (extras as any)?.cashback || 0;
              const saleVal = (extras as any)?.saleValue || (extras as any)?.sale_value || 0;
              supabase.functions.invoke('review-send-link', {
                body: {
                  phone: selectedPhone,
                  customer_name: (conv as any)?.contact_name || (conv as any)?.name || null,
                  store_id: storeId,
                  store_phone: (conv as any)?.whatsapp_number_phone || null,
                  cashback_value: cashbackVal,
                  sale_value: saleVal,
                  whatsapp_number_id: conv?.whatsapp_number_id || null,
                },
              }).then(res => {
                if ((res.data as any)?.success) toast.success('Link de avaliação enviado 💛');
              }).catch(() => {});
            }

            // Cliente NÃO comprou → convida para o Grupo VIP.
            if (reason === 'compra' && (extras as any)?.purchased === false) {
              const vipMessage =
                'Dessa vez não finalizamos uma compra, mas sabemos que no futuro dará certo ☺️\n\n' +
                '*Enquanto isso entre em nosso Grupo Vip* 👇\n\n' +
                'https://checkout.bananacalcados.com.br/vip/vips-lojafisicas\n\n' +
                'No grupo VIP temos sempre oportunidades e lançamentos antecipados 💕';
              const numberId = conv?.whatsapp_number_id || selectedConvNumberId || null;
              const numberRec =
                metaNumbers.find((n) => n.id === numberId) ||
                storeNumbers.find((n) => n.id === numberId) ||
                selectedSendNumber ||
                null;
              posSendText({
                provider: (numberRec as any)?.provider || null,
                phone: selectedPhone,
                message: vipMessage,
                numberId,
              }).then(() => {
                toast.success('Convite para o Grupo VIP enviado 💜');
              }).catch((e) => {
                console.error('[finish/vip-invite] send failed', e);
                toast.error('Não foi possível enviar o convite VIP');
              });
            }

            // Deactivate any active followup for this phone
            supabase.from('chat_payment_followups')
              .update({ is_active: false, completed_at: new Date().toISOString() } as any)
              .eq('phone', selectedPhone)
              .eq('is_active', true)
              .then(() => {});

            setSelectedPhone(null);
            setMessages([]);
          }
        }}
      />

      {/* Transfer Conversation Dialog */}
      {selectedPhone && (
        <TransferConversationDialog
          open={showTransferDialog}
          onOpenChange={setShowTransferDialog}
          phone={selectedPhone}
          whatsappNumberId={selectedConvNumberId}
          customerName={selectedConversation?.customerName}
          currentAssignedTo={getAssignedTo(selectedConvKey || '')}
          onTransferred={() => {
            toast.success("Conversa transferida!");
          }}
        />
      )}
      {/* Bulk Finish Dialog */}
      <POSFinishConversationDialog
        open={showBulkFinishDialog}
        onOpenChange={setShowBulkFinishDialog}
        onFinish={async (reason, extras) => {
          // A mesma opção de finalização escolhida vale para todas as conversas.
          // Uma única gravação em lote (em vez de uma por conversa) + um único
          // re-render da lista.
          const finishedSet = new Set(bulkFinishPhones.map(t => `${t.phone}|${t.numberId ?? ''}`));
          try {
            await finishConversationsBulk(
              bulkFinishPhones.map((t) => ({ phone: t.phone, whatsappNumberId: t.numberId })),
              reason,
              selectedSellerId || undefined,
              (extras || {}) as any,
            );
          } catch (e) {
            console.error('[bulk-finish] failed', e);
            toast.error('Não foi possível finalizar algumas conversas');
            return;
          }
          setConversations(prev => prev.map(c =>
            finishedSet.has(`${c.phone}|${c.whatsapp_number_id ?? ''}`) && !c.isFinished ? { ...c, isFinished: true } : c
          ));
          setShowBulkFinishDialog(false);
          toast.success(`${bulkFinishPhones.length} conversa${bulkFinishPhones.length !== 1 ? 's' : ''} finalizada${bulkFinishPhones.length !== 1 ? 's' : ''}`);
          setBulkFinishPhones([]);
        }}
      />
      {/* Bulk Message Dialog */}
      <BulkMessageDialog
        open={showBulkMessageDialog}
        onOpenChange={setShowBulkMessageDialog}
        recipients={bulkMessageRecipients}
        onDone={() => setBulkMessageRecipients([])}
      />
    </div>
  );
}
