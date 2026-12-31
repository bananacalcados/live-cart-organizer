import { categoryInfo } from "@/lib/marketing/templateGate";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { ContactCardMessage } from "@/components/chat/ContactCardMessage";
import { parseContactCards } from "@/lib/chat/contactCard";
import { useNavigate } from "react-router-dom";
import {
  Search, Phone, Users, MessageCircle, Filter, ArrowLeft,
  Send, Mic, Image, Video, Paperclip, X, Check, CheckCheck,
  Clock, Camera, Plus, Smile, MoreVertical, ChevronDown, Square,
  FileText, UserPlus, Pencil, PhoneOff, CreditCard, QrCode, ShoppingBag, ArrowRightLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { format, isToday, isYesterday } from "date-fns";
import { ptBR } from "date-fns/locale";
import { supabase } from "@/integrations/supabase/client";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { resolveChatContacts, invalidateChatContactsCache } from "@/lib/chatContactsCache";
import { useWaMessageBroadcast } from "@/hooks/useWaMessageBroadcast";
import { useConversationRowsSync, conversationRowKey, isSameOpenPhone } from "@/lib/chat/conversationSync";
import { useWaListSyncConfig, useWaListEventSync, fullResyncMsOf } from "@/lib/chat/waListSync";
import { WaReconnectingNotice } from "@/components/chat/WaReconnectingNotice";
import { CONVERSATION_LIST_REFRESH_WINDOW_MS, shouldRefreshConversationList } from "@/lib/chat/conversationListRefresh";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import { useCustomerStore } from "@/stores/customerStore";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { useWhatsAppViewStore } from "@/stores/whatsappViewStore";
import { uploadMediaToStorage } from "@/components/MediaAttachmentPicker";
import { EmojiPickerButton } from "@/components/EmojiPickerButton";
import { toast } from "sonner";
import { useSupportPhones } from "@/hooks/useSupportPhones";
import { Message, Conversation, ChatFilter, ConversationStatusFilter } from "@/components/chat/ChatTypes";
import { useConversationEnrichment } from "@/hooks/useConversationEnrichment";
import { getFinishedAtFor } from "@/lib/finishedConversationsCache";
import { useCrmPhoneLookup } from "@/hooks/useCrmPhoneLookup";
import { useCurrentUserId } from "@/hooks/useCurrentUserId";
import { STAGES } from "@/types/order";
import { WhatsAppMediaAttachment } from "@/components/chat/WhatsAppMediaAttachment";
import { InstagramReferralCard } from "@/components/chat/InstagramReferralCard";
import { InstagramWindowStatus } from '@/components/chat/InstagramWindowStatus';
import { usePurchaseBan } from '@/hooks/usePurchaseBan';
import { PurchaseBanBanner, PurchaseBanControls, PurchaseBanWatermark } from '@/components/chat/PurchaseBanControls';
import { QuotedMessagePreview, QuotedMessageData } from "@/components/chat/QuotedMessagePreview";
import { QuotedMessageBubble } from "@/components/chat/QuotedMessageBubble";
import { POSFinishConversationDialog } from "@/components/pos/POSFinishConversationDialog";
import { POSWhatsAppCheckoutDialog } from "@/components/pos/POSWhatsAppCheckoutDialog";
import { POSWhatsAppPixDialog } from "@/components/pos/POSWhatsAppPixDialog";
import { POSProductCatalogSender } from "@/components/pos/POSProductCatalogSender";
import { TransferConversationDialog } from "@/components/chat/TransferConversationDialog";
import { AgentFilterSelector } from "@/components/chat/AgentFilterSelector";
import { MultiInstanceFilter } from "@/components/chat/MultiInstanceFilter";
import { AutoReplySettings } from "@/components/chat/AutoReplySettings";
import { AiTransferBell } from "@/components/chat/AiTransferBell";
import { AttendantMetrics } from "@/components/chat/AttendantMetrics";
import { useConversationAssignments } from "@/hooks/useConversationAssignments";
import { SpellSuggestionBar } from "@/components/chat/SpellSuggestionBar";
import { ComposerRuleBar } from "@/components/chat/ComposerRuleBar";
import { AttendantNudgeCard } from "@/components/chat/AttendantNudgeCard";
import { useSpellAssist } from "@/hooks/useSpellAssist";
import { useComposerNudges } from "@/hooks/useComposerNudges";
import { capitalizeSentences } from "@/lib/spellAssist/capitalize";
import { applySuggestion } from "@/lib/spellAssist/dictionary";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";

// ── Status icon helper ──
function StatusIcon({ status }: { status: string | null }) {
  switch (status) {
    case 'sending': return <Clock className="h-3 w-3 text-[#ffffff99]" />;
    case 'sent': return <Check className="h-3 w-3 text-[#ffffff99]" />;
    case 'delivered': return <CheckCheck className="h-3 w-3 text-[#ffffff99]" />;
    case 'read': return <CheckCheck className="h-3 w-3 text-[#53bdeb]" />;
    case 'failed': return <X className="h-3 w-3 text-red-400" />;
    default: return <Check className="h-3 w-3 text-[#ffffff99]" />;
  }
}

// ── Media in message bubble ──
function MessageMedia({ msg }: { msg: Message }) {
  return (
    <WhatsAppMediaAttachment
      mediaUrl={msg.media_url}
      mediaType={msg.media_type}
      message={msg.message}
      direction={msg.direction}
      imageClassName="max-w-full rounded-md mb-1"
      imageStyle={{ maxHeight: 280 }}
      videoClassName="max-w-full rounded-md mb-1"
      videoStyle={{ maxHeight: 280 }}
      audioClassName="w-full mb-1"
      documentClassName="mb-1 rounded-md bg-black/5 p-2"
      pdfClassName="w-full h-72 rounded-md border border-border bg-background mb-2"
    />
  );
}

// ── Format helpers ──
function formatConvTime(date: Date) {
  if (isToday(date)) return format(date, 'HH:mm', { locale: ptBR });
  if (isYesterday(date)) return 'Ontem';
  return format(date, 'dd/MM', { locale: ptBR });
}

function getMediaType(file: File): 'image' | 'audio' | 'video' | 'document' {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('video/')) return 'video';
  return 'document';
}

// ── Meta Template interface ──
interface MetaTemplate {
  name: string;
  language: string;
  status: string;
  category: string;
  components: Array<{
    type: string;
    text?: string;
    format?: string;
    example?: { header_handle?: string[]; body_text?: string[][] };
    buttons?: Array<{ type: string; text: string; url?: string; phone_number?: string }>;
  }>;
}


export default function ChatPage() {
  const navigate = useNavigate();
  const currentUserId = useCurrentUserId();

  // Esconde o botão flutuante de tarefas enquanto o chat de WhatsApp está aberto.
  useEffect(() => {
    const { enter, leave } = useWhatsAppViewStore.getState();
    enter();
    return () => leave();
  }, []);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [stickyConversationKeys, setStickyConversationKeys] = useState<Set<string>>(new Set());
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);
  const [selectedConvNumberId, setSelectedConvNumberId] = useState<string | null | undefined>(undefined);
  const [selectedConvKey, setSelectedConvKey] = useState<string | null>(null);
  const [selectedConvChannel, setSelectedConvChannel] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const { suggestions: spellSuggestions, dismiss: dismissSpell, addToDictionary: addSpellWord } =
    useSpellAssist(newMessage);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [numberFilter, setNumberFilter] = useState<string>('all');
  const [multiInstanceFilter, setMultiInstanceFilter] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<ConversationStatusFilter>('all');

  // Derivações primitivas: com filtro multi-instância ativo a busca SEMPRE cobre
  // todas as instâncias (o filtro é aplicado na memória), então selecionar uma
  // conversa (que seta numberFilter) não refaz a RPC nem tira instâncias da lista.
  const useMulti = multiInstanceFilter.length > 0;
  const effectiveNumberId = (!useMulti && numberFilter !== 'all') ? numberFilter : null;
  const needsDispatch = statusFilter === 'dispatch';

  // Linhas cruas: carga completa ao abrir/trocar parâmetros/10 min; recargas
  // seguintes são INCREMENTAIS (só o que mudou). Watermarks separados.
  // Interruptor app_settings.wa_list_sync_mode ("legacy" padrão | "event").
  const listSyncCfg = useWaListSyncConfig();
  const listEventMode = listSyncCfg?.mode === 'event';
  const listFullResyncMs = listEventMode ? fullResyncMsOf(listSyncCfg) : undefined;
  const regularSync = useConversationRowsSync({ enabled: true, numberId: effectiveNumberId, dispatchOnly: false, fullResyncMs: listFullResyncMs });
  const dispatchSync = useConversationRowsSync({ enabled: needsDispatch, numberId: effectiveNumberId, dispatchOnly: true, fullResyncMs: listFullResyncMs });
  /** União regular + disparos (regular vence em chave repetida). A lista exibida é DERIVADA na memória. */
  const rawRows = useMemo(() => {
    const reg = regularSync.rows;
    const disp = dispatchSync.rows;
    if (disp.length === 0) return reg;
    const keys = new Set(reg.map(conversationRowKey));
    return [...reg, ...disp.filter((r: any) => !keys.has(conversationRowKey(r)))];
  }, [regularSync.rows, dispatchSync.rows]);
  const [supportFilterActive, setSupportFilterActive] = useState(false);
  const [chatContacts, setChatContacts] = useState<Record<string, string>>({});
  const [editingName, setEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");

  // Templates
  const [showTemplateDialog, setShowTemplateDialog] = useState(false);
  const [templates, setTemplates] = useState<MetaTemplate[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<MetaTemplate | null>(null);
  const [templateParamValues, setTemplateParamValues] = useState<string[]>([]);
  const [showNewChatDialog, setShowNewChatDialog] = useState(false);
  const [newChatPhone, setNewChatPhone] = useState("");

  // Chat action dialogs
  const [showFinishDialog, setShowFinishDialog] = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  const [showPix, setShowPix] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showTransferDialog, setShowTransferDialog] = useState(false);

  // Quote/reply
  const [quotedMessage, setQuotedMessage] = useState<QuotedMessageData | null>(null);
  const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);

  const [selectedMedia, setSelectedMedia] = useState<{ file: File; type: 'image' | 'audio' | 'video' | 'document'; previewUrl: string } | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  // Audio recording
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<NodeJS.Timeout | null>(null);
  const activeConversationRef = useRef<{ phone: string | null; numberId: string | null | undefined }>({
    phone: null,
    numberId: undefined,
  });

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const { orders, setHasUnreadMessages } = useDbOrderStore();
  const { customers } = useCustomerStore();
  const { numbers, fetchNumbers, selectedNumberId, setSelectedNumberId } = useWhatsAppNumberStore();
  const { enrichConversations, finishConversation, finishedAtByPhone, archivedPhones, awaitingPaymentPhones, resolveAiTransfer } = useConversationEnrichment();
  const { hasActiveSupport, supportCount } = useSupportPhones();
  const { isAdmin, filterByAssignment, viewAsUserId, setViewAsUserId, getAssignedTo, getAssignedName, assignConversation } = useConversationAssignments();

  // Profiles cache for sender names
  const [profilesMap, setProfilesMap] = useState<Record<string, string>>({});
  useEffect(() => {
    supabase.from("profiles").select("user_id, display_name").then(({ data }) => {
      if (data) {
        const map: Record<string, string> = {};
        data.forEach((p: any) => { if (p.user_id && p.display_name) map[p.user_id] = p.display_name; });
        setProfilesMap(map);
      }
    });
  }, []);
  // CRM phone lookup for conversation names
  // Derivado das linhas cruas com chave estável: só muda quando o CONJUNTO de telefones muda.
  const conversationPhonesKey = useMemo(
    () => Array.from(new Set(rawRows.map((r: any) => r.phone as string).filter(Boolean))).join('|'),
    [rawRows],
  );
  const conversationPhones = useMemo(
    () => (conversationPhonesKey ? conversationPhonesKey.split('|') : []),
    [conversationPhonesKey],
  );
  const { crmMap, deleteWhatsApp } = useCrmPhoneLookup(conversationPhones);

  // ── Fetch numbers and contacts on mount ──
  useEffect(() => { fetchNumbers(); }, [fetchNumbers]);

  // Map whatsapp_number_id -> @username das contas de Instagram (rotula cada DM).
  const igUsernameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of numbers) {
      if (n.provider === 'instagram' && n.instagram_username) {
        map[n.id] = n.instagram_username;
      }
    }
    return map;
  }, [numbers]);
  
  // Resolve nomes de contato APENAS dos telefones visíveis (evita ler a tabela inteira).
  useEffect(() => {
    if (conversationPhones.length === 0) return;
    let alive = true;
    const loadContacts = async () => {
      const { names } = await resolveChatContacts(conversationPhones);
      if (!alive) return;
      // Só cria objeto novo se algum nome realmente mudou (evita remontar a lista à toa).
      setChatContacts(prev => {
        const changed = Object.entries(names).some(([k, v]) => prev[k] !== v);
        return changed ? { ...prev, ...names } : prev;
      });
    };
    loadContacts();
    return () => { alive = false; };
  }, [conversationPhones]);

  const getContactName = useCallback((phone: string): string | null => {
    return chatContacts[phone] || null;
  }, [chatContacts]);

  const getConversationKey = useCallback((conversation: Pick<Conversation, 'conversationKey' | 'phone' | 'whatsapp_number_id'>) => {
    return conversation.conversationKey || `${conversation.phone}__${conversation.whatsapp_number_id || 'none'}`;
  }, []);

  useEffect(() => {
    activeConversationRef.current = {
      phone: selectedPhone,
      numberId: selectedConvNumberId,
    };
  }, [selectedPhone, selectedConvNumberId]);

  const saveContactName = async (phone: string, customName: string) => {
    await supabase
      .from('chat_contacts')
      .upsert({ phone, custom_name: customName || null }, { onConflict: 'phone' });
    invalidateChatContactsCache(phone);
    setChatContacts(prev => {
      const next = { ...prev };
      if (customName) next[phone] = customName;
      else delete next[phone];
      return next;
    });
    setEditingName(false);
  };

  // ── Helper to map RPC rows to Conversation objects ──
  const mapRowsToConvs = useCallback((rows: any[]) => {
    const convs: Conversation[] = [];
    const phoneMessages = new Map<string, { direction: string }[]>();
    for (const row of rows) {
      const phone = row.phone;
      const rowNumberId = row.whatsapp_number_id || null;
      const convKey = `${phone}__${rowNumberId || 'none'}`;
      const order = orders.find(o => o.customer?.whatsapp?.replace(/\D/g, '') === phone.replace(/\D/g, ''));
      const customer = customers.find(c => c.whatsapp?.replace(/\D/g, '') === phone.replace(/\D/g, ''));
      const isGroup = row.is_group || phone.includes('@g.us') || phone.includes('-');

      const msgs: { direction: string }[] = [{ direction: row.direction }];
      if (row.has_outgoing && row.direction === 'incoming') {
        msgs.push({ direction: 'outgoing' });
      }
      phoneMessages.set(convKey, msgs);

      const senderNameFromRPC = row.sender_name || null;
      convs.push({
        phone,
        lastMessage: row.last_message,
        lastMessageAt: new Date(row.last_message_at),
        unreadCount: Number(row.unread_count),
        customerName: getContactName(phone) || senderNameFromRPC || crmMap.get(phone)?.name || order?.customer?.instagram_handle || customer?.instagram_handle,
        isGroup,
        hasUnansweredMessage: row.direction === 'incoming',
        stage: order?.stage,
        customerId: order?.customer_id || customer?.id,
        customerTags: customer?.tags,
        whatsapp_number_id: rowNumberId,
        isDispatchOnly: row.is_dispatch_only || false,
        channel: (row as any).channel || null,
      });
    }
    return { convs, phoneMessages };
  }, [orders, customers, getContactName, crmMap]);

  const { loadIncremental: regularIncremental } = regularSync;
  const { loadIncremental: dispatchIncremental } = dispatchSync;
  /** Recarga INCREMENTAL (broadcast / onTransferred). */
  const loadConversations = useCallback(() => {
    void regularIncremental();
    void dispatchIncremental();
  }, [regularIncremental, dispatchIncremental]);

  // Monta a lista na MEMÓRIA a partir das linhas cruas (sem rede). Nomes, CRM,
  // finalizadas/arquivadas/pagamento e atribuições só remontam — não refazem a RPC.
  // Fica num efeito (e não useMemo) porque enrichConversations chama ensureFinished.
  useEffect(() => {
    const rows = multiInstanceFilter.length > 0
      ? rawRows.filter((row: any) => multiInstanceFilter.includes(row.whatsapp_number_id))
      : rawRows;
    const { convs, phoneMessages } = mapRowsToConvs(rows);
    setConversations(filterByAssignment(enrichConversations(convs, phoneMessages)));
  }, [rawRows, multiInstanceFilter, mapRowsToConvs, enrichConversations, filterByAssignment]);

  // New WhatsApp messages: broadcast-based (postgres_changes was removed
  // from this table to cut DB CPU). See useWaMessageBroadcast.
  // The OPEN conversation refetches immediately (client replies appear at once);
  // the heavy conversation LIST reload is debounced to coalesce bursts.
  useWaMessageBroadcast(() => {
    const active = activeConversationRef.current;
    if (active.phone) loadMessages(active.phone, false, active.numberId);
  }, { filter: (p) => isSameOpenPhone(p?.phone, activeConversationRef.current.phone) });
  // Modo antigo: recarga com janela de 4 s.
  useWaMessageBroadcast(() => {
    loadConversations();
  }, {
    debounceMs: CONVERSATION_LIST_REFRESH_WINDOW_MS,
    filter: (p) => !listEventMode && shouldRefreshConversationList(p),
  });
  // Modo por evento: incremental na hora (coalescida) + ressincronização ao
  // reconectar/voltar aba/internet/acordar. Sem relógio de recarga.
  useWaListEventSync({
    active: listEventMode,
    refresh: () => Promise.all([regularIncremental(), dispatchIncremental()]),
    filter: shouldRefreshConversationList,
  });

  // Status updates (✓✓ azul) no longer broadcast — lightweight refetch
  // of the OPEN conversation every 15s keeps the ticks reasonably fresh.
  useEffect(() => {
    const interval = setInterval(() => {
      const active = activeConversationRef.current;
      if (active.phone) loadMessages(active.phone, false, active.numberId);
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  // (Re-enriquecimento por finalizadas/arquivadas/pagamento agora acontece na derivação acima.)

  // ── Load messages for a phone (paginated) ──
  const PAGE_SIZE = 50;

  const loadMessages = async (phone: string, loadMore = false, numberId?: string | null) => {
    if (loadMore) setIsLoadingMore(true);
    else setIsLoadingMessages(true);

    const offset = loadMore ? messages.length : 0;

    // Tracks whether we're already reading from the archive (older history)
    const fromArchive = loadMore && (messages[0] as any)?.__from_archive === true;
    const tableName = fromArchive ? 'whatsapp_messages_archive' : 'whatsapp_messages';

    let query = supabase
      .from(tableName as any)
      .select('*')
      .eq('phone', phone)
      .order('created_at', { ascending: false })
      .range(fromArchive ? offset - 0 : offset, (fromArchive ? offset - 0 : offset) + PAGE_SIZE - 1);

    if (numberId !== undefined) {
      if (numberId) {
        query = query.eq('whatsapp_number_id', numberId);
      } else {
        query = query.is('whatsapp_number_id', null);
      }
    }

    let { data, error } = await query;

    // Active table exhausted: switch to archive transparently
    if (!error && (!data || data.length < PAGE_SIZE) && !fromArchive && loadMore) {
      const remaining = PAGE_SIZE - (data?.length || 0);
      let archiveQuery = supabase
        .from('whatsapp_messages_archive' as any)
        .select('*')
        .eq('phone', phone)
        .order('created_at', { ascending: false })
        .range(0, remaining - 1);
      if (numberId !== undefined) {
        if (numberId) archiveQuery = archiveQuery.eq('whatsapp_number_id', numberId);
        else archiveQuery = archiveQuery.is('whatsapp_number_id', null);
      }
      const { data: archData } = await archiveQuery;
      if (archData && archData.length > 0) {
        const tagged = archData.map((m: any) => ({ ...m, __from_archive: true }));
        data = [...(data || []), ...tagged];
      }
    }

    if (!error && data) {
      const sorted = [...(data as any[])].reverse() as Message[];
      if (loadMore) {
        setMessages(prev => [...sorted, ...prev]);
      } else {
        setMessages(sorted);
      }
      setHasMoreMessages(data.length === PAGE_SIZE);
    }

    if (loadMore) setIsLoadingMore(false);
    else setIsLoadingMessages(false);
  };

  // ── Select conversation ──
  const handleSelectConversation = (conv: Conversation) => {
    const phone = conv.phone;
    const numberId = conv.whatsapp_number_id;
    const conversationKey = getConversationKey(conv);
    setSelectedPhone(phone);
    setSelectedConvNumberId(numberId);
    setSelectedConvKey(conversationKey);
    setStickyConversationKeys(prev => {
      if (prev.has(conversationKey)) return prev;
      const next = new Set(prev);
      next.add(conversationKey);
      return next;
    });
    setSelectedConvChannel(conv.channel || null);
    loadMessages(phone, false, numberId);
    const order = orders.find(o => o.customer?.whatsapp?.replace(/\D/g, '') === phone.replace(/\D/g, ''));
    if (order) setHasUnreadMessages(order.id, false);
    // Auto-route: lock to the instance
    if (numberId) {
      setNumberFilter(numberId);
      setSelectedNumberId(numberId);
    }
  };

  // ── Scroll on new messages ──
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ── File select ──
  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const { getMaxSizeForType, getMaxSizeLabel, getMediaTypeLabel } = await import('@/constants/mediaLimits');
    if (file.size > getMaxSizeForType(file.type)) { toast.error(`${getMediaTypeLabel(file.type)} muito grande. O limite é ${getMaxSizeLabel(file.type)}.`); return; }
    setSelectedMedia({ file, type: getMediaType(file), previewUrl: URL.createObjectURL(file) });
    event.target.value = '';
  };

  // ── Audio recording ──
  const startRecording = async () => {
    try {
      const { getAudioMimeType, getAudioExtension, getAudioContentType } = await import('@/lib/audioRecorder');
      const mimeType = getAudioMimeType();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      audioChunksRef.current = [];
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
        setRecordingDuration(0);
        const ct = getAudioContentType(mimeType);
        const ext = getAudioExtension(mimeType);
        const audioBlob = new Blob(audioChunksRef.current, { type: ct });
        const audioFile = new File([audioBlob], `audio-${Date.now()}.${ext}`, { type: ct });
        setSelectedMedia({ file: audioFile, type: 'audio', previewUrl: URL.createObjectURL(audioBlob) });
        setIsRecording(false);
      };
      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(250);
      setIsRecording(true);
      setRecordingDuration(0);
      recordingTimerRef.current = setInterval(() => setRecordingDuration(d => d + 1), 1000);
    } catch { toast.error('Não foi possível acessar o microfone'); }
  };

  const stopRecording = () => { mediaRecorderRef.current?.stop(); };

  const cancelRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop());
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    setIsRecording(false);
    setRecordingDuration(0);
    audioChunksRef.current = [];
  };

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // ── Determine if using Meta API ──
  const getActiveNumberId = (): string | null => {
    // If a conversation is selected, respect its instance (null = Z-API)
    if (selectedConvNumberId !== undefined) return selectedConvNumberId;
    return numberFilter !== 'all' ? numberFilter : (selectedNumberId || null);
  };

  const isMetaNumber = (): boolean => {
    const numId = getActiveNumberId();
    if (!numId) return false;
    return numbers.some(n => n.id === numId && n.provider === 'meta');
  };

  // Roteia pelo provedor real da instância travada na conversa: uazapi, wasender ou zapi.
  const nonMetaSendFn = (provider: string | undefined, media: boolean) =>
    provider === 'uazapi'
      ? (media ? 'uazapi-send-media' : 'uazapi-send-message')
      : provider === 'wasender'
        ? (media ? 'wasender-send-media' : 'wasender-send-message')
        : (media ? 'zapi-send-media' : 'zapi-send-message');

  const sendViaNonMeta = async (
    phone: string,
    message: string,
    media?: { url: string; type: string; caption?: string },
  ): Promise<{ success: boolean; messageId?: string }> => {
    const numberId = getActiveNumberId();
    const provider = numbers.find((n) => n.id === numberId)?.provider;
    const body = media
      ? { phone, mediaUrl: media.url, mediaType: media.type, caption: media.caption, whatsapp_number_id: numberId, quotedMessageId: quotedMessage?.message_id || undefined }
      : { phone, message, whatsapp_number_id: numberId, quotedMessageId: quotedMessage?.message_id || undefined };
    const { data, error } = await supabase.functions.invoke(nonMetaSendFn(provider, !!media), { body });
    if (error || !data?.success) {
      const details = error instanceof FunctionsHttpError
        ? await error.context.text()
        : (error?.message || data?.error || 'instância indisponível');
      toast.error(`Não foi possível enviar pela instância desta conversa: ${String(details).slice(0, 200)}`);
      return { success: false };
    }
    return { success: true, messageId: data?.messageId || undefined };
  };

  const sendViaMeta = async (phone: string, message: string, type: string = 'text', mediaUrl?: string, caption?: string): Promise<{ success: boolean; messageId?: string; mediaType?: string }> => {
    const numberId = getActiveNumberId();
    const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ phone, message, type, mediaUrl, caption, whatsappNumberId: numberId }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      toast.error(data?.error || 'Erro ao enviar mensagem via Meta API');
      return { success: false };
    }
    toast.success('Mensagem enviada!');
    return { success: true, messageId: data.messageId, mediaType: data.mediaType };
  };

  // ── Send via Messenger/Instagram API ──
  const sendViaMessenger = async (recipientId: string, message: string, channel: 'messenger' | 'instagram' = 'instagram', type: string = 'text', mediaUrl?: string): Promise<{ success: boolean; messageId?: string }> => {
    const {data,error}=await supabase.functions.invoke('meta-messenger-send',{body:{recipientId,message,channel,type,mediaUrl,whatsapp_number_id:getActiveNumberId()}});
    if (error || !data?.success) {
      toast.error(data?.error || 'Não foi possível enviar. Confira a janela no topo da conversa.');
      return { success: false };
    }
    toast.success('Mensagem enviada!');
    return { success: true, messageId: data.messageId };
  };

  // ── Get selected conversation channel ──
  const getSelectedChannel = (): string | null => {
    // Use the stored channel from conversation selection (most reliable)
    if (selectedConvChannel) return selectedConvChannel;
    // Fallback: look up from conversations list
    if (!selectedPhone) return null;
    const conv = conversations.find(c => c.phone === selectedPhone && c.conversationKey === selectedConvKey);
    return conv?.channel || null;
  };

  const isInstagramOrMessenger = (): boolean => {
    const ch = getSelectedChannel();
    return ch === 'instagram' || ch === 'messenger';
  };

  // ── Validate that we're sending from the right instance ──
  // BO Angela 25/04: Matthews respondeu pela Ravena, mas a cliente conversava pelo Centro.
  // Cliente nunca viu a confirmação. Esta trava bloqueia esse erro.
  const validateInstanceMatchesClient = async (phone: string, intendedNumberId: string | null): Promise<boolean> => {
    if (!intendedNumberId) return true; // sem instância escolhida, deixa passar (não há como saber)
    if (isInstagramOrMessenger()) return true; // IG/Messenger não sofre desse problema

    // Busca a última mensagem incoming do cliente (últimas 48h)
    const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('whatsapp_messages')
      .select('whatsapp_number_id')
      .eq('phone', phone)
      .eq('direction', 'incoming')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1);

    if (error || !data || data.length === 0) return true; // sem incoming recente, deixa passar
    const clientLastNumberId = (data[0] as any).whatsapp_number_id;
    if (!clientLastNumberId) return true;
    if (clientLastNumberId === intendedNumberId) return true;

    // Bloqueia: instância diferente da que o cliente está usando
    const clientInst = numbers.find(n => n.id === clientLastNumberId);
    const chosenInst = numbers.find(n => n.id === intendedNumberId);
    toast.error(
      `🚫 Resposta bloqueada — instância errada\n\n` +
      `Cliente conversa pela: ${clientInst?.label || 'desconhecida'}\n` +
      `Você está enviando pela: ${chosenInst?.label || 'desconhecida'}\n\n` +
      `Selecione a conversa correta na lista (filtre por "${clientInst?.label}").`,
      { duration: 8000 }
    );
    return false;
  };

  // ── Send message ──
  const handleSend = async () => {
    if (isSending || isUploading || !selectedPhone) return;
    const useMeta = isMetaNumber();
    const useMessenger = isInstagramOrMessenger();
    const messengerChannel = (getSelectedChannel() as 'instagram' | 'messenger') || 'instagram';
    const numberId = getActiveNumberId();

    // Trava de instância: garante que estamos respondendo pela mesma instância em que o cliente fala
    const instanceOk = await validateInstanceMatchesClient(selectedPhone, numberId);
    if (!instanceOk) return;

    if (selectedMedia) {
      setIsUploading(true);
      const mediaUrl = await uploadMediaToStorage(selectedMedia.file);
      if (!mediaUrl) { setIsUploading(false); return; }

      let sendResult: { success: boolean; messageId?: string; mediaType?: string } = { success: false };
      if (useMessenger) {
        sendResult = await sendViaMessenger(selectedPhone, newMessage.trim() || '', messengerChannel, selectedMedia.type, mediaUrl);
      } else if (useMeta) {
        sendResult = await sendViaMeta(selectedPhone, newMessage.trim() || '', selectedMedia.type, mediaUrl, newMessage.trim() || undefined);
      } else {
        const result = await sendViaNonMeta(selectedPhone, newMessage.trim() || '', { url: mediaUrl, type: selectedMedia.type, caption: newMessage.trim() || undefined });
        sendResult = { success: result.success, messageId: result.messageId };
      }

      if (sendResult.success) {
        await supabase.from('whatsapp_messages').insert({
          phone: selectedPhone,
          message: newMessage.trim() || `[${sendResult.mediaType || selectedMedia.type}]`,
          direction: 'outgoing',
          status: 'sent',
          media_type: sendResult.mediaType || selectedMedia.type,
          media_url: mediaUrl,
          whatsapp_number_id: numberId,
          message_id: sendResult.messageId || null,
          channel: useMessenger ? messengerChannel : 'whatsapp',
          sender_user_id: currentUserId || null,
          quoted_message_id: quotedMessage?.message_id || null,
        } as any);
        // Mark AI handoff as picked up by human
        resolveAiTransfer(selectedPhone);
        if (currentUserId) assignConversation({ phone: selectedPhone, whatsappNumberId: numberId, userId: currentUserId, onlyIfUnassigned: true });
        loadMessages(selectedPhone, false, selectedConvNumberId);
      }
      URL.revokeObjectURL(selectedMedia.previewUrl);
      setSelectedMedia(null);
      setNewMessage("");
      setQuotedMessage(null);
      setIsUploading(false);
      return;
    }

    if (!newMessage.trim()) return;
    const text = newMessage.trim();
    setNewMessage("");
    setIsSending(true);

    let sendResult: { success: boolean; messageId?: string } = { success: false };
    if (useMessenger) {
      sendResult = await sendViaMessenger(selectedPhone, text, messengerChannel);
    } else if (useMeta) {
      sendResult = await sendViaMeta(selectedPhone, text);
    } else {
      const result = await sendViaNonMeta(selectedPhone, text);
      sendResult = { success: result.success, messageId: result.messageId };
    }

    if (sendResult.success) {
      await supabase.from('whatsapp_messages').insert({
        phone: selectedPhone,
        message: text,
        direction: 'outgoing',
        status: 'sent',
        whatsapp_number_id: numberId,
        message_id: sendResult.messageId || null,
        channel: useMessenger ? messengerChannel : 'whatsapp',
        sender_user_id: currentUserId || null,
        quoted_message_id: quotedMessage?.message_id || null,
      } as any);
      // Mark AI handoff as picked up by human
      resolveAiTransfer(selectedPhone);
      if (currentUserId) assignConversation({ phone: selectedPhone, whatsappNumberId: numberId, userId: currentUserId, onlyIfUnassigned: true });
      loadMessages(selectedPhone, false, selectedConvNumberId);
    }
    setIsSending(false);
    setQuotedMessage(null);
  };

  // ── Fetch Meta templates ──
  const fetchTemplates = async () => {
    setIsLoadingTemplates(true);
    try {
      const numberId = numberFilter !== 'all' ? numberFilter : selectedNumberId;
      const params = numberId ? `?whatsappNumberId=${numberId}` : '';
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-get-templates${params}`;
      const res = await fetch(url, {
        headers: {
          'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
        },
      });
      const result = await res.json();
      if (result.templates) {
        setTemplates(result.templates);
      } else {
        toast.error(result?.details?.error?.message || 'Erro ao buscar templates');
      }
    } catch (err) {
      console.error('Error fetching templates:', err);
      toast.error('Erro ao buscar templates');
    }
    setIsLoadingTemplates(false);
  };

  const handleOpenTemplates = () => {
    setShowTemplateDialog(true);
    fetchTemplates();
  };

  // Extract parameter count from template body
  const getTemplateParamCount = (template: MetaTemplate): number => {
    const bodyComp = template.components.find(c => c.type === 'BODY');
    if (!bodyComp?.text) return 0;
    const matches = bodyComp.text.match(/\{\{\d+\}\}/g);
    return matches ? matches.length : 0;
  };

  const handleSelectTemplate = (template: MetaTemplate) => {
    const paramCount = getTemplateParamCount(template);
    if (paramCount > 0) {
      setSelectedTemplate(template);
      setTemplateParamValues(new Array(paramCount).fill(''));
    } else {
      handleSendTemplate(template, []);
    }
  };

  const handleSendTemplate = async (template: MetaTemplate, paramValues: string[]) => {
    if (!selectedPhone) return;
    setIsSending(true);
    setShowTemplateDialog(false);
    setSelectedTemplate(null);

    // Build components array with parameters
    const components: Array<{ type: string; parameters: Array<{ type: string; text: string }> }> = [];
    if (paramValues.length > 0) {
      components.push({
        type: 'body',
        parameters: paramValues.map(val => ({ type: 'text', text: val })),
      });
    }

    // Check for HEADER with IMAGE format
    const headerComp = template.components.find(c => c.type === 'HEADER');
    if (headerComp?.format === 'IMAGE' && headerComp.example?.header_handle?.[0]) {
      components.push({
        type: 'header',
        parameters: [{ type: 'image', image: { link: headerComp.example.header_handle[0] } } as any],
      });
    }

    try {
      const numberId = numberFilter !== 'all' ? numberFilter : selectedNumberId;
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send-template`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          phone: selectedPhone,
          templateName: template.name,
          language: template.language,
          whatsappNumberId: numberId,
          components: components.length > 0 ? components : undefined,
        }),
      });

      const result = await res.json();
      if (result.success) {
        // Save to local messages
        const bodyComp = template.components.find(c => c.type === 'BODY');
        const bodyText = bodyComp?.text || `[Template: ${template.name}]`;
        await supabase.from('whatsapp_messages').insert({
          phone: selectedPhone.replace(/\D/g, '').startsWith('55') ? selectedPhone.replace(/\D/g, '') : '55' + selectedPhone.replace(/\D/g, ''),
          message: bodyText,
          direction: 'outgoing',
          status: 'sent',
          message_id: result.messageId,
          whatsapp_number_id: numberId || null,
          sender_user_id: currentUserId || null,
        });
        toast.success('Template enviado!');
        loadMessages(selectedPhone, false, selectedConvNumberId);
      } else {
        toast.error(result.error || 'Erro ao enviar template');
      }
    } catch (err) {
      toast.error('Erro ao enviar template');
    }
    setIsSending(false);
  };

  // ── Filter conversations ──
  const STATUS_TABS: { value: string; label: string }[] = [
    { value: 'all', label: 'Todas' },
    { value: 'not_started', label: 'Novas' },
    { value: 'awaiting_reply', label: 'Aguard.' },
    { value: 'awaiting_customer', label: 'Follow Up' },
    { value: 'dispatch', label: 'Disparos 📢' },
    { value: 'finished', label: 'Finalizadas' },
  ];

  const filteredConversations = conversations
    .filter(c => {
      if (chatFilter === 'contacts' && c.isGroup) return false;
      if (chatFilter === 'groups' && !c.isGroup) return false;
      return true;
    })
    .filter(c => {
      if (statusFilter === 'all') {
        // "Todas" hides finalizadas, arquivadas, and dispatch-only
        return !c.isFinished && !c.isArchived && !c.isDispatchOnly;
      }
      if (statusFilter === 'dispatch') return c.isDispatchOnly && !c.isArchived;
      if (statusFilter === 'finished') return c.isFinished && !c.isArchived;
      if (c.isFinished || c.isArchived || c.isDispatchOnly) return false;
      return c.conversationStatus === statusFilter;
    })
    .filter(c => {
      if (supportFilterActive) return hasActiveSupport(c.phone);
      return true;
    })
    .filter(c =>
      c.phone.includes(searchQuery) ||
      c.customerName?.toLowerCase().includes(searchQuery.toLowerCase())
    )
    .sort((a, b) => {
      const aSticky = stickyConversationKeys.has(getConversationKey(a));
      const bSticky = stickyConversationKeys.has(getConversationKey(b));

      if (aSticky !== bSticky) return aSticky ? -1 : 1;
      return b.lastMessageAt.getTime() - a.lastMessageAt.getTime();
    });

  const selectedConv = conversations.find(c => c.conversationKey === selectedConvKey) || conversations.find(c => c.phone === selectedPhone);
  // Banimento de compras (lista unificada): Direct usa o id do perfil e o @; WhatsApp usa o telefone.
  const chatBanIsIg = (selectedConvChannel || selectedConv?.channel) === 'instagram';
  const chatBanIdentity = chatBanIsIg
    ? { instagram_user_id: selectedPhone || null, instagram: selectedConv?.customerName?.startsWith('@') ? selectedConv.customerName.slice(1) : null }
    : { phone: selectedPhone || null };
  const chatBan = usePurchaseBan(chatBanIdentity, Boolean(selectedPhone && selectedConv && !selectedConv.isGroup));
  const contactsCount = conversations.filter(c => !c.isGroup).length;
  const groupsCount = conversations.filter(c => c.isGroup).length;
  const { nudges: composerNudges, dismiss: dismissNudge } = useComposerNudges(newMessage, {
    isFinished: (selectedConv as { isFinished?: boolean } | undefined)?.isFinished,
  });

  const filteredTemplates = templates.filter(t =>
    t.name.toLowerCase().includes(templateSearch.toLowerCase()) ||
    t.components.some(c => c.text?.toLowerCase().includes(templateSearch.toLowerCase()))
  );

  return (
    <div className="h-screen flex flex-col bg-[#111b21]">
      {/* WhatsApp-style top bar */}
      <div className="flex items-center justify-between px-4 py-2 bg-[#202c33] border-b border-[#2a3942]">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" className="text-[#aebac1] hover:bg-[#2a3942]" onClick={() => navigate('/')}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <MessageCircle className="h-5 w-5 text-[#00a884]" />
          <span className="text-[#e9edef] font-semibold text-lg">WhatsApp</span>
          <WaReconnectingNotice active={listEventMode} />
        </div>
        <div className="flex items-center gap-2">
          {/* Multi-instance filter */}
          <MultiInstanceFilter
            numbers={numbers}
            selectedIds={multiInstanceFilter}
            onSelectedIdsChange={(ids) => {
              setMultiInstanceFilter(ids);
              // Reset legacy single filter when using multi
              if (ids.length > 0) setNumberFilter('all');
            }}
            className="h-8 text-xs bg-[#2a3942] border-[#3b4a54] text-[#e9edef] hover:bg-[#3b4a54]"
          />
          {/* Legacy single instance selector (shown when multi is empty) */}
          {multiInstanceFilter.length === 0 && (
            <Select value={numberFilter} onValueChange={setNumberFilter}>
              <SelectTrigger className="w-auto min-w-[200px] h-8 text-xs bg-[#2a3942] border-[#3b4a54] text-[#e9edef]">
                <Phone className="h-3.5 w-3.5 mr-2 text-[#00a884]" />
                <SelectValue placeholder="Filtrar número" />
              </SelectTrigger>
              <SelectContent className="bg-[#233138] border-[#3b4a54]">
                <SelectItem value="all" className="text-[#e9edef] focus:bg-[#2a3942] focus:text-[#e9edef]">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">Todos os WhatsApps</span>
                  </div>
                </SelectItem>
                {numbers.map((num) => (
                  <SelectItem key={num.id} value={num.id} className="text-[#e9edef] focus:bg-[#2a3942] focus:text-[#e9edef]">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{num.label}</span>
                      <span className="text-[#8696a0] text-xs">{num.phone_display}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {/* Agent filter (admins only) */}
          {isAdmin && (
            <AgentFilterSelector
              value={viewAsUserId}
              onValueChange={setViewAsUserId}
              className="h-8 text-xs bg-[#2a3942] border-[#3b4a54] text-[#e9edef]"
            />
          )}
          {/* Auto-reply settings (admin/manager only) */}
          {isAdmin && (
            <AutoReplySettings whatsappNumberId={numberFilter !== 'all' ? numberFilter : (selectedNumberId || numbers[0]?.id || null)} />
          )}
          {/* AI-transfer bell (all users) */}
          <AiTransferBell
            onSelectPhone={(phone) => {
              setStatusFilter('ai_transferred');
              setSelectedPhone(phone);
            }}
          />
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* ── Left panel: conversation list ── */}
        <div className={cn(
          "w-[420px] flex flex-col bg-[#111b21] border-r border-[#2a3942]",
          selectedPhone && "hidden md:flex"
        )}>
          {/* Search */}
          <div className="p-2 space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#8696a0]" />
              <Input
                placeholder="Pesquisar ou começar uma nova conversa"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 h-9 bg-[#202c33] border-none text-[#e9edef] placeholder:text-[#8696a0] focus-visible:ring-0"
              />
            </div>
            {/* Status filter tabs */}
            <div className="flex gap-1 flex-wrap">
              {STATUS_TABS.map(tab => (
                <button
                  key={tab.value}
                  onClick={() => setStatusFilter(tab.value as ConversationStatusFilter)}
                  className={cn(
                    "px-2.5 py-1 rounded-full text-[10px] font-medium whitespace-nowrap transition-colors",
                    statusFilter === tab.value
                      ? "bg-[#00a884] text-[#111b21]"
                      : "bg-[#202c33] text-[#8696a0] hover:bg-[#2a3942]"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {/* Support filter */}
            <button
              onClick={() => setSupportFilterActive(prev => !prev)}
              className={cn(
                "w-full flex items-center gap-2 px-2.5 py-1.5 rounded-full text-[10px] font-medium transition-colors",
                supportFilterActive
                  ? "bg-orange-500/20 text-orange-400"
                  : "bg-[#202c33] text-[#8696a0] hover:bg-[#2a3942]"
              )}
            >
              🎧 Suporte Ativo
              {supportCount > 0 && (
                <span className="ml-auto text-[9px] opacity-80">({supportCount})</span>
              )}
            </button>
            {/* Chat type filter */}
            <div className="flex gap-1.5">
              {(['all', 'contacts', 'groups'] as const).map(f => (
                <button
                  key={f}
                  onClick={() => setChatFilter(f)}
                  className={cn(
                    "px-3 py-1 rounded-full text-xs font-medium transition-colors",
                    chatFilter === f
                      ? "bg-[#00a884] text-[#111b21]"
                      : "bg-[#202c33] text-[#8696a0] hover:bg-[#2a3942]"
                  )}
                >
                  {f === 'all' ? 'Todas' : f === 'contacts' ? `Contatos (${contactsCount})` : `Grupos (${groupsCount})`}
                </button>
              ))}
            </div>
            </div>
            {/* New conversation button */}
            <div className="px-2 pb-2">
              <Button
                onClick={() => setShowNewChatDialog(true)}
                className="w-full bg-[#00a884] hover:bg-[#00a884]/90 text-[#111b21] h-9 text-sm font-medium gap-2"
              >
                <UserPlus className="h-4 w-4" />
                Nova conversa
              </Button>
            </div>

          {/* Attendant metrics */}
          <AttendantMetrics isAdmin={isAdmin} />

          {/* Conversation list */}
          <div className="flex-1 overflow-y-auto">
            {filteredConversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-[#8696a0]">
                <MessageCircle className="h-16 w-16 mb-3 opacity-30" />
                <p className="text-sm">Nenhuma conversa encontrada</p>
              </div>
            ) : (
              filteredConversations.map((conv) => (
                <button
                  key={conv.conversationKey || conv.phone}
                  onClick={() => handleSelectConversation(conv)}
                  className={cn(
                    "w-full flex items-center gap-3 px-3 py-3 hover:bg-[#202c33] transition-colors",
                    selectedConvKey === conv.conversationKey && "bg-[#2a3942]",
                    conv.hasUnansweredMessage && "bg-[#1a2e1a] hover:bg-[#1e3520]"
                  )}
                >
                  <div className={cn(
                    "h-12 w-12 rounded-full flex items-center justify-center flex-shrink-0 text-lg font-semibold uppercase",
                    conv.isGroup ? "bg-[#00a884]/20 text-[#00a884]" : "bg-[#2a3942] text-[#aebac1]"
                  )}>
                    {conv.isGroup ? <Users className="h-6 w-6" /> : (conv.customerName || conv.phone).charAt(0).replace('@', '')}
                  </div>
                  <div className="flex-1 min-w-0 text-left">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1 min-w-0 flex-1">
                        <span className="text-[#e9edef] font-medium text-[15px] truncate">
                          {conv.customerName || conv.phone}
                        </span>
                        {conv.channel === 'instagram' && (() => {
                          const igUser = conv.whatsapp_number_id ? igUsernameById[conv.whatsapp_number_id] : null;
                          return (
                            <span className="text-[8px] px-1 py-0 rounded flex-shrink-0 font-medium bg-pink-500/20 text-pink-400 max-w-[120px] truncate" title={igUser ? `Instagram @${igUser}` : 'Instagram'}>
                              📷 {igUser ? `@${igUser}` : 'Instagram'}
                            </span>
                          );
                        })()}
                        {conv.channel === 'messenger' && (
                          <span className="text-[8px] px-1 py-0 rounded flex-shrink-0 font-medium bg-blue-500/20 text-blue-400">
                            💬 Messenger
                          </span>
                        )}
                        {conv.instanceLabel && !conv.channel && (
                          <span className={cn(
                            "text-[8px] px-1 py-0 rounded flex-shrink-0 font-medium",
                            conv.whatsapp_number_id ? "bg-blue-500/20 text-blue-400" : "bg-green-500/20 text-green-400"
                          )}>
                            {conv.instanceLabel}
                          </span>
                        )}
                        {conv.hasOtherInstances && (
                          <span className="text-[8px] text-orange-400 flex-shrink-0">🔗</span>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-0.5 flex-shrink-0 ml-2">
                        <span className={cn(
                          "text-xs",
                          conv.unreadCount > 0 ? "text-[#00a884]" : "text-[#8696a0]"
                        )}>
                          {formatConvTime(conv.lastMessageAt)}
                        </span>
                        {(() => {
                          const attendant = getAssignedName?.(conv.conversationKey || `${conv.phone}__${conv.whatsapp_number_id || 'none'}`);
                          if (!attendant) return null;
                          return (
                            <span
                              className="inline-flex items-center gap-0.5 max-w-[110px] px-1.5 py-[1px] rounded-full text-[9px] font-semibold bg-[#00a884]/20 text-[#25d366] border border-[#00a884]/30 truncate"
                              title={`Atendente: ${attendant}`}
                            >
                              👤 <span className="truncate">{attendant}</span>
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <p className="text-sm text-[#8696a0] truncate flex-1">{conv.lastMessage}</p>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        {conv.customerTags?.slice(0, 1).map(tag => (
                          <span key={tag} className="text-[9px] px-1.5 py-0.5 rounded bg-[#00a884]/20 text-[#00a884]">{tag}</span>
                        ))}
                        {conv.unreadCount > 0 && (
                          <span className="h-5 min-w-5 px-1 rounded-full bg-[#00a884] text-[#111b21] text-xs font-medium flex items-center justify-center">
                            {conv.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* ── Right panel: chat area ── */}
        <div className={cn(
          "flex-1 flex flex-col relative",
          !selectedPhone && "hidden md:flex"
        )}>
          {selectedPhone && (
            <AttendantNudgeCard
              conversations={conversations}
              onShowAwaiting={() => setStatusFilter('awaiting_reply')}
            />
          )}
          {!selectedPhone ? (
            <div className="flex-1 flex flex-col items-center justify-center bg-[#222e35]">
              <div className="text-center">
                <MessageCircle className="h-20 w-20 text-[#364147] mx-auto mb-4" />
                <h2 className="text-[#e9edef] text-2xl font-light mb-2">WhatsApp Web</h2>
                <p className="text-[#8696a0] text-sm max-w-md">
                  Envie e receba mensagens diretamente pelo seu CRM.<br />
                  Selecione uma conversa para começar.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Chat header */}
              <PurchaseBanBanner ban={chatBan.ban}/>
              {selectedConv && !selectedConv.isGroup && <div className="flex shrink-0 justify-start border-b border-[#2a3942] bg-[#202c33] px-3 py-1"><PurchaseBanControls identity={chatBanIdentity} defaultCategory={chatBanIsIg ? 'nunca_compra' : undefined}/></div>}
              {getSelectedChannel()==='instagram' && <InstagramWindowStatus phone={selectedPhone} numberId={getActiveNumberId()} messageId={messages.at(-1)?.id}/>}
              <div className="flex items-center gap-3 px-4 py-2 bg-[#202c33] border-b border-[#2a3942]">
                <Button
                  variant="ghost"
                  size="icon"
                  className="md:hidden text-[#aebac1] hover:bg-[#2a3942]"
                  onClick={() => setSelectedPhone(null)}
                >
                  <ArrowLeft className="h-5 w-5" />
                </Button>
                <div className={cn(
                  "h-10 w-10 rounded-full flex items-center justify-center flex-shrink-0 text-base font-semibold uppercase",
                  selectedConv?.isGroup ? "bg-[#00a884]/20 text-[#00a884]" : "bg-[#2a3942] text-[#aebac1]"
                )}>
                  {selectedConv?.isGroup ? <Users className="h-5 w-5" /> : (selectedConv?.customerName || selectedPhone).charAt(0).replace('@', '')}
                </div>
                <div className="flex-1 min-w-0">
                  {editingName ? (
                    <div className="flex items-center gap-2">
                      <Input
                        autoFocus
                        value={editNameValue}
                        onChange={(e) => setEditNameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveContactName(selectedPhone!, editNameValue);
                          if (e.key === 'Escape') setEditingName(false);
                        }}
                        className="h-7 text-sm bg-[#2a3942] border-none text-[#e9edef] focus-visible:ring-0"
                        placeholder="Nome do contato"
                      />
                      <Button size="sm" variant="ghost" className="h-7 text-[#00a884] hover:bg-[#2a3942]" onClick={() => saveContactName(selectedPhone!, editNameValue)}>
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 text-[#aebac1] hover:bg-[#2a3942]" onClick={() => setEditingName(false)}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 group">
                      <p className="text-[#e9edef] font-medium truncate">{selectedConv?.customerName || selectedPhone}</p>
                      {selectedConv?.instanceLabel && (
                        <span className="text-[9px] bg-[#2a3942] px-1.5 py-0.5 rounded text-[#00a884] font-medium flex-shrink-0">
                          {selectedConv.instanceLabel}
                        </span>
                      )}
                      <button
                        onClick={() => {
                          setEditNameValue(selectedConv?.customerName || '');
                          setEditingName(true);
                        }}
                        className="opacity-0 group-hover:opacity-100 transition-opacity text-[#8696a0] hover:text-[#e9edef]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <p className="text-xs text-[#8696a0] truncate">{selectedPhone}</p>
                </div>
                {selectedConv?.stage && (
                  <span className="text-xs text-[#8696a0] bg-[#2a3942] px-2 py-1 rounded">
                    {STAGES.find(s => s.id === selectedConv.stage)?.title}
                  </span>
                )}
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-[#00a884]" onClick={() => setShowCheckout(true)} title="Gerar Link Checkout">
                    <CreditCard className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Checkout</span>
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs gap-1 text-[#8696a0]" onClick={() => setShowCatalog(true)} title="Catálogo Shopify">
                    <ShoppingBag className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Catálogo</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-1.5 text-xs gap-1 text-blue-400 hover:text-blue-300"
                    title="Transferir Conversa"
                    onClick={() => setShowTransferDialog(true)}
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Transferir</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-1.5 text-xs gap-1 text-[#8696a0] hover:text-red-400"
                    title="Finalizar Conversa"
                    onClick={() => setShowFinishDialog(true)}
                  >
                    <PhoneOff className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">Finalizar</span>
                  </Button>
                </div>
              </div>

              {/* Messages area */}
              <div className="relative flex min-h-0 flex-1 flex-col">
              <PurchaseBanWatermark active={Boolean(chatBan.ban)}/>
              <div
                className="min-h-0 flex-1 overflow-y-auto px-[6%] py-3"
                style={{
                  backgroundColor: '#0b141a',
                  backgroundImage: `url("data:image/svg+xml,%3Csvg width='400' height='400' viewBox='0 0 400 400' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%231e2a30' fill-opacity='0.5'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
                }}
              >
                {isLoadingMessages ? (
                  <div className="flex items-center justify-center h-full">
                    <div className="w-8 h-8 border-2 border-[#00a884] border-t-transparent rounded-full animate-spin" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex items-center justify-center h-full">
                    <div className="bg-[#182229] rounded-lg px-6 py-3 text-center">
                      <p className="text-sm text-[#8696a0]">Nenhuma mensagem ainda</p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {messages.map((msg, i) => {
                      const showDate = i === 0 || new Date(msg.created_at).toDateString() !== new Date(messages[i - 1].created_at).toDateString();
                      return (
                        <div key={msg.id}>
                          {showDate && (
                            <div className="flex justify-center my-3">
                              <span className="bg-[#182229] text-[#8696a0] text-[11px] px-3 py-1 rounded-lg shadow">
                                {isToday(new Date(msg.created_at)) ? 'Hoje' :
                                 isYesterday(new Date(msg.created_at)) ? 'Ontem' :
                                 format(new Date(msg.created_at), "d 'de' MMMM", { locale: ptBR })}
                              </span>
                            </div>
                          )}
                          {(() => {
                            const isAuto = msg.message?.startsWith('[AUTO] ');
                            const displayMsg = isAuto ? msg.message.replace(/^\[AUTO\] /, '') : msg.message;
                            const senderName = msg.direction === 'outgoing'
                              ? (msg as any).sender_user_id ? profilesMap[(msg as any).sender_user_id] || null : null
                              : null;
                            // Quote lookup
                            const quotedId = (msg as any).quoted_message_id;
                            const quotedOriginal = quotedId ? messages.find(m => m.message_id === quotedId) : null;

                            const scrollToMessage = (messageId: string) => {
                              const el = document.getElementById(`msg-${messageId}`);
                              if (el) {
                                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                el.classList.add('bg-[#2a3942]/50');
                                setTimeout(() => el.classList.remove('bg-[#2a3942]/50'), 2000);
                              }
                            };

                            const handleReply = () => {
                              setQuotedMessage({
                                message_id: msg.message_id || '',
                                message: msg.message || '',
                                sender_name: msg.sender_name || undefined,
                                direction: msg.direction,
                                media_type: msg.media_type || undefined,
                              });
                              inputRef.current?.focus();
                            };

                            return (
                          <div
                            id={`msg-${msg.message_id || msg.id}`}
                            className={cn("flex mb-0.5 group transition-colors duration-500", msg.direction === 'outgoing' ? 'justify-end' : 'justify-start')}
                            onTouchStart={() => {
                              const timer = setTimeout(handleReply, 500);
                              longPressTimerRef.current = timer;
                            }}
                            onTouchEnd={() => { if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current); }}
                            onTouchMove={() => { if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current); }}
                          >
                            {isAuto && (
                              <span className="text-amber-400 text-[10px] self-end mb-0.5 mr-1">🤖 Automática</span>
                            )}
                            {/* Reply button - left side for outgoing */}
                            {msg.direction === 'outgoing' && (
                              <button onClick={handleReply} className="self-center mr-1 opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-[#2a3942] rounded text-[#8696a0]" title="Responder">
                                <ArrowLeft className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <div
                              className={cn(
                                "max-w-[65%] rounded-lg px-2.5 py-1.5 text-sm shadow-sm relative",
                                msg.direction === 'outgoing'
                                  ? 'bg-[#005c4b] text-[#e9edef]'
                                  : 'bg-[#202c33] text-[#e9edef]',
                                isAuto && 'opacity-80 border border-dashed border-[#2a3942]'
                              )}
                              style={{
                                borderTopRightRadius: msg.direction === 'outgoing' ? 0 : undefined,
                                borderTopLeftRadius: msg.direction === 'incoming' ? 0 : undefined,
                              }}
                            >
                              {/* Quoted message bubble */}
                              {quotedOriginal && (
                                <QuotedMessageBubble
                                  originalMessage={quotedOriginal.message}
                                  originalDirection={quotedOriginal.direction}
                                  originalSenderName={quotedOriginal.sender_name}
                                  originalMediaType={quotedOriginal.media_type}
                                  onClick={() => scrollToMessage(quotedOriginal.message_id || quotedOriginal.id)}
                                />
                              )}
                              {quotedId && !quotedOriginal && (
                                <div className="bg-black/10 rounded-lg p-2 mb-1 border-l-4 border-[#8696a0]">
                                  <p className="text-[11px] text-[#8696a0] italic">Mensagem original não carregada</p>
                                </div>
                              )}
                              {/* Sender name for outgoing */}
                              {msg.direction === 'outgoing' && (
                                <p className="text-emerald-400 text-[10px] font-medium mb-0.5">
                                  {senderName || (isAuto ? 'Auto' : 'Sistema')}
                                </p>
                              )}
                              {/* WhatsApp number indicator */}
                              {msg.whatsapp_number_id && (() => {
                                const num = numbers.find(n => n.id === msg.whatsapp_number_id);
                                return num ? (
                                  <p className="text-[10px] font-medium mb-0.5" style={{ color: msg.direction === 'outgoing' ? '#34d399' : '#60a5fa' }}>
                                    {num.label}
                                  </p>
                                ) : null;
                              })()}
                              <InstagramReferralCard referral={msg.referral} />
                              <MessageMedia msg={msg} />
                              {displayMsg && (parseContactCards(displayMsg)
                                ? <div className="pr-14"><ContactCardMessage cards={parseContactCards(displayMsg)!} onOpen={(phone) => { setSelectedPhone(phone); loadMessages(phone); }} /></div>
                                : <p className="whitespace-pre-wrap break-words pr-14 leading-[1.35]">{displayMsg}</p>)}
                              <div className="absolute bottom-1 right-2 flex items-center gap-1 text-[11px] text-[#ffffff99]">
                                <span>{isToday(new Date(msg.created_at)) ? format(new Date(msg.created_at), "HH:mm") : format(new Date(msg.created_at), "dd/MM HH:mm")}</span>
                                {msg.direction === 'outgoing' && <StatusIcon status={msg.status || null} />}
                              </div>
                            </div>
                            {/* Reply button - right side for incoming */}
                            {msg.direction === 'incoming' && (
                              <button onClick={handleReply} className="self-center ml-1 opacity-0 group-hover:opacity-100 transition-opacity p-1 hover:bg-[#2a3942] rounded text-[#8696a0]" title="Responder">
                                <ArrowLeft className="h-3.5 w-3.5 rotate-180" />
                              </button>
                            )}
                          </div>
                            );
                          })()}
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>
              </div>

              {/* Quoted message preview */}
              {quotedMessage && (
                <QuotedMessagePreview quoted={quotedMessage} onCancel={() => setQuotedMessage(null)} />
              )}

              {/* Media preview */}
              {selectedMedia && (
                <div className="px-4 py-3 bg-[#1a2228] border-t border-[#2a3942] flex items-center gap-3">
                  {selectedMedia.type === 'image' && <img src={selectedMedia.previewUrl} alt="" className="h-16 w-16 object-cover rounded-lg" />}
                  {selectedMedia.type === 'video' && <video src={selectedMedia.previewUrl} className="h-16 w-16 object-cover rounded-lg" />}
                  {selectedMedia.type === 'audio' && (
                    <div className="h-16 w-16 bg-[#2a3942] rounded-lg flex items-center justify-center"><Mic className="h-6 w-6 text-[#00a884]" /></div>
                  )}
                  {selectedMedia.type === 'document' && (
                    <div className="h-16 w-16 bg-[#2a3942] rounded-lg flex items-center justify-center"><Paperclip className="h-6 w-6 text-[#8696a0]" /></div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-[#e9edef] font-medium truncate">{selectedMedia.file.name}</p>
                    <p className="text-xs text-[#8696a0]">{(selectedMedia.file.size / 1024 / 1024).toFixed(2)} MB</p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={() => { URL.revokeObjectURL(selectedMedia.previewUrl); setSelectedMedia(null); }} className="text-[#aebac1] hover:bg-[#2a3942]">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              )}

              {/* Recording bar */}
              {isRecording && (
                <div className="px-4 py-3 bg-[#1a2228] border-t border-[#2a3942] flex items-center gap-3">
                  <Button variant="ghost" size="icon" onClick={cancelRecording} className="text-red-400 hover:bg-[#2a3942]">
                    <X className="h-5 w-5" />
                  </Button>
                  <div className="flex-1 flex items-center gap-2">
                    <div className="h-3 w-3 rounded-full bg-red-500 animate-pulse" />
                    <span className="text-[#e9edef] text-sm font-mono">{formatDuration(recordingDuration)}</span>
                    <div className="flex-1 h-1 bg-[#2a3942] rounded-full overflow-hidden">
                      <div className="h-full bg-red-500 rounded-full animate-pulse" style={{ width: '60%' }} />
                    </div>
                  </div>
                  <Button variant="ghost" size="icon" onClick={stopRecording} className="text-[#00a884] hover:bg-[#2a3942]">
                    <Square className="h-5 w-5 fill-current" />
                  </Button>
                </div>
              )}

              {!isRecording && (
                <ComposerRuleBar nudges={composerNudges} onDismiss={dismissNudge} />
              )}

              {!isRecording && (
                <SpellSuggestionBar
                  suggestions={spellSuggestions}
                  onApply={(m, replacement) => setNewMessage(applySuggestion(newMessage, m, replacement))}
                  onDismiss={dismissSpell}
                  onAddToDictionary={addSpellWord}
                />
              )}

              {/* Input bar */}
              {!isRecording && (
                <div className="flex items-center gap-2 px-3 py-2 bg-[#202c33] border-t border-[#2a3942]">
                  <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={handleFileSelect} />
                  <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={handleFileSelect} />
                  <input ref={docInputRef} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.rar" className="hidden" onChange={handleFileSelect} />

                  {/* Attachment menu */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="text-[#8696a0] hover:bg-[#2a3942] h-10 w-10">
                        <Plus className="h-6 w-6" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="bg-[#233138] border-[#3b4a54] text-[#e9edef]" align="start" side="top">
                      <DropdownMenuItem onClick={() => imageInputRef.current?.click()} className="gap-2 focus:bg-[#2a3942] focus:text-[#e9edef]">
                        <Image className="h-4 w-4 text-[#bf59cf]" /> Foto
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => videoInputRef.current?.click()} className="gap-2 focus:bg-[#2a3942] focus:text-[#e9edef]">
                        <Video className="h-4 w-4 text-[#ff6b6b]" /> Vídeo
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => docInputRef.current?.click()} className="gap-2 focus:bg-[#2a3942] focus:text-[#e9edef]">
                        <Paperclip className="h-4 w-4 text-[#5f66cd]" /> Documento
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => { const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*'; input.capture = 'environment'; input.onchange = (e: any) => handleFileSelect(e); input.click(); }} className="gap-2 focus:bg-[#2a3942] focus:text-[#e9edef]">
                        <Camera className="h-4 w-4 text-[#d3396d]" /> Câmera
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={handleOpenTemplates} className="gap-2 focus:bg-[#2a3942] focus:text-[#e9edef]">
                        <FileText className="h-4 w-4 text-[#00a884]" /> Template Meta
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <EmojiPickerButton onEmojiSelect={(emoji) => setNewMessage(prev => prev + emoji)} />

                  <Input
                    ref={inputRef}
                    placeholder="Digite uma mensagem"
                    value={newMessage}
                    onChange={(e) => setNewMessage(capitalizeSentences(e.target.value))}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
                    className="flex-1 bg-[#2a3942] border-none text-[#e9edef] placeholder:text-[#8696a0] focus-visible:ring-0 h-10 rounded-lg"
                  />

                  {newMessage.trim() || selectedMedia ? (
                    <Button
                      size="icon"
                      onClick={handleSend}
                      disabled={isSending || isUploading}
                      className="bg-[#00a884] hover:bg-[#00a884]/90 text-[#111b21] h-10 w-10 rounded-full"
                    >
                      <Send className="h-5 w-5" />
                    </Button>
                  ) : (
                    <Button
                      size="icon"
                      onClick={startRecording}
                      className="bg-transparent hover:bg-[#2a3942] text-[#8696a0] h-10 w-10 rounded-full"
                    >
                      <Mic className="h-6 w-6" />
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* New Chat Dialog */}
      <Dialog open={showNewChatDialog} onOpenChange={setShowNewChatDialog}>
        <DialogContent className="bg-[#202c33] border-[#3b4a54] text-[#e9edef] max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#e9edef] flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-[#00a884]" />
              Nova conversa
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-sm text-[#8696a0] mb-1.5 block">Número de WhatsApp</label>
              <Input
                placeholder="Ex: 5511999999999"
                value={newChatPhone}
                onChange={(e) => setNewChatPhone(e.target.value.replace(/\D/g, ''))}
                className="bg-[#2a3942] border-none text-[#e9edef] placeholder:text-[#8696a0] h-11 text-base"
              />
              <p className="text-[10px] text-[#8696a0] mt-1">Digite o número com DDD e código do país (55 para Brasil)</p>
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() => {
                  if (!newChatPhone.trim()) { toast.error('Digite um número'); return; }
                  const phone = newChatPhone.startsWith('55') ? newChatPhone : '55' + newChatPhone;
                  setSelectedPhone(phone);
                  loadMessages(phone);
                  setShowNewChatDialog(false);
                  setNewChatPhone("");
                }}
                variant="outline"
                className="flex-1 border-[#3b4a54] text-[#e9edef] hover:bg-[#2a3942] h-10"
              >
                Abrir conversa
              </Button>
              <Button
                onClick={() => {
                  if (!newChatPhone.trim()) { toast.error('Digite um número'); return; }
                  const phone = newChatPhone.startsWith('55') ? newChatPhone : '55' + newChatPhone;
                  setSelectedPhone(phone);
                  loadMessages(phone);
                  setShowNewChatDialog(false);
                  setNewChatPhone("");
                  // Open templates after a short delay to let state update
                  setTimeout(() => handleOpenTemplates(), 300);
                }}
                className="flex-1 bg-[#00a884] hover:bg-[#00a884]/90 text-[#111b21] h-10 gap-2"
              >
                <FileText className="h-4 w-4" />
                Enviar Template
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Template Dialog */}
      <Dialog open={showTemplateDialog} onOpenChange={setShowTemplateDialog}>
        <DialogContent className="bg-[#202c33] border-[#3b4a54] text-[#e9edef] max-w-lg max-h-[80vh]">
          <DialogHeader>
            <DialogTitle className="text-[#e9edef] flex items-center gap-2">
              <FileText className="h-5 w-5 text-[#00a884]" />
              Templates Meta aprovados
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              placeholder="Buscar template..."
              value={templateSearch}
              onChange={(e) => setTemplateSearch(e.target.value)}
              className="bg-[#2a3942] border-none text-[#e9edef] placeholder:text-[#8696a0]"
            />
            <ScrollArea className="max-h-[50vh]">
              {isLoadingTemplates ? (
                <div className="flex items-center justify-center py-8">
                  <div className="w-6 h-6 border-2 border-[#00a884] border-t-transparent rounded-full animate-spin" />
                </div>
              ) : filteredTemplates.length === 0 ? (
                <p className="text-center text-[#8696a0] py-8">Nenhum template encontrado</p>
              ) : (
                <div className="space-y-2">
                  {filteredTemplates.map((tmpl, idx) => {
                    const bodyComp = tmpl.components.find(c => c.type === 'BODY');
                    const headerComp = tmpl.components.find(c => c.type === 'HEADER');
                    return (
                      <button
                        key={`${tmpl.name}-${idx}`}
                        onClick={() => handleSelectTemplate(tmpl)}
                        className="w-full text-left p-3 rounded-lg bg-[#111b21] hover:bg-[#2a3942] transition-colors"
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-medium text-sm text-[#e9edef]">{tmpl.name}</span>
                          <span className={`text-[10px] px-2 py-0.5 rounded ${categoryInfo(tmpl.category).tone === "marketing" ? "bg-red-500/20 text-red-400" : "bg-[#00a884]/20 text-[#00a884]"}`}>
                            {categoryInfo(tmpl.category).label}
                          </span>
                        </div>
                        {headerComp?.text && (
                          <p className="text-xs text-[#00a884] mb-1 font-medium">{headerComp.text}</p>
                        )}
                        {bodyComp?.text && (
                          <p className="text-xs text-[#8696a0] line-clamp-3">{bodyComp.text}</p>
                        )}
                        <p className="text-[10px] text-[#8696a0] mt-1">Idioma: {tmpl.language}</p>
                      </button>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>
        </DialogContent>
      </Dialog>

      {/* Template Params Dialog */}
      <Dialog open={!!selectedTemplate} onOpenChange={(open) => { if (!open) setSelectedTemplate(null); }}>
        <DialogContent className="bg-[#202c33] border-[#3b4a54] text-[#e9edef] max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#e9edef]">
              Preencher parâmetros: {selectedTemplate?.name}
            </DialogTitle>
          </DialogHeader>
          {selectedTemplate && (() => {
            const bodyComp = selectedTemplate.components.find(c => c.type === 'BODY');
            const previewText = bodyComp?.text?.replace(/\{\{(\d+)\}\}/g, (_, idx) => {
              const val = templateParamValues[parseInt(idx) - 1];
              return val || `{{${idx}}}`;
            }) || '';
            return (
              <div className="space-y-4">
                <div className="p-3 rounded-lg bg-[#111b21] text-xs text-[#8696a0] whitespace-pre-wrap">
                  {previewText}
                </div>
                {templateParamValues.map((val, i) => (
                  <div key={i}>
                    <label className="text-xs text-[#8696a0] mb-1 block">
                      Parâmetro {`{{${i + 1}}}`}
                      {bodyComp?.example?.body_text?.[0]?.[i] && (
                        <span className="ml-2 text-[#00a884]">ex: {bodyComp.example.body_text[0][i]}</span>
                      )}
                    </label>
                    <Input
                      value={val}
                      onChange={(e) => {
                        const newVals = [...templateParamValues];
                        newVals[i] = e.target.value;
                        setTemplateParamValues(newVals);
                      }}
                      className="bg-[#2a3942] border-none text-[#e9edef] placeholder:text-[#8696a0]"
                      placeholder={bodyComp?.example?.body_text?.[0]?.[i] || `Valor do parâmetro ${i + 1}`}
                    />
                  </div>
                ))}
                <Button
                  onClick={() => handleSendTemplate(selectedTemplate, templateParamValues)}
                  disabled={templateParamValues.some(v => !v.trim()) || isSending}
                  className="w-full bg-[#00a884] hover:bg-[#00a884]/90 text-white"
                >
                  {isSending ? 'Enviando...' : 'Enviar template'}
                </Button>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Finish Conversation Dialog */}
      <POSFinishConversationDialog
        open={showFinishDialog}
        onOpenChange={setShowFinishDialog}
        onFinish={async (reason, extras) => {
          if (selectedPhone) {
            await finishConversation(selectedPhone, reason, undefined, {
              ...extras,
              whatsappNumberId: selectedConvNumberId || null,
            });
            const conversationKey = selectedConvKey || `${selectedPhone}__${selectedConvNumberId || 'none'}`;
            setStickyConversationKeys(prev => {
              if (!prev.has(conversationKey)) return prev;
              const next = new Set(prev);
              next.delete(conversationKey);
              return next;
            });
            // Immediately update conversations state so UI reflects the change
            setConversations(prev => prev.map(c =>
              c.phone === selectedPhone && (c.whatsapp_number_id ?? null) === (selectedConvNumberId ?? null) ? { ...c, isFinished: true } : c
            ));
            toast.success('Conversa finalizada!');
            setShowFinishDialog(false);
            setSelectedPhone(null);
          }
        }}
      />

      {/* Checkout Dialog */}
      {selectedPhone && (
        <POSWhatsAppCheckoutDialog
          open={showCheckout}
          onOpenChange={setShowCheckout}
          storeId="chat"
          phone={selectedPhone}
          customerName={selectedConv?.customerName}
          sendVia={isMetaNumber() ? "meta" : "zapi"}
          selectedNumberId={getActiveNumberId()}
        />
      )}

      {/* PIX Dialog */}
      {selectedPhone && (
        <POSWhatsAppPixDialog
          open={showPix}
          onOpenChange={setShowPix}
          storeId="chat"
          phone={selectedPhone}
          customerName={selectedConv?.customerName}
          sendVia={isMetaNumber() ? "meta" : "zapi"}
          selectedNumberId={getActiveNumberId()}
        />
      )}

      {/* Product Catalog Sender */}
      {selectedPhone && (
        <POSProductCatalogSender
          storeId="chat"
          phone={selectedPhone}
          sendVia={isMetaNumber() ? "meta" : "zapi"}
          selectedNumberId={getActiveNumberId()}
          open={showCatalog}
          onOpenChange={setShowCatalog}
        />
      )}

      {/* Transfer Conversation Dialog */}
      {selectedPhone && (
        <TransferConversationDialog
          open={showTransferDialog}
          onOpenChange={setShowTransferDialog}
          phone={selectedPhone}
          whatsappNumberId={selectedConvNumberId}
          customerName={selectedConv?.customerName}
          currentAssignedTo={getAssignedTo(selectedConvKey || '')}
          onTransferred={() => loadConversations()}
        />
      )}
    </div>
  );
}
