import { categoryInfo } from "@/lib/marketing/templateGate";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Send, Loader2, ArrowLeft, Check, CheckCheck, Clock, X, ChevronDown, FileText, Paperclip, Image, Mic, Video, Play, Pause, Square, Phone, HeadphonesIcon, Bot, MoreVertical, Trash2, UserCog, ShoppingBag, Megaphone, ClipboardList, Smartphone, Archive, Instagram, Reply } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { activeOfferProductId, hasSizeOfferItem, offerPixTotals, type OfferPixRule } from "../../supabase/functions/_shared/size-offer-pix";
import { useWaMessageBroadcast } from "@/hooks/useWaMessageBroadcast";
import { useZapi } from "@/hooks/useZapi";
import { useConversationInstance } from "@/hooks/useConversationInstance";
import { normalizeBRPhone, buildPhoneVariations } from "@/lib/phoneUtils";
import { cn } from "@/lib/utils";
import { ChatPixButton } from "./ChatPixButton";
import { InstagramWindowStatus } from './chat/InstagramWindowStatus';
import type { PixSendChannel } from "@/lib/pix/sendPixMessages";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Order, OrderStage, STAGES } from "@/types/order";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import { useTemplateStore, applyTemplateVariables, pickStepMessage } from "@/stores/templateStore";
import { EmojiPickerButton } from "./EmojiPickerButton";
import { uploadMediaToStorage } from "./MediaAttachmentPicker";
import { WhatsAppNumberSelector } from "./WhatsAppNumberSelector";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { toast } from "sonner";
import { extractDeleteFailureReason } from "@/lib/edgeFunctionError";
import { useCurrentUserId } from "@/hooks/useCurrentUserId";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { CreateSupportTicketDialog } from "./CreateSupportTicketDialog";
import { CustomerFichaDialog } from "./CustomerFichaDialog";
import { OrderDetailsDialog } from "./OrderDetailsDialog";
import { OrderDialogDb } from "./OrderDialogDb";
import type { DbOrder } from "@/types/database";
import { MessageStatusIcon } from "./chat/MessageStatusIcon";
import { WhatsAppMediaAttachment } from "./chat/WhatsAppMediaAttachment";
import type { FollowupTemplate } from "./events/EventFollowupTemplates";
import { PixCopyMessage } from "./chat/PixCopyMessage";
import { QuotedMessagePreview, type QuotedMessageData } from "./chat/QuotedMessagePreview";
import { MultiImageSendDialog, makeMultiImageItems, MAX_MULTI_IMAGES, type MultiImageItem } from "./chat/MultiImageSendDialog";

interface Message {
  id: string;
  phone: string;
  message: string;
  direction: "incoming" | "outgoing";
  message_id: string | null;
  status: string | null;
  created_at: string;
  media_type?: string;
  media_url?: string;
  error_code?: string | null;
  error_message?: string | null;
  whatsapp_number_id?: string | null;
  quoted_message_id?: string | null;
  sender_name?: string | null;
}

interface MediaAttachment {
  file: File;
  type: 'image' | 'audio' | 'video' | 'document';
  previewUrl: string;
}

interface WhatsAppChatProps {
  order: Order;
  onBack?: () => void;
  /** Conversa sem pedido vinculado: bloqueia gravações em `orders`. */
  orderless?: boolean;
  /** Instância exata escolhida na fila (evita resolver outra conta pelo telefone). */
  conversationNumberId?: string | null;
  /** Na Central da Live, mantém somente o histórico de Direct do Instagram. */
  hideInstagramComments?: boolean;
  /** Quando definido, o botão "Ficha" abre um painel externo (lado a lado) em vez do modal interno. */
  onOpenFicha?: () => void;
  onOpenDetails?: () => void;
  onOpenEditOrder?: () => void;
  onOpenSupport?: () => void;
  /** Recebe o canal de envio desta conversa (usado pela ficha lateral para enviar o PIX). */
  pixChannelRef?: React.MutableRefObject<PixSendChannel | null>;
  onSelectedChannel?: (channel: {id:string|null;provider:string;label:string}) => void;
}

// Status icon now uses shared component

function getMediaType(file: File): 'image' | 'audio' | 'video' | 'document' {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('video/')) return 'video';
  return 'document';
}

function MessageMedia({ msg }: { msg: Message }) {
  return (
    <WhatsAppMediaAttachment
      mediaUrl={msg.media_url}
      mediaType={msg.media_type}
      message={msg.message}
      imageStyle={{ maxHeight: 200 }}
      videoStyle={{ maxHeight: 200 }}
    />
  );
}

interface MetaTemplate {
  name: string;
  status: string;
  category: string;
  language: string;
  components: Array<{
    type: string;
    text?: string;
    format?: string;
    example?: { header_handle?: string[]; body_text?: string[][] };
    buttons?: Array<{ type: string; text: string; url?: string }>;
  }>;
}

export function WhatsAppChat({ order, onBack, orderless = false, conversationNumberId = null, hideInstagramComments = false, onOpenFicha, onOpenDetails, onOpenEditOrder, onOpenSupport, pixChannelRef, onSelectedChannel }: WhatsAppChatProps) {
  const currentUserId = useCurrentUserId();
  const [messages, setMessages] = useState<Message[]>([]);
  // Histórico arquivado (whatsapp_messages_archive), carregado SÓ sob demanda
  // pelo botão "Ler msgs antigas". Nunca entra no polling/broadcast.
  const [archivedMessages, setArchivedMessages] = useState<Message[]>([]);
  const [isLoadingArchive, setIsLoadingArchive] = useState(false);
  const [archiveExhausted, setArchiveExhausted] = useState(false);
  const activeNumberIdRef = useRef<string | null>(null);
  const ARCHIVE_PAGE = 100;
  const [newMessage, setNewMessage] = useState("");
  const [quotedMessage, setQuotedMessage] = useState<QuotedMessageData | null>(null);
  const [quotedFallback, setQuotedFallback] = useState<Record<string, Message>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [selectedMedia, setSelectedMedia] = useState<MediaAttachment | null>(null);
  const [multiItems, setMultiItems] = useState<MultiImageItem[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [isSending, setIsSending] = useState(false);
  const [aiPaused, setAiPaused] = useState(false);
  const [togglingAiPause, setTogglingAiPause] = useState(false);
  const [fichaOpen, setFichaOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [editOrderOpen, setEditOrderOpen] = useState(false);
  const {
    moveOrder: moveOrderRaw,
    setHasUnreadMessages: setHasUnreadMessagesRaw,
    updateOrder: updateOrderRaw,
  } = useDbOrderStore();
  // Conversa sem pedido vinculado: nenhuma escrita em `orders`.
  const moveOrder = useCallback(
    (id: string, stage: OrderStage) => { if (!orderless) moveOrderRaw(id, stage); },
    [orderless, moveOrderRaw]
  );
  const setHasUnreadMessages = useCallback(
    async (id: string, v: boolean) => { if (!orderless) await setHasUnreadMessagesRaw(id, v); },
    [orderless, setHasUnreadMessagesRaw]
  );
  const updateOrder = useCallback(
    async (id: string, updates: any) => { if (!orderless) await updateOrderRaw(id, updates); },
    [orderless, updateOrderRaw]
  );
  const dbOrders = useDbOrderStore((s) => s.orders);
  const dbOrder = useMemo(() => dbOrders.find((o) => o.id === order.id) || null, [dbOrders, order.id]);
  const { getTemplatesByStage, templates, steps: templateSteps, fetchSteps: fetchTemplateSteps } = useTemplateStore();
  useEffect(() => { fetchTemplateSteps(); }, [fetchTemplateSteps]);
  const { selectedNumberId, fetchNumbers, getSelectedNumber, numbers } = useWhatsAppNumberStore();

  // ── Bind chat to the instance of the existing conversation ──
  // Centralized in useConversationInstance: prevents the bug where sends
  // silently switch to whichever instance is globally selected.
  const {
    boundNumberId,
    boundNumber: hookBoundNumber,
    effectiveNumberId: hookEffectiveNumberId,
  } = useConversationInstance(order.whatsapp, { messages });

  // Troca MANUAL da instância desta conversa (ex.: cliente não recebe pela API
  // Meta e precisamos continuar o atendimento por uma instância não-API).
  // Persistida por telefone + conversa (instância de origem) para não "voltar
  // sozinha" ao remontar e para NÃO vazar para a conversa do mesmo telefone
  // em outra instância (o que deixava o chat "sem histórico").
  const overrideStorageKey = `wa-chat-instance:${(order.whatsapp || '').replace(/\D/g, '')}:${conversationNumberId || 'auto'}`;
  const [overrideNumberId, setOverrideNumberIdState] = useState<string | null>(() => {
    try { return localStorage.getItem(overrideStorageKey); } catch { return null; }
  });
  // Re-sincroniza quando a conversa (telefone/instância) muda sem remontar.
  useEffect(() => {
    try { setOverrideNumberIdState(localStorage.getItem(overrideStorageKey)); } catch { setOverrideNumberIdState(null); }
  }, [overrideStorageKey]);
  const setOverrideNumberId = useCallback((id: string | null) => {
    // Escolher a própria instância da conversa = remover override.
    const next = id && id === conversationNumberId ? null : id;
    setOverrideNumberIdState(next);
    try {
      if (next) localStorage.setItem(overrideStorageKey, next);
      else localStorage.removeItem(overrideStorageKey);
    } catch { /* ignore */ }
  }, [overrideStorageKey, conversationNumberId]);
  const effectiveNumberId = overrideNumberId || conversationNumberId || hookEffectiveNumberId;
  const boundNumber = overrideNumberId
    ? (numbers.find((n) => n.id === overrideNumberId) || null)
    : (conversationNumberId
        ? (numbers.find((n) => n.id === conversationNumberId) || null)
        : hookBoundNumber);

  // ── Instagram Direct por esta mesma janela ──
  // Só é possível quando o pedido tem o @ da cliente E esse @ já tem um ID de
  // Direct conhecido (instagram_user_links ou uma DM anterior). Nesse caso as
  // contas de Instagram entram no seletor "Enviar por qual número" e, quando
  // escolhidas, o chat passa a mostrar/enviar pela conversa do Direct.
  const igHandleClean = (order.instagramHandle || '').trim().replace(/^@/, '').toLowerCase();
  const [igUserId, setIgUserId] = useState<string | null>(null);
  const [igUserIdResolved, setIgUserIdResolved] = useState(false);
  const [igDefaultNumberId, setIgDefaultNumberId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setIgUserId(null);
    setIgUserIdResolved(false);
    setIgDefaultNumberId(null);
    if (!igHandleClean) { setIgUserIdResolved(true); return; }
    (async () => {
      let userId: string | null = null;
      const { data: link } = await supabase
        .from('instagram_user_links')
        .select('ig_user_id')
        .ilike('username', igHandleClean)
        .order('last_seen_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      userId = link?.ig_user_id || null;
      // Instância onde essa pessoa já conversou por Direct (para pré-selecionar).
      let lastNumberId: string | null = null;
      if (userId) {
        const { data: m } = await supabase
          .from('whatsapp_messages')
          .select('whatsapp_number_id')
          .eq('channel', 'instagram')
          .eq('phone', userId)
          .not('whatsapp_number_id', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        lastNumberId = (m as any)?.whatsapp_number_id || null;
      } else {
        const { data: m } = await supabase
          .from('whatsapp_messages')
          .select('phone, whatsapp_number_id')
          .eq('channel', 'instagram')
          .ilike('sender_name', `@${igHandleClean}`)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (m?.phone && /^\d+$/.test(m.phone)) {
          userId = m.phone;
          lastNumberId = (m as any)?.whatsapp_number_id || null;
        }
      }
      if (cancelled) return;
      setIgUserId(userId);
      setIgDefaultNumberId(lastNumberId);
      setIgUserIdResolved(true);
    })();
    return () => { cancelled = true; };
  }, [igHandleClean]);

  const isIgMode = (boundNumber?.provider || 'meta') === 'instagram' && !!igUserId;
  const igNumbers = numbers.filter((n) => n.is_active && (n.provider || 'meta') === 'instagram');
  // Segurança: uma troca para Instagram salva anteriormente só vale se ainda
  // conseguimos identificar a cliente no Direct — senão volta para o WhatsApp.
  useEffect(() => {
    if (!igUserIdResolved || igUserId || !overrideNumberId) return;
    const ov = numbers.find((n) => n.id === overrideNumberId);
    if (ov && (ov.provider || 'meta') === 'instagram') setOverrideNumberId(null);
  }, [igUserIdResolved, igUserId, overrideNumberId, numbers, setOverrideNumberId]);



  // Instância dos DISPAROS por API (template Meta): definida pelo evento/live,
  // nunca pela troca manual de instância do chat.
  // (eventMetaNumberId é carregado abaixo a partir da configuração do evento)

  // Meta templates state
  const [showTemplateDialog, setShowTemplateDialog] = useState(false);
  const [metaTemplates, setMetaTemplates] = useState<MetaTemplate[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<MetaTemplate | null>(null);
  const [templateParamValues, setTemplateParamValues] = useState<string[]>([]);

  // ── Follow-up (2ª/3ª) Meta templates configured on the event ──
  const [followupTemplates, setFollowupTemplates] = useState<FollowupTemplate[]>([]);
  // Regra de parcelamento da live (usada nas variáveis {{parcelamento}} etc.)
  const [eventInstallment, setEventInstallment] = useState<{ max: number; minValue: number }>({ max: 0, minValue: 0 });
  const [eventMetaNumberId, setEventMetaNumberId] = useState<string | null>(null);
  /** Instância usada nos disparos de template Meta (config da live) — imune à troca manual do chat. */
  const apiTemplateNumberId = eventMetaNumberId || hookEffectiveNumberId || selectedNumberId || null;

  const [sendingFollowupId, setSendingFollowupId] = useState<string | null>(null);

  // Audio recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const discardRecordingRef = useRef(false);
  // Audio preview (before sending)
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioPreviewFile, setAudioPreviewFile] = useState<File | null>(null);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [isSendingAudio, setIsSendingAudio] = useState(false);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => { fetchNumbers(); }, [fetchNumbers]);

  // Load this event's follow-up templates (2nd/3rd) + its Meta instance.
  const eventId = dbOrder?.event_id ?? null;
  // Ofertas por tamanho: {{total_pix}} usa a mesma conta do servidor quando o pedido tem item de oferta.
  // Pedido sem item de oferta não consulta nada e mantém a conta de sempre.
  const offerProductsKey = useMemo(() => {
    const ps = (dbOrder as any)?.products;
    return hasSizeOfferItem(ps) ? JSON.stringify([...new Set((ps as any[]).map(activeOfferProductId).filter(Boolean))].sort()) : "";
  }, [dbOrder]);
  const [offerPixRule, setOfferPixRule] = useState<OfferPixRule | "erro" | null>(null);
  useEffect(() => {
    if (!offerProductsKey || !eventId) { setOfferPixRule(null); return; }
    let cancelled = false;
    (supabase as any).rpc("campanha_oferta_pix_contexto", { p_event_id: eventId, p_product_ids: JSON.parse(offerProductsKey) })
      .then(({ data, error }: any) => {
        if (cancelled) return;
        if (error) { setOfferPixRule("erro"); return; }
        if (data?.enabled !== true) { setOfferPixRule(null); return; }
        const costs: Record<string, number> = {};
        for (const [k, v] of Object.entries((data.costs || {}) as Record<string, unknown>)) costs[k.toLowerCase()] = Number(v) || 0;
        setOfferPixRule({ costs });
      });
    return () => { cancelled = true; };
  }, [offerProductsKey, eventId]);
  useEffect(() => {
    if (!eventId) { setFollowupTemplates([]); setEventMetaNumberId(null); return; }
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("events")
        .select("followup_templates, whatsapp_number_id, installment_max, installment_min_value")
        .eq("id", eventId)
        .maybeSingle();
      if (cancelled) return;
      setFollowupTemplates((((data as any)?.followup_templates as FollowupTemplate[]) || []).filter((t) => t?.templateName));
      setEventMetaNumberId((data as any)?.whatsapp_number_id || null);
      setEventInstallment({
        max: Number((data as any)?.installment_max || 0),
        minValue: Number((data as any)?.installment_min_value || 0),
      });
    })();
    return () => { cancelled = true; };
  }, [eventId]);

  // Load AI pause state from order store
  useEffect(() => {
    const dbOrder = useDbOrderStore.getState().orders.find(o => o.id === order.id);
    if (dbOrder) setAiPaused(!!dbOrder.ai_paused);
  }, [order.id]);

  const handleToggleAiPause = async () => {
    setTogglingAiPause(true);
    try {
      const newPaused = !aiPaused;
      const customerPhone = (order.whatsapp || '').replace(/\D/g, '');

      // Sync with automation_ai_sessions (same mechanism POS / cooldown uses).
      // Pause = deactivate any active session for this phone.
      // Resume = reactivate the most recent session (if any) for this phone.
      if (customerPhone) {
        const variants = new Set<string>([customerPhone]);
        if (customerPhone.startsWith('55') && customerPhone.length >= 12) variants.add(customerPhone.slice(2));
        else variants.add('55' + customerPhone);

        if (newPaused) {
          await supabase
            .from('automation_ai_sessions')
            .update({ is_active: false })
            .in('phone', [...variants])
            .eq('is_active', true);
        } else {
          // Reactivate the latest session for this phone (if any exists).
          const { data: latest } = await supabase
            .from('automation_ai_sessions')
            .select('id')
            .in('phone', [...variants])
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (latest?.id) {
            await supabase
              .from('automation_ai_sessions')
              .update({ is_active: true, updated_at: new Date().toISOString() })
              .eq('id', latest.id);
          }
        }
      }

      await updateOrder(order.id, {
        ai_paused: newPaused,
        ai_paused_at: newPaused ? new Date().toISOString() : null,
      } as any);
      setAiPaused(newPaused);
      toast.success(newPaused ? 'IA pausada para este pedido' : 'IA retomada');
    } catch (err) {
      console.error('Erro ao alterar pausa da IA:', err);
      toast.error('Erro ao alterar pausa da IA');
    }
    setTogglingAiPause(false);
  };

  // Quando o operador troca a instância manualmente, o guard de instância
  // precisa ser liberado — senão o envio é bloqueado com 409.
  const forceInstanceHeaders = (): Record<string, string> =>
    overrideNumberId ? { 'x-force-instance': 'true' } : {};

  // ── Detect provider for the instance bound to this conversation ──
  const getProvider = (): 'zapi' | 'meta' | 'wasender' | 'uazapi' | 'instagram' | 'messenger' => {
    const num = boundNumber
      ?? (effectiveNumberId ? numbers.find(n => n.id === effectiveNumberId) : null)
      ?? getSelectedNumber();
    if (num?.provider === 'instagram') return 'instagram';
    if (num?.provider === 'messenger') return 'messenger';
    if (num?.provider === 'zapi') return 'zapi';
    if (num?.provider === 'wasender') return 'wasender';
    if (num?.provider === 'uazapi') return 'uazapi';
    return 'meta';
  };
  const isZapiProvider = () => getProvider() === 'zapi';

  // ── Send via uazapi ──
  const sendViaUazapi = async (
    phoneNumber: string,
    message: string,
    type: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text',
    mediaUrl?: string,
    caption?: string,
    quotedMessageId?: string | null,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> => {
    try {
      if (type !== 'text' && mediaUrl) {
        const { data, error } = await supabase.functions.invoke('uazapi-send-media', {
          body: { phone: phoneNumber, mediaUrl, mediaType: type, caption: caption || message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
          headers: forceInstanceHeaders(),
        });
        if (error) return { success: false, error: error.message };
        if (data?.success) return { success: true, messageId: data?.messageId };
        return { success: false, error: data?.error || 'Erro ao enviar' };
      }
      const { data, error } = await supabase.functions.invoke('uazapi-send-message', {
        body: { phone: phoneNumber, message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
        headers: forceInstanceHeaders(),
      });
      if (error) return { success: false, error: error.message };
      if (data?.success) return { success: true, messageId: data?.messageId };
      return { success: false, error: data?.error || 'Erro ao enviar' };
    } catch (err) {
      return { success: false, error: 'Erro de conexão' };
    }
  };

  // ── Send via Z-API ──
  const sendViaZapi = async (
    phoneNumber: string,
    message: string,
    quotedMessageId?: string | null,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> => {
    try {
      const { data, error } = await supabase.functions.invoke('zapi-send-message', {
        body: { phone: phoneNumber, message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
        headers: forceInstanceHeaders(),
      });
      if (error) return { success: false, error: error.message };
      if (data?.success) return { success: true, messageId: data?.messageId || data?.data?.zapiMessageId || data?.data?.messageId || data?.data?.zaapId || data?.data?.id };
      return { success: false, error: data?.error || 'Erro ao enviar' };
    } catch (err) {
      return { success: false, error: 'Erro de conexão' };
    }
  };

  // ── Send via WaSender ──
  const sendViaWasender = async (
    phoneNumber: string,
    message: string,
    type: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text',
    mediaUrl?: string,
    caption?: string,
    quotedMessageId?: string | null,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> => {
    try {
      if (type !== 'text' && mediaUrl) {
        const { data, error } = await supabase.functions.invoke('wasender-send-media', {
          body: { phone: phoneNumber, mediaUrl, mediaType: type, caption: caption || message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
          headers: forceInstanceHeaders(),
        });
        if (error) return { success: false, error: error.message };
        if (data?.success) return { success: true, messageId: data?.messageId };
        return { success: false, error: data?.error || 'Erro ao enviar' };
      }
      const { data, error } = await supabase.functions.invoke('wasender-send-message', {
        body: { phone: phoneNumber, message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
        headers: forceInstanceHeaders(),
      });
      if (error) return { success: false, error: error.message };
      if (data?.success) return { success: true, messageId: data?.messageId };
      return { success: false, error: data?.error || 'Erro ao enviar' };
    } catch (err) {
      return { success: false, error: 'Erro de conexão' };
    }
  };

  // ── Send via Meta API using selected number ──
  const sendViaMeta = async (
    phoneNumber: string,
    message: string,
    type: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text',
    mediaUrl?: string,
    caption?: string,
    quotedMessageId?: string | null,
  ): Promise<{ success: boolean; messageId?: string; mediaType?: string; error?: string }> => {
    try {
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          phone: phoneNumber,
          message,
          type,
          mediaUrl,
          caption,
          whatsappNumberId: effectiveNumberId,
          quotedMessageId: quotedMessageId || undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        return { success: true, messageId: data.messageId, mediaType: data.mediaType };
      }
      return { success: false, error: data.error || 'Erro ao enviar' };
    } catch (err) {
      return { success: false, error: 'Erro de conexão' };
    }
  };

  // ── Send Instagram Direct / Messenger through the matching Meta account ──
  const sendViaMessenger = async (
    recipientId: string,
    message: string,
    channel: 'instagram' | 'messenger',
    type: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text',
    mediaUrl?: string,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> => {
    try {
      const { data, error } = await supabase.functions.invoke('meta-messenger-send', {
        body: {
          recipientId,
          message,
          channel,
          type: type === 'document' ? 'file' : type,
          mediaUrl,
          whatsapp_number_id: effectiveNumberId,
        },
        headers: forceInstanceHeaders(),
      });
      if (error) return { success: false, error: error.message };
      if (data?.success) return { success: true, messageId: data.messageId };
      return { success: false, error: data?.error || 'Erro ao enviar Direct' };
    } catch {
      return { success: false, error: 'Erro de conexão' };
    }
  };

  // ── Unified send that routes based on provider ──
  const sendMessage = async (
    phoneNumber: string,
    message: string,
    type: 'text' | 'image' | 'video' | 'audio' | 'document' = 'text',
    mediaUrl?: string,
    caption?: string,
    quotedMessageId?: string | null,
  ): Promise<{ success: boolean; messageId?: string; mediaType?: string; error?: string }> => {
    const provider = getProvider();
    if (provider === 'instagram' || provider === 'messenger') {
      return sendViaMessenger(phoneNumber, message, provider, type, mediaUrl);
    }
    if (provider === 'wasender') {
      return sendViaWasender(phoneNumber, message, type, mediaUrl, caption, quotedMessageId);
    }
    if (provider === 'uazapi') {
      return sendViaUazapi(phoneNumber, message, type, mediaUrl, caption, quotedMessageId);
    }
    if (provider === 'zapi') {
      if (type !== 'text' && mediaUrl) {
        // Z-API media send
        try {
          const { data, error } = await supabase.functions.invoke('zapi-send-media', {
            body: { phone: phoneNumber, mediaUrl, mediaType: type, caption: caption || message, whatsapp_number_id: effectiveNumberId, quotedMessageId: quotedMessageId || undefined },
          });
          if (error) return { success: false, error: error.message };
          if (data?.success) {
            return {
              success: true,
              messageId: data?.messageId || data?.data?.messageId || data?.data?.zaapId || data?.data?.id,
            };
          }
          return { success: false, error: data?.error || 'Erro ao enviar' };
        } catch (err) {
          return { success: false, error: 'Erro de conexão' };
        }
      }
      return sendViaZapi(phoneNumber, message, quotedMessageId);
    }
    return sendViaMeta(phoneNumber, message, type, mediaUrl, caption, quotedMessageId);
  };

  const phone = order.whatsapp || '';
  const contactName = order.instagramHandle?.trim()
    ? (order.instagramHandle.startsWith('@') ? order.instagramHandle : `@${order.instagramHandle}`)
    : 'Sem identificação';
  const currentStage = STAGES.find(s => s.id === order.stage);

  const fichaOrder = {
    id: order.id,
    customer: {
      instagram_handle: order.instagramHandle || "",
      whatsapp: order.whatsapp || "",
    },
  } as unknown as DbOrder;

  // Normalize phone for database queries - ensures 9th digit is present
  const normalizedPhone = normalizeBRPhone(phone);
  const phoneVariations = buildPhoneVariations(phone);

  // Endereço para {{endereco}}: a ficha (customers) não guarda endereço — ele
  // fica no cadastro preenchido no carrinho (customer_registrations). Busca uma
  // vez por pedido: deste pedido; senão o último cadastro do mesmo cliente.
  const [regAddress, setRegAddress] = useState<any>(null);
  const regCustomerId = (dbOrder as any)?.customer_id || null;
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cols = 'address, address_number, complement, neighborhood, city, state, cep';
      let { data } = await supabase.from('customer_registrations').select(cols)
        .eq('order_id', order.id).not('address', 'is', null).order('created_at', { ascending: false }).limit(1);
      let row: any = data?.[0] || null;
      if (!row && regCustomerId) {
        ({ data } = await supabase.from('customer_registrations').select(cols)
          .eq('customer_id', regCustomerId).not('address', 'is', null).order('created_at', { ascending: false }).limit(1));
        row = data?.[0] || null;
      }
      if (!cancelled) setRegAddress(row);
    })();
    return () => { cancelled = true; };
  }, [order.id, regCustomerId]);


  const getTemplateVariables = () => {
    // Total REAL do pedido (mesma conta do checkout): subtotal − desconto + frete.
    // Sem isso a mensagem mostrava o valor cheio e confundia a cliente.
    const subtotalValue = order.products.reduce((sum, p) => sum + p.price * p.quantity, 0);
    const dOrder = dbOrder as any;
    const discountAmount = dOrder?.discount_type && dOrder?.discount_value
      ? dOrder.discount_type === 'percentage'
        ? subtotalValue * (Number(dOrder.discount_value) / 100)
        : Number(dOrder.discount_value)
      : 0;
    const shippingValue = dOrder?.free_shipping ? 0 : Number(dOrder?.shipping_cost || 0);
    const totalValue = Math.round(Math.max(0, subtotalValue - discountAmount + shippingValue) * 100) / 100;
    const productsList = order.products
      .map((p) => `• ${p.quantity}x ${p.title} - R$ ${(p.price * p.quantity).toFixed(2)}`)
      .join('\n');

    const normalizedInstagram = order.instagramHandle?.trim()
      ? (order.instagramHandle.startsWith('@') ? order.instagramHandle : `@${order.instagramHandle}`)
      : '';

    // {{nome}} = PRIMEIRO NOME da ficha do cliente. Só cai no @ do Instagram
    // quando a ficha ainda não tem nome completo preenchido.
    const fullName = String((dbOrder?.customer as any)?.full_name || '').trim();
    const rawFirst = fullName
      ? fullName.split(/\s+/)[0]
      : normalizedInstagram.replace('@', '').split(/[._\s\d]/)[0] || '';
    const firstName = rawFirst ? rawFirst.charAt(0).toUpperCase() + rawFirst.slice(1) : '';

    // Pix (5% de desconto) e parcelamento conforme a regra da live.
    // Pedido com cashback ou voucher NÃO ganha os 5% de Pix (seria desconto em dobro).
    const hasCredit = !!(dOrder?.cashback_id || Number(dOrder?.cashback_amount || 0) > 0 || dOrder?.voucher_id || Number(dOrder?.voucher_amount || 0) > 0);
    let pixValue = hasCredit ? totalValue : totalValue * 0.95;
    if (offerProductsKey && offerPixRule) {
      // Na dúvida (regra não carregou) a mensagem não promete desconto de Pix.
      pixValue = offerPixRule === "erro" ? totalValue : offerPixTotals({
        products: dOrder?.products || [], discountType: dOrder?.discount_type, discountValue: dOrder?.discount_value,
        shipping: shippingValue, pixPct: 5, noPix: hasCredit, rule: offerPixRule,
      }).pixTotal;
    }
    const evMax = eventInstallment.max > 0 ? eventInstallment.max : 6;
    const maxParcelas = totalValue >= (eventInstallment.minValue || 0)
      ? Math.max(1, evMax)
      : Math.max(1, Math.min(evMax, 6));
    const parcela = maxParcelas > 0 ? totalValue / maxParcelas : totalValue;

    // {{endereco}} = endereço da ficha do cliente (mesmos campos do modal do
    // WhatsApp). Fica vazio quando a ficha ainda não tem endereço cadastrado.
    const baseCust = (dbOrder?.customer as any) || {};
    const cust = String(baseCust.address || '').trim() ? baseCust : (regAddress || {});
    const cleanAddr = (v: unknown) => String(v || '').trim();
    const addrStreet = cleanAddr(cust.address);
    const hasRealAddress = addrStreet && addrStreet !== 'Pendente';
    const addrParts: string[] = [];
    if (hasRealAddress) {
      let line1 = addrStreet;
      const num = cleanAddr(cust.address_number);
      if (num && num !== '0') line1 += `, ${num}`;
      const compl = cleanAddr(cust.complement);
      if (compl) line1 += ` - ${compl}`;
      addrParts.push(line1);
      const bairro = cleanAddr(cust.neighborhood);
      if (bairro) addrParts.push(bairro);
      const cidade = cleanAddr(cust.city);
      const uf = cleanAddr(cust.state);
      if (cidade || uf) addrParts.push([cidade, uf].filter(Boolean).join('/'));
      const cepDigits = cleanAddr(cust.cep).replace(/\D/g, '');
      if (cepDigits && cepDigits !== '00000000') {
        addrParts.push(`CEP ${cepDigits.replace(/^(\d{5})(\d{3})$/, '$1-$2')}`);
      }
    }
    const endereco = addrParts.join(', ');

    return {
      nome: firstName,
      nome_completo: fullName,
      instagram: normalizedInstagram,
      whatsapp: order.whatsapp || '',
      link_carrinho: order.cartLink || '',
      total: totalValue.toFixed(2),
      total_pix: pixValue.toFixed(2),
      desconto_pix: (totalValue - pixValue).toFixed(2),
      parcelas_max: String(maxParcelas),
      valor_parcela: parcela.toFixed(2),
      parcelamento: maxParcelas > 1
        ? `até ${maxParcelas}x de R$ ${parcela.toFixed(2)} sem juros`
        : `R$ ${totalValue.toFixed(2)} à vista`,
      produtos: productsList || 'Nenhum produto',
      produtos_curto: order.products.map((p) => `${p.quantity}x ${p.title}`).join(', '),
      endereco,
    };
  };

  // Sequência de requisições: descarta respostas de uma carga antiga (ex.: o
  // operador trocou de instância enquanto o fetch anterior estava em voo). Sem
  // isso o histórico "voltava sozinho" para a instância anterior.
  const loadSeqRef = useRef(0);
  // Janela: só as N mensagens MAIS RECENTES (antes vinha o histórico inteiro,
  // em ordem crescente e cortado em 1000 — lento e às vezes sem as últimas).
  const MSG_WINDOW_STEP = 150;
  const windowSizeRef = useRef(MSG_WINDOW_STEP);
  const hasOlderLiveRef = useRef(false);
  const msgSigRef = useRef('');
  // Instância resolvida da conversa (cache por telefone): evita 1 consulta extra a cada recarga.
  const resolvedNumberRef = useRef<{ key: string; id: string | null } | null>(null);
  const applyMessages = (rows: Message[]) => {
    const sig = rows.length + '|' + rows.map((m) => `${m.id}:${m.status ?? ''}`).join(',');
    if (sig === msgSigRef.current) return; // nada mudou: não re-renderiza nem rola a tela
    msgSigRef.current = sig;
    setMessages(rows);
  };
  const loadMessages = async () => {
    const seq = ++loadSeqRef.current;
    const windowSize = windowSizeRef.current;

    // Modo Instagram: a conversa é o Direct (phone = ID do IG da cliente) na
    // conta de Instagram escolhida — nunca mistura com o WhatsApp.
    if (isIgMode && igUserId && overrideNumberId) {
      let igQuery = supabase
        .from('whatsapp_messages')
        .select('*')
        .eq('phone', igUserId)
        .eq('whatsapp_number_id', overrideNumberId);
      if (hideInstagramComments) igQuery = igQuery.not('message', 'like', '💬 Comentário%');
      const { data: igData, error: igErr } = await igQuery.order('created_at', { ascending: false }).limit(windowSize);
      if (seq !== loadSeqRef.current) return;
      activeNumberIdRef.current = overrideNumberId;
      if (igErr) console.error('Error loading Instagram messages:', igErr);
      else {
        const rows = ((igData as Message[]) || []).reverse();
        hasOlderLiveRef.current = rows.length >= windowSize;
        applyMessages(rows);
      }
      setIsLoading(false);
      return;
    }

    // Quando o operador troca a instância manualmente, o histórico deve ser o
    // daquela instância. Sem override, resolve pela última mensagem da conversa.
    let convNumberId: string | null = overrideNumberId || conversationNumberId;
    const resolveKey = phoneVariations.join(',');
    if (!convNumberId && resolvedNumberRef.current?.key === resolveKey) {
      convNumberId = resolvedNumberRef.current.id;
    } else if (!convNumberId) {
      const { data: instRow } = await supabase
        .from('whatsapp_messages')
        .select('whatsapp_number_id')
        .in('phone', phoneVariations)
        .not('whatsapp_number_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (seq !== loadSeqRef.current) return;
      convNumberId = (instRow as any)?.whatsapp_number_id ?? null;
      resolvedNumberRef.current = { key: resolveKey, id: convNumberId };
    }

    // Load messages scoped to that instance (mirrors pages/Chat.tsx L416-418).
    // When the conversation has no instance history at all, show only the
    // unattributed (NULL) messages instead of merging every instance.
    let query = supabase
      .from('whatsapp_messages')
      .select('*')
      .in('phone', phoneVariations);
    if (hideInstagramComments) {
      query = query.not('message', 'like', '💬 Comentário%');
    }
    query = convNumberId
      ? query.eq('whatsapp_number_id', convNumberId)
      : query.is('whatsapp_number_id', null);

    const { data, error } = await query.order('created_at', { ascending: false }).limit(windowSize);
    if (seq !== loadSeqRef.current) return; // resposta obsoleta
    activeNumberIdRef.current = convNumberId;

    if (error) {
      console.error('Error loading messages:', error);
    } else {
      const rows = ((data as Message[]) || []).reverse();
      hasOlderLiveRef.current = rows.length >= windowSize;
      applyMessages(rows);
    }
    setIsLoading(false);
  };
  // Sempre aponta para a versão mais recente (instância/telefone atuais) para
  // que polling e broadcast nunca usem um closure antigo.
  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;

  // "Ler msgs antigas": UMA consulta pontual ao arquivo, restrita a este telefone
  // + esta instância + anterior à mensagem mais antiga já exibida (100 por vez).
  // Usa o índice (phone, whatsapp_number_id, created_at) — não gera polling.
  const loadArchivedMessages = async () => {
    if (isLoadingArchive || archiveExhausted) return;
    // Ainda há mensagens recentes não carregadas: amplia a janela antes de ir ao arquivo
    // (assim não fica buraco entre as recentes e as arquivadas).
    if (hasOlderLiveRef.current && archivedMessages.length === 0) {
      setIsLoadingArchive(true);
      windowSizeRef.current += MSG_WINDOW_STEP * 2;
      try { await loadMessagesRef.current(); } finally { setIsLoadingArchive(false); }
      return;
    }
    setIsLoadingArchive(true);
    try {
      const oldest = archivedMessages[0]?.created_at ?? messages[0]?.created_at ?? null;
      const convNumberId = activeNumberIdRef.current;
      let q = supabase
        .from('whatsapp_messages_archive' as any)
        .select('*')
        .in('phone', isIgMode && igUserId ? [igUserId] : phoneVariations);
      q = convNumberId ? q.eq('whatsapp_number_id', convNumberId) : q.is('whatsapp_number_id', null);
      if (hideInstagramComments) q = q.not('message', 'like', '💬 Comentário%');
      if (oldest) q = q.lt('created_at', oldest);
      const { data, error } = await q.order('created_at', { ascending: false }).limit(ARCHIVE_PAGE);
      if (error) throw error;
      const rows = ((data as unknown as Message[]) || []).reverse();
      if (rows.length < ARCHIVE_PAGE) setArchiveExhausted(true);
      if (rows.length > 0) {
        setArchivedMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...rows.filter((r) => !seen.has(r.id)), ...prev];
        });
      } else if (!oldest) {
        toast.info('Nenhuma mensagem antiga arquivada para esta conversa nesta instância.');
      }
    } catch (e) {
      console.error('Error loading archived messages:', e);
      toast.error('Não foi possível carregar as mensagens antigas.');
    } finally {
      setIsLoadingArchive(false);
    }
  };

  useEffect(() => {
    setIsLoading(true);
    windowSizeRef.current = MSG_WINDOW_STEP;
    hasOlderLiveRef.current = false;
    msgSigRef.current = '';
    setMessages([]);
    setArchivedMessages([]);
    setArchiveExhausted(false);
    loadMessages();
    // Mark messages as read when chat is opened
    setHasUnreadMessages(order.id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedPhone, order.id, overrideNumberId, conversationNumberId, hideInstagramComments, setHasUnreadMessages, isIgMode, igUserId]);

  const displayMessages = archivedMessages.length > 0 ? [...archivedMessages, ...messages] : messages;

  // A mensagem original pode ter saído da janela ativa. Busca pontualmente no
  // histórico corrente e, se necessário, no arquivo para ainda mostrar a citação.
  useEffect(() => {
    const loadedIds = new Set(displayMessages.map((m) => m.message_id).filter(Boolean) as string[]);
    const missing = Array.from(new Set(
      displayMessages
        .map((m) => m.quoted_message_id)
        .filter((id): id is string => !!id && !loadedIds.has(id) && !quotedFallback[id]),
    ));
    if (!missing.length) return;
    let cancelled = false;
    (async () => {
      const select = 'id, phone, message, direction, message_id, status, created_at, media_type, media_url, whatsapp_number_id, quoted_message_id, sender_name';
      const { data: active } = await supabase.from('whatsapp_messages').select(select).in('message_id', missing);
      const found = new Set((active || []).map((row: any) => row.message_id));
      const stillMissing = missing.filter((id) => !found.has(id));
      let archived: any[] = [];
      if (stillMissing.length) {
        const result = await supabase.from('whatsapp_messages_archive' as any).select(select).in('message_id', stillMissing);
        archived = (result.data as any[]) || [];
      }
      if (cancelled) return;
      const next: Record<string, Message> = {};
      for (const row of [...(active || []), ...archived] as Message[]) {
        if (row.message_id) next[row.message_id] = row;
      }
      if (Object.keys(next).length) setQuotedFallback((prev) => ({ ...prev, ...next }));
    })();
    return () => { cancelled = true; };
  }, [displayMessages, quotedFallback]);

  useEffect(() => {
    setQuotedMessage(null);
    setQuotedFallback({});
  }, [normalizedPhone, effectiveNumberId]);

  const selectQuotedMessage = (msg: Message) => {
    if (!msg.message_id) {
      toast.info('Esta mensagem antiga não possui identificação do WhatsApp e não pode ser citada.');
      return;
    }
    setQuotedMessage({
      message_id: msg.message_id,
      message: msg.message || '',
      sender_name: msg.sender_name || undefined,
      direction: msg.direction,
      media_type: msg.media_type,
    });
    inputRef.current?.focus();
  };

  const scrollToQuotedMessage = (messageId: string) => {
    const el = document.getElementById(`event-wa-msg-${messageId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('ring-2', 'ring-primary');
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-primary'), 1800);
  };


  // New WhatsApp messages broadcast (postgres_changes removed for CPU).
  // Payload carries minimal info — we filter by phone, then refetch.
  useWaMessageBroadcast((payload) => {
    if (!payload?.phone) return;
    const matchesWa = phoneVariations.includes(payload.phone);
    const matchesIg = !!igUserId && payload.phone === igUserId;
    if (!matchesWa && !matchesIg) return;
    loadMessagesRef.current();
    if (payload.direction === 'incoming') {
      setHasUnreadMessages(order.id, false);
    }
  });

  // Status (✓✓) refresh: refetch every 15s while open (via ref → sem closure velho).
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') loadMessagesRef.current();
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const handleStageChange = (newStage: OrderStage) => {
    moveOrder(order.id, newStage);
  };

  const handleEmojiSelect = (emoji: string) => {
    setNewMessage((prev) => prev + emoji);
    inputRef.current?.focus();
  };

  const handleTemplateSelect = (templateMessage: string) => {
    const variables = getTemplateVariables();
    const filledMessage = applyTemplateVariables(templateMessage, variables);
    setNewMessage(filledMessage);
    inputRef.current?.focus();
  };

  // Etapa do atendimento: escolhe uma redação em RODÍZIO entre todas as
  // variações cadastradas (anti-spam nas instâncias não oficiais).
  const handleStepSelect = async (step: number) => {
    const pool = templates.filter((t) => Number(t.funnel_step) === step);
    if (pool.length === 0) {
      toast.error('Nenhuma mensagem cadastrada nesta etapa.');
      return;
    }
    const scope = hookEffectiveNumberId || selectedNumberId || 'global';
    const msg = await pickStepMessage(step, scope, pool);
    if (!msg) { toast.error('Nenhuma redação válida nesta etapa.'); return; }
    handleTemplateSelect(msg);
  };

  const prepareMultiImages = async (files: File[]) => {
    const { getMaxSizeForType, getMaxSizeLabel } = await import('@/constants/mediaLimits');
    let normalize: ((f: File) => Promise<File>) | null = null;
    try { normalize = (await import('@/lib/imageOrientation')).normalizeImageOrientation; } catch { /* opcional */ }
    const out: File[] = [];
    for (const f of files) {
      let file = f;
      if (normalize) { try { file = await normalize(f); } catch { /* mantém original */ } }
      if (file.size > getMaxSizeForType(file.type)) { toast.error(`${f.name}: muito grande (limite ${getMaxSizeLabel(file.type)}).`); continue; }
      out.push(file);
    }
    return out;
  };

  const closeMulti = () => {
    setMultiItems((prev) => { prev.forEach((i) => URL.revokeObjectURL(i.previewUrl)); return []; });
  };

  const confirmMulti = async (items: MultiImageItem[], onProgress: (n: number) => void) => {
    const targetId = isIgMode && igUserId ? igUserId : phone;
    const storedPhone = isIgMode && igUserId ? igUserId : normalizedPhone;
    if (isIgMode && !targetId) { toast.error('Esta cliente ainda não tem conversa no Direct.'); return; }
    // Citação só na primeira foto.
    let quotedId = quotedMessage?.message_id || null;
    let failed = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const caption = it.caption.trim();
      const mediaUrl = await uploadMediaToStorage(it.file);
      if (!mediaUrl) { failed++; onProgress(i + 1); continue; }
      const result = await sendMessage(targetId, caption, 'image', mediaUrl, caption || undefined, quotedId);
      if (result.success) {
        await supabase.from('whatsapp_messages').insert({
          phone: storedPhone,
          message: caption || '[image]',
          direction: 'outgoing',
          status: 'sent',
          media_type: 'image',
          media_url: mediaUrl,
          message_id: result.messageId || null,
          whatsapp_number_id: effectiveNumberId || null,
          channel: getProvider() === 'instagram' || getProvider() === 'messenger' ? getProvider() : 'whatsapp',
          sender_user_id: currentUserId || null,
          quoted_message_id: quotedId,
        });
        quotedId = null;
      } else {
        failed++;
      }
      onProgress(i + 1);
      if (i < items.length - 1) await new Promise((r) => setTimeout(r, 1500));
    }
    if (failed < items.length) {
      updateOrder(order.id, { last_sent_message_at: new Date().toISOString() });
      setQuotedMessage(null);
    }
    if (failed) toast.error(`${failed} foto(s) não foram enviadas.`);
    closeMulti();
  };

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const allFiles = Array.from(event.target.files || []);
    const file = allFiles[0];
    if (!file) return;
    if (allFiles.length > 1) {
      event.target.value = '';
      const imgs = allFiles.filter((f) => f.type.startsWith('image/'));
      if (imgs.length > MAX_MULTI_IMAGES) toast.info(`Só as primeiras ${MAX_MULTI_IMAGES} fotos foram adicionadas.`);
      const prepared = await prepareMultiImages(imgs.slice(0, MAX_MULTI_IMAGES));
      if (prepared.length) setMultiItems(makeMultiImageItems(prepared));
      return;
    }

    const { getMaxSizeForType, getMaxSizeLabel, getMediaTypeLabel } = await import('@/constants/mediaLimits');
    if (file.size > getMaxSizeForType(file.type)) {
      toast.error(`${getMediaTypeLabel(file.type)} muito grande. O limite é ${getMaxSizeLabel(file.type)}.`);
      return;
    }

    const type = getMediaType(file);
    const previewUrl = URL.createObjectURL(file);
    setSelectedMedia({ file, type, previewUrl });
    event.target.value = '';
  };

  const handleSend = async () => {
    if (isSending || isUploading) return;

    // Destino e "telefone" gravado: no modo Instagram é o ID do Direct da cliente.
    const targetId = isIgMode && igUserId ? igUserId : phone;
    const storedPhone = isIgMode && igUserId ? igUserId : normalizedPhone;
    if (isIgMode && !targetId) { toast.error('Esta cliente ainda não tem conversa no Direct.'); return; }

    // Send media if selected
    if (selectedMedia) {
      setIsUploading(true);
      
      const mediaUrl = await uploadMediaToStorage(selectedMedia.file);
      if (!mediaUrl) {
        setIsUploading(false);
        return;
      }

      const tempId = `temp-${Date.now()}`;
      const tempMessage: Message = {
        id: tempId,
        phone: storedPhone,
        message: newMessage.trim() || '',
        direction: 'outgoing',
        message_id: null,
        status: 'sending',
        created_at: new Date().toISOString(),
        media_type: selectedMedia.type,
        media_url: selectedMedia.previewUrl,
        quoted_message_id: quotedMessage?.message_id || null,
      };
      setMessages((prev) => [...prev, tempMessage]);

      setIsSending(true);
      const quotedId = quotedMessage?.message_id || null;
      const result = await sendMessage(targetId, newMessage.trim() || '', selectedMedia.type, mediaUrl, newMessage.trim() || undefined, quotedId);
      setIsSending(false);

      if (result.success) {
        const sentMediaType = result.mediaType || selectedMedia.type;
        await supabase.from('whatsapp_messages').insert({
          phone: storedPhone,
          message: newMessage.trim() || `[${sentMediaType}]`,
          direction: 'outgoing',
          status: 'sent',
          media_type: sentMediaType,
          media_url: mediaUrl,
          message_id: result.messageId || null,
          whatsapp_number_id: effectiveNumberId || null,
          channel: getProvider() === 'instagram' || getProvider() === 'messenger' ? getProvider() : 'whatsapp',
          sender_user_id: currentUserId || null,
          quoted_message_id: quotedId,
        });
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        // Track that we sent a message for no-response timer
        updateOrder(order.id, { last_sent_message_at: new Date().toISOString() });
        setQuotedMessage(null);
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, status: 'failed' } : m))
        );
      }

      URL.revokeObjectURL(selectedMedia.previewUrl);
      setSelectedMedia(null);
      setNewMessage("");
      setIsUploading(false);
      return;
    }

    // Send text message
    if (!newMessage.trim()) return;

    const messageText = newMessage.trim();
    const quotedId = quotedMessage?.message_id || null;
    setNewMessage("");

    const tempId = `temp-${Date.now()}`;
    const tempMessage: Message = {
      id: tempId,
      phone: storedPhone,
      message: messageText,
      direction: 'outgoing',
      message_id: null,
      status: 'sending',
      created_at: new Date().toISOString(),
      quoted_message_id: quotedId,
    };
    setMessages((prev) => [...prev, tempMessage]);

    setIsSending(true);
    const result = await sendMessage(targetId, messageText, 'text', undefined, undefined, quotedId);
    setIsSending(false);

    if (result.success) {
      await supabase.from('whatsapp_messages').insert({
        phone: storedPhone,
        message: messageText,
        direction: 'outgoing',
        status: 'sent',
        message_id: result.messageId || null,
        whatsapp_number_id: effectiveNumberId || null,
        channel: getProvider() === 'instagram' || getProvider() === 'messenger' ? getProvider() : 'whatsapp',
        sender_user_id: currentUserId || null,
        quoted_message_id: quotedId,
      });
      // Deactivate any active AI session so AI doesn't respond while operator is chatting
      await supabase
        .from('automation_ai_sessions')
        .update({ is_active: false })
        .eq('phone', normalizedPhone)
        .eq('is_active', true);
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      // Track that we sent a message for no-response timer
      updateOrder(order.id, { last_sent_message_at: new Date().toISOString() });
      setQuotedMessage(null);
      
      // Auto-move to awaiting_payment when sending a payment link
      if (messageText.includes('/checkout/') || messageText.includes('link_carrinho') || (order.cartLink && messageText.includes(order.cartLink))) {
        if (result.messageId && effectiveNumberId) {
          const { error } = await supabase.rpc('live_followup_mark_manual_cart', { p_order_id: order.id, p_message_id: result.messageId, p_number_id: effectiveNumberId });
          if (error) console.error('[followup manual cart]', error.message);
        }
        const { moveOrder } = useDbOrderStore.getState();
        moveOrder(order.id, 'awaiting_payment');
      }
    } else {
      setNewMessage(messageText);
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, status: 'failed' } : m))
      );
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleDeleteMessage = async (msg: Message) => {
    if (!phone) throw new Error('No phone selected');

    if (msg.message_id) {
      const res = await supabase.functions.invoke('zapi-delete-message', {
        body: {
          phone,
          messageId: msg.message_id,
          dbMessageId: msg.id,
          whatsapp_number_id: (msg as any).whatsapp_number_id || effectiveNumberId,
        },
      });

      if (res.error || res.data?.error) {
        const reason = await extractDeleteFailureReason(res);
        console.warn('[events-chat/delete] external delete failed, removing locally. Reason:', reason, res.error || res.data?.error);
        await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
        toast.warning('Apagada apenas no sistema', {
          description: `O WhatsApp não apagou no celular do cliente. Motivo: ${reason}`,
          duration: 10000,
        });
      } else {
        toast.success('Apagada para todos', {
          description: 'A mensagem foi removida também do WhatsApp do cliente.',
        });
      }
    } else {
      await supabase.from('whatsapp_messages').delete().eq('id', msg.id);
      toast.warning('Apagada apenas no sistema', {
        description: 'Esta mensagem não tem identificador do WhatsApp e não pode ser apagada no celular do cliente.',
      });
    }

    await loadMessages();
  };

  const getStageColorClass = (stageId: OrderStage) => {
    const colors: Record<OrderStage, string> = {
      pre_sale: 'bg-[hsl(var(--stage-pre-sale))]',
      incomplete_order: 'bg-[hsl(var(--stage-incomplete))]',
      awaiting_confirmation: 'bg-[hsl(var(--stage-awaiting-confirm))]',
      new: 'bg-[hsl(var(--stage-new))]',
      contacted: 'bg-[hsl(var(--stage-contacted))]',
      no_response: 'bg-[hsl(var(--stage-no-response))]',
      awaiting_payment: 'bg-[hsl(var(--stage-awaiting))]',
      paid: 'bg-[hsl(var(--stage-paid))]',
      awaiting_shipping: 'bg-[hsl(var(--stage-awaiting-shipping))]',
      awaiting_mototaxi: 'bg-[hsl(var(--stage-awaiting-mototaxi))]',
      awaiting_pickup: 'bg-[hsl(var(--stage-awaiting-pickup))]',
      completed: 'bg-[hsl(var(--stage-completed))]',
      shipped: 'bg-[hsl(var(--stage-shipped))]',
      cancelled: 'bg-[hsl(var(--stage-cancelled))]',
      collect_next_day: 'bg-[hsl(var(--stage-collect-next-day))]',
    };
    return colors[stageId];
  };

  // ── Meta Templates ──
  const fetchMetaTemplates = async () => {
    setIsLoadingTemplates(true);
    try {
      // Use the instance bound to THIS conversation / event (e.g. META PÉROLA),
      // not whichever instance happens to be globally selected. Sending uses
      // effectiveNumberId, so template listing must match it or the operator
      // sees templates from the wrong WhatsApp Business account.
      // Disparo por API sempre segue a instância configurada na live/evento —
      // a troca manual do chat NÃO altera o caminho dos templates Meta.
      const templateNumberId = apiTemplateNumberId;
      const params = templateNumberId ? `?whatsappNumberId=${templateNumberId}` : '';
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-get-templates${params}`;
      const res = await fetch(url, {
        headers: {
          'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
        },
      });
      const result = await res.json();
      if (result.templates) {
        setMetaTemplates(result.templates);
      } else {
        toast.error(result?.details?.error?.message || 'Erro ao buscar templates');
      }
    } catch (err) {
      toast.error('Erro ao buscar templates');
    }
    setIsLoadingTemplates(false);
  };

  const getMetaTemplateParamCount = (template: MetaTemplate): number => {
    const bodyComp = template.components.find(c => c.type === 'BODY');
    if (!bodyComp?.text) return 0;
    const matches = bodyComp.text.match(/\{\{\d+\}\}/g);
    return matches ? matches.length : 0;
  };

  const handleSelectMetaTemplate = (template: MetaTemplate) => {
    const paramCount = getMetaTemplateParamCount(template);
    if (paramCount > 0) {
      setSelectedTemplate(template);
      setTemplateParamValues(new Array(paramCount).fill(''));
    } else {
      handleSendMetaTemplate(template, []);
    }
  };

  const handleSendMetaTemplate = async (template: MetaTemplate, paramValues: string[]) => {
    setShowTemplateDialog(false);
    setSelectedTemplate(null);

    const components: Array<{ type: string; parameters: Array<{ type: string; text: string }> }> = [];
    if (paramValues.length > 0) {
      components.push({
        type: 'body',
        parameters: paramValues.map(val => ({ type: 'text', text: val })),
      });
    }

    const headerComp = template.components.find(c => c.type === 'HEADER');
    if (headerComp?.format === 'IMAGE' && headerComp.example?.header_handle?.[0]) {
      components.push({
        type: 'header',
        parameters: [{ type: 'image', image: { link: headerComp.example.header_handle[0] } } as any],
      });
    }

    try {
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send-template`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          phone: normalizedPhone,
          templateName: template.name,
          language: template.language,
          whatsappNumberId: apiTemplateNumberId,
          components: components.length > 0 ? components : undefined,
        }),
      });

      const result = await res.json();
      if (result.success) {
        const bodyComp = template.components.find(c => c.type === 'BODY');
        const bodyText = bodyComp?.text || `[Template: ${template.name}]`;
        await supabase.from('whatsapp_messages').insert({
          phone: normalizedPhone,
          message: bodyText,
          direction: 'outgoing',
          status: 'sent',
          message_id: result.messageId,
          whatsapp_number_id: apiTemplateNumberId || null,
          sender_user_id: currentUserId || null,
        });
        toast.success('Template enviado!');
        loadMessages();
      } else {
        toast.error(result.error || 'Erro ao enviar template');
      }
    } catch (err) {
      toast.error('Erro ao enviar template');
    }
  };

  const filteredMetaTemplates = metaTemplates.filter(t =>
    t.status === 'APPROVED' && t.name.toLowerCase().includes(templateSearch.toLowerCase())
  );

  // ── Follow-up template token resolution (mirrors livete-start-order) ──
  const resolveFollowupToken = (token: string): string => {
    if (!/^\{[a-z_]+\}$/i.test(token)) return token || ''; // free text passes through
    const products = order.products || [];
    const subtotal = products.reduce((s, p) => s + p.price * p.quantity, 0);
    const igHandle = order.instagramHandle?.trim()
      ? (order.instagramHandle.startsWith('@') ? order.instagramHandle : `@${order.instagramHandle}`)
      : '';
    const fullName = (dbOrder?.customer?.instagram_handle || igHandle || '').replace('@', '');
    const checkoutLink = order.cartLink || `https://checkout.bananacalcados.com.br/checkout/order/${order.id}`;
    switch (token) {
      case '{customer_name}': return igHandle || fullName || '';
      case '{customer_first_name}': return fullName.split(' ')[0] || '';
      case '{instagram}': return igHandle;
      case '{products}': return products.map((p) => `${p.quantity}x ${p.title}`).join(', ');
      case '{products_short}': return products.map((p) => `${p.quantity}x ${p.title}`).join(', ');
      case '{checkout_link}': return checkoutLink;
      case '{subtotal}': return `R$${subtotal.toFixed(2)}`;
      case '{discount}':
      case '{total}': {
        const d = dbOrder as any;
        const disc = d?.discount_type && d?.discount_value
          ? d.discount_type === 'percentage' ? subtotal * (Number(d.discount_value) / 100) : Number(d.discount_value)
          : 0;
        if (token === '{discount}') return `R$${disc.toFixed(2)}`;
        const ship = d?.free_shipping ? 0 : Number(d?.shipping_cost || 0);
        return `R$${Math.max(0, subtotal - disc + ship).toFixed(2)}`;
      }
      case '{order_id}': return String(order.id).slice(0, 8);
      default: return '';
    }
  };

  const handleSendFollowupTemplate = async (tpl: FollowupTemplate) => {
    if (!tpl.templateName) { toast.error('Template não configurado'); return; }
    const numberId = apiTemplateNumberId;
    if (!numberId) { toast.error('Nenhuma instância Meta vinculada a esta conversa.'); return; }
    const digits = (normalizedPhone || '').replace(/\D/g, '');
    const e164 = digits.startsWith('55') ? digits : `55${digits}`;
    setSendingFollowupId(tpl.id);
    try {
      const bodyParameters = (tpl.bodyVariables || []).map(resolveFollowupToken);
      const headerParameter = tpl.headerVariable ? resolveFollowupToken(tpl.headerVariable) : undefined;
      const { data, error } = await supabase.functions.invoke('meta-template-send', {
        body: {
          phone: e164,
          whatsappNumberId: numberId,
          templateName: tpl.templateName,
          language: tpl.language || 'pt_BR',
          bodyParameters,
          headerParameter,
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(typeof data.error === 'string' ? data.error : 'Erro ao enviar template');
      // Pause AI after a manual send (same rule as normal sends).
      await supabase
        .from('automation_ai_sessions')
        .update({ is_active: false })
        .eq('phone', e164)
        .eq('is_active', true);
      toast.success(`"${tpl.label}" enviado!`);
      loadMessages();
    } catch (err) {
      const { extractEdgeError } = await import('@/lib/edgeFunctionError');
      const detail = await extractEdgeError(err, '');
      toast.error(detail ? `Erro ao enviar template: ${detail}` : 'Erro ao enviar template de acompanhamento');
    } finally {
      setSendingFollowupId(null);
    }
  };


  // ── Audio Recording ──
  const startRecording = useCallback(async () => {
    try {
      const { getAudioMimeType, getAudioExtension, getAudioContentType } = await import('@/lib/audioRecorder');
      const mimeType = getAudioMimeType();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      discardRecordingRef.current = false;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
        setIsRecording(false);

        // Cancelled: discard everything, never send.
        if (discardRecordingRef.current) {
          audioChunksRef.current = [];
          setRecordingTime(0);
          return;
        }

        const ct = getAudioContentType(mimeType);
        const ext = getAudioExtension(mimeType);
        const audioBlob = new Blob(audioChunksRef.current, { type: ct });
        if (audioBlob.size === 0) { setRecordingTime(0); return; }

        const file = new File([audioBlob], `audio-${Date.now()}.${ext}`, { type: ct });
        // Instead of sending immediately, show a preview so the user can listen,
        // then choose to send or discard.
        setAudioPreviewUrl(URL.createObjectURL(audioBlob));
        setAudioPreviewFile(file);
      };

      mediaRecorder.start();
      setIsRecording(true);
      setRecordingTime(0);
      timerRef.current = window.setInterval(() => setRecordingTime(prev => prev + 1), 1000);
    } catch (error) {
      toast.error('Não foi possível acessar o microfone.');
    }
  }, [phone, normalizedPhone, order.id, updateOrder, effectiveNumberId]);

  // Stop recording → moves to preview (does NOT send).
  const stopRecording = useCallback(() => {
    discardRecordingRef.current = false;
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
  }, []);

  // Cancel while recording → discard, never send.
  const cancelRecording = useCallback(() => {
    discardRecordingRef.current = true;
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    setIsRecording(false);
    setRecordingTime(0);
  }, []);

  // Discard the recorded preview (before sending).
  const discardAudioPreview = useCallback(() => {
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioPreviewUrl(null);
    setAudioPreviewFile(null);
    setIsPlayingPreview(false);
    setRecordingTime(0);
    audioChunksRef.current = [];
  }, [audioPreviewUrl]);

  const togglePreviewPlayback = useCallback(() => {
    const el = audioPreviewRef.current;
    if (!el) return;
    if (isPlayingPreview) {
      el.pause();
      setIsPlayingPreview(false);
    } else {
      el.play();
      setIsPlayingPreview(true);
    }
  }, [isPlayingPreview]);

  // Send the previewed audio.
  const sendAudioPreview = useCallback(async () => {
    if (!audioPreviewFile || isSendingAudio) return;
    setIsSendingAudio(true);
    try {
      const mediaUrl = await uploadMediaToStorage(audioPreviewFile);
      if (!mediaUrl) { toast.error('Erro ao enviar áudio'); return; }
      const quotedId = quotedMessage?.message_id || null;
      const result = await sendMessage(phone, '[Áudio]', 'audio', mediaUrl, undefined, quotedId);
      if (result.success) {
        await supabase.from('whatsapp_messages').insert({
          phone: normalizedPhone,
          message: '[Áudio]',
          direction: 'outgoing',
          status: 'sent',
          media_type: 'audio',
          media_url: mediaUrl,
          message_id: result.messageId || null,
          whatsapp_number_id: effectiveNumberId || null,
          sender_user_id: currentUserId || null,
          quoted_message_id: quotedId,
        });
        updateOrder(order.id, { last_sent_message_at: new Date().toISOString() });
        await loadMessages();
        discardAudioPreview();
        setQuotedMessage(null);
      } else {
        toast.error('Erro ao enviar áudio');
      }
    } finally {
      setIsSendingAudio(false);
    }
  }, [audioPreviewFile, isSendingAudio, phone, normalizedPhone, effectiveNumberId, currentUserId, order.id, updateOrder, loadMessages, discardAudioPreview, quotedMessage]);

  const formatRecordingTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      discardRecordingRef.current = true;
      if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, []);

  const stageTemplates = getTemplatesByStage(order.stage);
  const allTemplates = templates;

  // Canal de envio do PIX do pedido: usa exatamente a instância/provider desta
  // conversa (WhatsApp ou Direct do Instagram) e grava no histórico como as demais.
  const pixProvider = getProvider();
  const crossellLabel = boundNumber?.label || numbers.find((n)=>n.id===effectiveNumberId)?.label || "Instância não selecionada";
  useEffect(()=>{
    onSelectedChannel?.({id:effectiveNumberId || null,provider:pixProvider,label:crossellLabel});
  },[effectiveNumberId,pixProvider,crossellLabel,onSelectedChannel]);
  const pixChannel: PixSendChannel = {
    provider: pixProvider,
    sendText: async (message) => {
      const r = await sendMessage(phone, message, 'text');
      if (!r.success) throw new Error(r.error || 'Erro ao enviar');
      return r.messageId || null;
    },
    sendImage: async (mediaUrl, caption) => {
      const r = await sendMessage(phone, caption, 'image', mediaUrl, caption);
      if (!r.success) throw new Error(r.error || 'Erro ao enviar imagem');
      return r.messageId || null;
    },
    sendCopyButton: pixProvider === 'uazapi'
      ? async (message, buttonTitle, code) => {
          const { data, error } = await supabase.functions.invoke('uazapi-send-buttons', {
            body: {
              phone,
              message,
              buttons: [{ id: 'copy_pix', title: buttonTitle, copyCode: code }],
              whatsapp_number_id: effectiveNumberId,
            },
            headers: forceInstanceHeaders(),
          });
          if (error) throw error;
          if (!data?.success) throw new Error(data?.error || 'Falha no botão');
          return data?.messageId ? String(data.messageId) : null;
        }
      : undefined,
    persist: async (row) => {
      await supabase.from('whatsapp_messages').insert({
        phone: normalizedPhone,
        message: row.message,
        direction: 'outgoing',
        status: 'sent',
        media_type: row.media_type || null,
        media_url: row.media_url || null,
        message_id: row.message_id || null,
        whatsapp_number_id: effectiveNumberId || null,
        sender_user_id: currentUserId || null,
      });
    },
  };
  if (pixChannelRef) pixChannelRef.current = pixChannel;
  const handlePixSent = () => {
    updateOrder(order.id, { last_sent_message_at: new Date().toISOString() });
    void loadMessages();
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {isIgMode && igUserId && <InstagramWindowStatus phone={igUserId} numberId={effectiveNumberId || null}/>}
      {/* Hidden file inputs */}
      <input ref={imageInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleFileSelect} />
      <MultiImageSendDialog
        open={multiItems.length > 0}
        items={multiItems}
        onItemsChange={setMultiItems}
        onCancel={closeMulti}
        onConfirm={confirmMulti}
        prepareFiles={prepareMultiImages}
      />
      <input ref={videoInputRef} type="file" accept="video/*" className="hidden" onChange={handleFileSelect} />

      {/* WhatsApp-style Header */}
      <div className="flex items-center gap-3 px-4 py-3 bg-[#075E54] text-white">
        {onBack && (
          <Button variant="ghost" size="icon" onClick={onBack} className="text-white hover:bg-white/10 h-8 w-8">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        )}
        
        <div className="h-10 w-10 rounded-full bg-gray-400 flex items-center justify-center text-lg font-semibold uppercase">
          {contactName.replace('@', '').charAt(0)}
        </div>
        
        <div className="flex-1 min-w-0">
          <p className="font-medium text-base truncate">{contactName}</p>
          <p className="text-xs text-white/70 truncate">{phone}</p>
        </div>

        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "h-8 px-2 gap-1.5 text-xs font-medium",
            aiPaused
              ? "bg-red-500/20 text-red-200 hover:bg-red-500/30"
              : "text-white/80 hover:bg-white/10"
          )}
          disabled={togglingAiPause}
          onClick={handleToggleAiPause}
          title={aiPaused ? 'Retomar IA' : 'Pausar IA'}
        >
          <Bot className="h-3.5 w-3.5" />
          {aiPaused ? '▶ Retomar IA' : '⏸ Pausar IA'}
        </Button>

        <ChatPixButton orderId={order.id} variant="icon-light" channel={pixChannel} onSent={handlePixSent} />

        {/* Trocar a instância usada nesta conversa */}
        <DropdownMenu onOpenChange={(o) => { if (o && numbers.length === 0) fetchNumbers(); }}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 gap-1.5 text-xs font-medium text-white/80 hover:bg-white/10 max-w-[160px]"
              title="Trocar instância desta conversa"
            >
              {isIgMode ? <Instagram className="h-3.5 w-3.5 shrink-0" /> : <Smartphone className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">
                {(boundNumber?.label) || 'Instância'}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel className="text-xs">Enviar por qual número</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {numbers
              .filter((n) => n.is_active && (n.provider || 'meta') !== 'instagram')
              .map((n) => (
                <DropdownMenuItem
                  key={n.id}
                  className="flex-col items-start gap-0.5 cursor-pointer"
                  onClick={() => {
                    setOverrideNumberId(n.id);
                    toast.success(`Conversa agora envia por ${n.label}`);
                  }}
                >
                  <span className="font-medium text-sm">
                    {n.label} {effectiveNumberId === n.id ? '✓' : ''}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {n.phone_display} · {n.provider || 'meta'}
                  </span>
                </DropdownMenuItem>
              ))}
            {igNumbers.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs flex items-center gap-1.5">
                  <Instagram className="h-3 w-3" /> Instagram (Direct)
                </DropdownMenuLabel>
                {!igHandleClean && (
                  <div className="px-2 pb-1.5 text-[11px] text-muted-foreground">
                    Pedido sem @ do Instagram — cadastre o @ para conversar por Direct.
                  </div>
                )}
                {igHandleClean && igUserIdResolved && !igUserId && (
                  <div className="px-2 pb-1.5 text-[11px] text-muted-foreground">
                    @{igHandleClean} ainda não mandou Direct — o Instagram só permite responder quem já escreveu.
                  </div>
                )}
                {igNumbers.map((n) => {
                  const enabled = !!igUserId;
                  const isCurrent = effectiveNumberId === n.id && isIgMode;
                  const isPreferred = igDefaultNumberId === n.id;
                  return (
                    <DropdownMenuItem
                      key={n.id}
                      disabled={!enabled}
                      className="flex-col items-start gap-0.5 cursor-pointer"
                      onClick={() => {
                        if (!enabled) return;
                        setOverrideNumberId(n.id);
                        toast.success(`Conversa agora envia pelo Direct de ${n.label}`);
                      }}
                    >
                      <span className="font-medium text-sm">
                        {n.label} {isCurrent ? '✓' : ''}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {n.phone_display} · instagram{isPreferred ? ' · histórico com @' + igHandleClean : ''}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </>
            )}
            {overrideNumberId && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-xs cursor-pointer"
                  onClick={() => setOverrideNumberId(null)}
                >
                  Voltar para a instância do histórico
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>


        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 h-8 w-8"
          title="Editar pedido (produtos)"
          disabled={!dbOrder}
          onClick={() => (onOpenEditOrder ? onOpenEditOrder() : setEditOrderOpen(true))}
        >
          <ShoppingBag className="h-4 w-4" />
        </Button>

        {/* Disparar 2ª/3ª mensagem de template Meta (configurada no evento) */}
        {followupTemplates.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="text-white hover:bg-white/10 h-8 w-8"
                title="Disparar template de acompanhamento"
                disabled={!!sendingFollowupId}
              >
                {sendingFollowupId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Megaphone className="h-4 w-4" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="text-xs">Templates de acompanhamento</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {followupTemplates.map((tpl) => (
                <DropdownMenuItem
                  key={tpl.id}
                  onClick={() => handleSendFollowupTemplate(tpl)}
                  disabled={!!sendingFollowupId}
                  className="flex-col items-start gap-0.5 cursor-pointer"
                >
                  <span className="font-medium text-sm">{tpl.label}</span>
                  <span className="text-xs text-muted-foreground line-clamp-1">{tpl.templateName}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}




        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 h-8 w-8"
          title="Ver dados do cliente"
          onClick={() => (onOpenFicha ? onOpenFicha() : setFichaOpen(true))}
        >
          <UserCog className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10 h-8 w-8"
          title="Ver todas as informações do pedido"
          onClick={() => (onOpenDetails ? onOpenDetails() : setDetailsOpen(true))}
        >
          <ClipboardList className="h-4 w-4" />
        </Button>


        {onOpenSupport ? (
          <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 h-8 w-8" title="Criar Suporte" onClick={onOpenSupport}>
            <HeadphonesIcon className="h-4 w-4" />
          </Button>
        ) : (
          <CreateSupportTicketDialog
            phone={phone}
            customerName={contactName}
            trigger={
              <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 h-8 w-8" title="Criar Suporte">
                <HeadphonesIcon className="h-4 w-4" />
              </Button>
            }
          />
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-auto px-3 py-1.5 text-white hover:bg-white/10 gap-1.5">
              <span className={cn("h-2.5 w-2.5 rounded-full", getStageColorClass(order.stage))} />
              <span className="text-sm font-medium">{currentStage?.title}</span>
              <ChevronDown className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {STAGES.map((stage) => (
              <DropdownMenuItem
                key={stage.id}
                onClick={() => handleStageChange(stage.id)}
                className={cn("gap-2 cursor-pointer", order.stage === stage.id && "bg-muted")}
              >
                <span className={cn("h-2.5 w-2.5 rounded-full", getStageColorClass(stage.id))} />
                {stage.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* WhatsApp Number Selector */}
      <div className={cn("px-3 py-1.5 flex items-center gap-2", isIgMode ? "bg-[#7a2f6b]" : "bg-[#064E46]")}>
        {isIgMode ? <Instagram className="h-3.5 w-3.5 text-white/70" /> : <Phone className="h-3.5 w-3.5 text-white/70" />}
        {boundNumber ? (
          <div className="h-7 text-xs flex-1 bg-white/10 border border-white/20 text-white rounded px-2 flex items-center gap-2">
            <span className="opacity-70">{isIgMode ? 'Direct do Instagram:' : 'Vinculado a esta conversa:'}</span>
            <span className="font-medium truncate">{boundNumber.label}</span>
            <span className="opacity-60">{isIgMode ? `→ @${igHandleClean}` : `(${boundNumber.phone_display})`}</span>
          </div>
        ) : (
          <WhatsAppNumberSelector className="h-7 text-xs flex-1 bg-white/10 border-white/20 text-white [&>span]:text-white" />
        )}
      </div>


      {/* Messages Area */}
      <div 
        className="flex-1 overflow-y-auto p-3"
        style={{
          backgroundColor: '#ECE5DD',
          backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23d4cfc4' fill-opacity='0.4'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
        }}
      >
        {!isLoading && (
          <div className="flex justify-center mb-2">
            {archiveExhausted ? (
              archivedMessages.length > 0 && (
                <span className="bg-white/70 text-gray-500 text-[11px] px-3 py-1 rounded-full shadow-sm">
                  Início do histórico arquivado
                </span>
              )
            ) : (
              <button
                type="button"
                onClick={loadArchivedMessages}
                disabled={isLoadingArchive}
                className="inline-flex items-center gap-1.5 bg-white/90 hover:bg-white text-[#075E54] text-xs font-medium px-3 py-1.5 rounded-full shadow-sm disabled:opacity-60"
              >
                {isLoadingArchive ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
                {archivedMessages.length > 0 ? 'Ler mais msgs antigas' : 'Ler msgs antigas'}
              </button>
            )}
          </div>
        )}
        {isLoading ? (
          <div className="flex items-center justify-center h-full">
            <Loader2 className="h-8 w-8 animate-spin text-[#075E54]" />
          </div>
        ) : displayMessages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="bg-white/80 rounded-lg px-6 py-4 shadow-sm">
              <p className="text-sm text-gray-600">Nenhuma mensagem ainda</p>
              <p className="text-xs text-gray-500 mt-1">Inicie uma conversa enviando uma mensagem</p>
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            {displayMessages.map((msg, index) => {
              const showDate = index === 0 || 
                new Date(msg.created_at).toDateString() !== new Date(displayMessages[index - 1].created_at).toDateString();
              
              return (
                <div key={msg.id}>
                  {showDate && (
                    <div className="flex justify-center my-3">
                      <span className="bg-white/80 text-gray-600 text-xs px-3 py-1 rounded-lg shadow-sm">
                        {format(new Date(msg.created_at), "d 'de' MMMM", { locale: ptBR })}
                      </span>
                    </div>
                  )}
                  {(() => {
                    const isAuto = msg.message?.startsWith('[AUTO] ');
                    const displayMsg = isAuto ? msg.message.replace(/^\[AUTO\] /, '') : msg.message;
                    return (
                  <div
                    id={msg.message_id ? `event-wa-msg-${msg.message_id}` : undefined}
                    className={cn("flex rounded transition-all", msg.direction === 'outgoing' ? 'justify-end' : 'justify-start')}
                  >
                    {isAuto && (
                      <span className="text-amber-400 text-[10px] self-end mb-0.5 mr-1">🤖 Automática</span>
                    )}
                    {!!msg.message_id && !isIgMode && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="mr-1 mt-1 h-7 w-7 shrink-0 rounded-full bg-black/5 opacity-60 transition-opacity hover:bg-black/15 hover:opacity-100">
                            <MoreVertical className="h-4 w-4 text-foreground" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align={msg.direction === 'outgoing' ? 'end' : 'start'} className="w-40">
                          <DropdownMenuItem onClick={() => selectQuotedMessage(msg)} className="gap-2 text-xs">
                            <Reply className="h-3 w-3" /> Responder
                          </DropdownMenuItem>
                          {msg.direction === 'outgoing' && <DropdownMenuItem
                            onClick={async () => {
                              if (!confirm('Apagar esta mensagem?')) return;
                              try {
                                await handleDeleteMessage(msg);
                                toast.success('Mensagem apagada!');
                              } catch {
                                toast.error('Erro ao apagar mensagem');
                              }
                            }}
                            className="gap-2 text-xs text-destructive"
                          >
                            <Trash2 className="h-3 w-3" /> Apagar
                          </DropdownMenuItem>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    <div
                      className={cn(
                        "max-w-[85%] rounded-lg px-3 py-2 text-sm shadow-sm relative",
                        msg.direction === 'outgoing' ? 'bg-[#DCF8C6] text-gray-800' : 'bg-white text-gray-800',
                        isAuto && 'opacity-80 border border-dashed border-gray-300'
                      )}
                      style={{
                        borderTopRightRadius: msg.direction === 'outgoing' ? 0 : undefined,
                        borderTopLeftRadius: msg.direction === 'incoming' ? 0 : undefined,
                      }}
                    >
                      {msg.quoted_message_id && (() => {
                        const original = displayMessages.find((item) => item.message_id === msg.quoted_message_id)
                          || quotedFallback[msg.quoted_message_id]
                          || null;
                        const mediaLabel = original?.media_type === 'image' ? '📷 Foto'
                          : original?.media_type === 'video' ? '🎥 Vídeo'
                          : original?.media_type === 'audio' ? '🎤 Áudio'
                          : original?.media_type === 'document' ? '📄 Documento'
                          : '';
                        const originalText = original?.message?.replace(/^\[AUTO\] /, '') || mediaLabel || 'Mensagem anterior';
                        const author = original?.direction === 'outgoing'
                          ? 'Você'
                          : (original?.sender_name || contactName || 'Cliente');
                        return (
                          <button
                            type="button"
                            onClick={() => scrollToQuotedMessage(msg.quoted_message_id as string)}
                            className="mb-1.5 block w-full overflow-hidden rounded border-l-4 border-[#00a884] bg-black/5 px-2 py-1.5 text-left hover:bg-black/10"
                            title="Ir para a mensagem original"
                          >
                            <span className="block truncate text-[11px] font-semibold text-[#008069]">{author}</span>
                            <span className="block truncate text-[11px] text-gray-600">{originalText}</span>
                          </button>
                        );
                      })()}
                      <MessageMedia msg={msg} />
                      {displayMsg && (
                        <div className="pr-12">
                          <PixCopyMessage message={displayMsg} />
                        </div>
                      )}
                      {msg.status === 'failed' && msg.error_message && (
                        <div className="mt-1 px-2 py-1 bg-red-100 dark:bg-red-900/30 rounded text-[11px] text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800">
                          ⚠️ {msg.error_message}
                        </div>
                      )}
                      {msg.status === 'failed' && !msg.error_message && (
                        <div className="mt-1 px-2 py-1 bg-red-100 dark:bg-red-900/30 rounded text-[11px] text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800">
                          ⚠️ Mensagem não entregue — aguardando detalhes do erro
                        </div>
                      )}
                      <div className={cn(
                        "absolute bottom-1 right-2 flex items-center gap-1 text-[11px]",
                        msg.direction === 'outgoing' ? 'text-gray-500' : 'text-gray-400'
                      )}>
                        <span>{format(new Date(msg.created_at), "HH:mm")}</span>
                        {msg.direction === 'outgoing' && <MessageStatusIcon status={msg.status} />}
                      </div>
                    </div>
                  </div>
                    );
                  })()}
                </div>
              );
            })}
            <div ref={scrollRef} />
          </div>
        )}
      </div>

      {/* Media Preview */}
      {selectedMedia && (
        <div className="p-3 bg-gray-100 border-t flex items-center gap-3">
          <div className="relative">
            {selectedMedia.type === 'image' && (
              <img src={selectedMedia.previewUrl} alt="Preview" className="h-16 w-16 object-cover rounded-lg" />
            )}
            {selectedMedia.type === 'video' && (
              <div className="h-16 w-16 bg-gray-300 rounded-lg flex items-center justify-center">
                <Play className="h-6 w-6 text-gray-600" />
              </div>
            )}
            {selectedMedia.type === 'audio' && (
              <div className="h-16 w-16 bg-gray-200 rounded-lg flex items-center justify-center">
                <Mic className="h-6 w-6 text-gray-500" />
              </div>
            )}
            {isUploading && (
              <div className="absolute inset-0 bg-black/50 rounded-lg flex items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-white" />
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{selectedMedia.file.name}</p>
            <p className="text-xs text-gray-500">{(selectedMedia.file.size / 1024 / 1024).toFixed(2)} MB</p>
          </div>
          {!isUploading && (
            <Button variant="ghost" size="icon" onClick={() => setSelectedMedia(null)} className="h-8 w-8">
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      )}

      {/* Input Area */}
      {quotedMessage && !isIgMode && (
        <QuotedMessagePreview
          quoted={quotedMessage}
          contactName={contactName}
          onCancel={() => setQuotedMessage(null)}
        />
      )}
      <div className="flex items-center gap-1 px-2 py-2 bg-[#F0F0F0]">
        {audioPreviewUrl ? (
          <>
            <audio
              ref={audioPreviewRef}
              src={audioPreviewUrl}
              onEnded={() => setIsPlayingPreview(false)}
              className="hidden"
            />
            <Button size="icon" variant="ghost" onClick={discardAudioPreview} className="h-10 w-10 text-destructive" disabled={isSendingAudio}>
              <Trash2 className="h-5 w-5" />
            </Button>
            <div className="flex-1 flex items-center gap-2 px-2">
              <Button size="icon" variant="ghost" onClick={togglePreviewPlayback} className="h-9 w-9 rounded-full bg-white shadow-sm">
                {isPlayingPreview ? <Pause className="h-4 w-4 text-[#075E54]" /> : <Play className="h-4 w-4 text-[#075E54]" />}
              </Button>
              <span className="text-xs text-muted-foreground">Ouça antes de enviar</span>
            </div>
            <Button size="icon" onClick={sendAudioPreview} disabled={isSendingAudio} className="h-10 w-10 rounded-full bg-[#075E54] hover:bg-[#064E46] p-0">
              {isSendingAudio ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
            </Button>
          </>
        ) : isRecording ? (
          <>
            <Button size="icon" variant="ghost" onClick={cancelRecording} className="h-10 w-10 text-destructive">
              <X className="h-5 w-5" />
            </Button>
            <div className="flex-1 flex items-center gap-2 px-3">
              <div className="h-3 w-3 rounded-full bg-destructive animate-pulse" />
              <span className="text-sm font-medium text-destructive">{formatRecordingTime(recordingTime)}</span>
              <span className="text-xs text-muted-foreground">Gravando...</span>
            </div>
            <Button size="icon" onClick={stopRecording} className="h-10 w-10 rounded-full bg-[#075E54] hover:bg-[#064E46] p-0">
              <Square className="h-5 w-5" />
            </Button>
          </>
        ) : (
          <>
            <EmojiPickerButton onEmojiSelect={handleEmojiSelect} />

            {/* Template Picker (internal) */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="h-10 w-10">
                  <FileText className="h-5 w-5 text-gray-500" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-64 max-h-72 overflow-y-auto">
                {/* Meta Templates button */}
                <DropdownMenuItem
                  onClick={() => { setShowTemplateDialog(true); fetchMetaTemplates(); }}
                  className="gap-2 cursor-pointer text-[#00a884] font-medium"
                >
                  <Send className="h-4 w-4" />
                  Templates Meta (API Oficial)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs">Etapas do atendimento (rodízio automático)</DropdownMenuLabel>
                {templateSteps.filter((s) => s.value > 0 && s.kind !== 'payment_link').map((s) => {
                  const count = templates
                    .filter((t) => Number(t.funnel_step) === s.value)
                    .reduce((n, t) => n + (t.variants?.length || 1), 0);
                  return (
                    <DropdownMenuItem
                      key={s.value}
                      onClick={() => handleStepSelect(s.value)}
                      disabled={count === 0}
                      className="flex-col items-start gap-0.5 cursor-pointer"
                    >
                      <span className="font-medium text-sm">{s.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {count === 0 ? 'Sem redações cadastradas' : `${count} redação(ões) em rodízio`}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                {stageTemplates.length > 0 && (
                  <>
                    <DropdownMenuLabel className="text-xs">Para esta etapa ({currentStage?.title})</DropdownMenuLabel>
                    {stageTemplates.map((t) => (
                      <DropdownMenuItem
                        key={t.id}
                        onClick={() => handleTemplateSelect(t.message)}
                        className="flex-col items-start gap-0.5 cursor-pointer"
                      >
                        <span className="font-medium text-sm">{t.name}</span>
                        <span className="text-xs text-muted-foreground line-clamp-1">{t.message.substring(0, 50)}...</span>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuLabel className="text-xs">Todos os templates</DropdownMenuLabel>
                {allTemplates.map((t) => (
                  <DropdownMenuItem
                    key={t.id}
                    onClick={() => handleTemplateSelect(t.message)}
                    className="flex-col items-start gap-0.5 cursor-pointer"
                  >
                    <span className="font-medium text-sm">{t.name}</span>
                    <span className="text-xs text-muted-foreground line-clamp-1">{t.message.substring(0, 50)}...</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Media buttons */}
            <Button type="button" variant="ghost" size="icon" className="h-10 w-10" onClick={() => imageInputRef.current?.click()}>
              <Image className="h-5 w-5 text-gray-500" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-10 w-10" onClick={() => videoInputRef.current?.click()}>
              <Video className="h-5 w-5 text-gray-500" />
            </Button>

            <textarea
              ref={inputRef as any}
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              onKeyDown={handleKeyPress}
              placeholder={selectedMedia ? "Adicionar legenda..." : "Digite uma mensagem"}
              className="flex-1 bg-white rounded-2xl border-0 px-4 py-2 text-sm focus-visible:ring-0 focus-visible:ring-offset-0 resize-none min-h-[40px] max-h-[120px] overflow-y-auto"
              disabled={isSending || isUploading}
              rows={1}
              style={{ height: 'auto' }}
              onInput={(e) => {
                const target = e.target as HTMLTextAreaElement;
                target.style.height = 'auto';
                target.style.height = Math.min(target.scrollHeight, 120) + 'px';
              }}
            />
            {newMessage.trim() || selectedMedia ? (
              <Button
                onClick={handleSend}
                disabled={(!newMessage.trim() && !selectedMedia) || isSending || isUploading}
                className="h-10 w-10 rounded-full bg-[#075E54] hover:bg-[#064E46] p-0"
                size="icon"
              >
                {isSending || isUploading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Send className="h-5 w-5" />
                )}
              </Button>
            ) : (
              <Button
                onClick={startRecording}
                variant="ghost"
                size="icon"
                className="h-10 w-10"
              >
                <Mic className="h-5 w-5 text-gray-500" />
              </Button>
            )}
          </>
        )}
      </div>

      {/* Meta Template Dialog */}
      <Dialog open={showTemplateDialog} onOpenChange={setShowTemplateDialog}>
        <DialogContent className="bg-[#202c33] border-[#3b4a54] text-[#e9edef] max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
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
            <div className="h-[55vh] overflow-y-auto pr-1 -mr-1">
              {isLoadingTemplates ? (
                <div className="flex items-center justify-center py-8">
                  <div className="w-6 h-6 border-2 border-[#00a884] border-t-transparent rounded-full animate-spin" />
                </div>
              ) : filteredMetaTemplates.length === 0 ? (
                <p className="text-center text-[#8696a0] py-8">Nenhum template encontrado</p>
              ) : (
                <div className="space-y-2">
                  {filteredMetaTemplates.map((tmpl, idx) => {
                    const bodyComp = tmpl.components.find(c => c.type === 'BODY');
                    const headerComp = tmpl.components.find(c => c.type === 'HEADER');
                    return (
                      <button
                        key={`${tmpl.name}-${idx}`}
                        onClick={() => handleSelectMetaTemplate(tmpl)}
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
            </div>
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
                {templateParamValues.map((val, i) => {
                  const totalFull = order.products.reduce((s, p) => s + ((p as any).compareAtPrice || p.price) * p.quantity, 0);
                  const totalDiscount = order.products.reduce((s, p) => s + p.price * p.quantity, 0);
                  const prodsText = order.products
                    .map((p) => {
                      const cp = (p as any).compareAtPrice;
                      if (cp && cp > p.price) {
                        return `${p.quantity}x ${p.title} - ~R$ ${(cp * p.quantity).toFixed(2)}~ por R$ ${(p.price * p.quantity).toFixed(2)}`;
                      }
                      return `${p.quantity}x ${p.title} - R$ ${(p.price * p.quantity).toFixed(2)}`;
                    })
                    .join('\n');

                  const shortcuts = [
                    { label: 'Nome', value: order.instagramHandle.replace('@', '') },
                    { label: '@ Instagram', value: order.instagramHandle },
                    { label: 'WhatsApp', value: order.whatsapp || '' },
                    { label: 'Total cheio', value: `R$ ${totalFull.toFixed(2)}` },
                    { label: 'Total c/ desconto', value: `R$ ${totalDiscount.toFixed(2)}` },
                    { label: 'Produtos', value: prodsText },
                    { label: 'Link carrinho', value: order.cartLink || '' },
                  ].filter(s => s.value);

                  return (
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
                    <div className="flex flex-wrap gap-1 mt-1">
                      {shortcuts.map((s) => (
                        <button
                          key={s.label}
                          type="button"
                          onClick={() => {
                            const newVals = [...templateParamValues];
                            newVals[i] = s.value;
                            setTemplateParamValues(newVals);
                          }}
                          className="text-[10px] px-2 py-0.5 rounded bg-[#00a884]/20 text-[#00a884] hover:bg-[#00a884]/40 transition-colors"
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  );
                })}
                <Button
                  onClick={() => handleSendMetaTemplate(selectedTemplate, templateParamValues)}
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

      <CustomerFichaDialog open={fichaOpen} onOpenChange={setFichaOpen} order={fichaOrder} />

      <OrderDetailsDialog
        open={!onOpenDetails && detailsOpen}
        onOpenChange={setDetailsOpen}
        orderId={order.id}
        fallbackWhatsapp={order.whatsapp}
        fallbackInstagram={order.instagramHandle}
      />

      {dbOrder && !onOpenEditOrder && (
        <OrderDialogDb
          open={editOrderOpen}
          onOpenChange={setEditOrderOpen}
          editingOrder={dbOrder}
          eventId={dbOrder.event_id}
        />
      )}
    </div>
  );
}
