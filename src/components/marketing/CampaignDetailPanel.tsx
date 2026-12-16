import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { GroupSendRoutingPanel } from "./GroupSendRoutingPanel";
import { GroupMessageSendHistory } from "./GroupMessageSendHistory";
import { TrackedLinkStats } from "./TrackedLinkStats";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { format, startOfMonth, endOfMonth, eachDayOfInterval, getDay, isSameDay } from "date-fns";
import { cn } from "@/lib/utils";
import { ptBR } from "date-fns/locale";
import {
  ArrowLeft, Plus, Play, Clock, CheckCircle, XCircle, Loader2,
  Trash2, Users, Send, Link as LinkIcon, Copy, Edit, Calendar as CalendarIcon,
  Variable, Settings, ChevronLeft, ChevronRight, Search, RefreshCw,
  UserPlus, UserMinus, Percent, BarChart3, AlertTriangle, QrCode, Download
} from "lucide-react";
import QRCode from "react-qr-code";
import { jsPDF } from "jspdf";
import { Button } from "@/components/ui/button";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { WhatsAppNumberSelector } from "@/components/WhatsAppNumberSelector";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Calendar } from "@/components/ui/calendar";
import { ScheduledMessageForm, type ScheduledMessageData } from "./ScheduledMessageForm";
import { CampaignBulkSettings } from "./CampaignBulkSettings";
import { CampaignDashboard } from "./CampaignDashboard";
import { VipStrategyPanel } from "./VipStrategyPanel";
import { GroupDispatchErrorsPanel } from "./GroupDispatchErrorsPanel";
import { authHeaders } from "@/lib/authHeaders";
import { fetchInstanceInfo, instanceKeys, syncInstanceGroups } from "@/lib/marketing/instanceGroups";
import { findMirrorUpdates, type MirrorUpdate } from "@/lib/marketing/mirrorGroupMedia";
import { defaultSiblingChecked, summarizeByCampaign, type SyncSibling, type SyncApproveRow } from "@/lib/marketing/groupDraftSync";
import { fetchAllCampaignMessageRows } from "@/lib/marketing/campaignMessagePagination";
import { hasVipLinkWithoutMode } from "@/lib/marketing/vipLinkDraft";

/** Detecta falhas transitórias de rede ("Load failed"/"Failed to fetch"/timeout). */
const isTransientNetworkError = (e: unknown): boolean => {
  const msg = (e instanceof Error ? e.message : String(e || "")).toLowerCase();
  return (
    msg.includes("load failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("aborted")
  );
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reexecuta `fn` em falhas transitórias de rede (até `tries` tentativas). */
async function withNetworkRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isTransientNetworkError(e) || i === tries - 1) throw e;
      await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}


/** Link de Atendimento VIP: marca só a última linha do bloco (texto/imagem/vídeo). */
function tagVipLink(rows: any[], startIdx: number, block: any) {
  const mode = block?.vipLinkMode;
  if (!['product', 'general'].includes(mode) || !['text', 'image', 'video'].includes(block.type)) return;
  const last = rows.length - 1;
  if (last < startIdx) return;
  rows[last].vip_link_mode = mode;
  rows[last].vip_link_product = mode === 'product' ? (block.vipLinkProduct || null) : null;
}

interface CampaignDetailPanelProps {
  campaignId: string;
  onBack: () => void;
}

interface ScheduledMessage {
  id: string;
  message_type: string;
  message_content: string | null;
  media_url: string | null;
  poll_options: any;
  scheduled_at: string | null;
  status: string;
  sent_at: string | null;
  send_speed: string;
  sent_count: number;
  failed_count: number;
  created_at: string;
  message_group_id?: string | null;
  block_order?: number | null;
  created_by?: string | null;
  draft_batch?: string | null;
  media_brief?: string | null;
  draft_notes?: string | null;
  approved_at?: string | null;
  approved_by?: string | null;
  vip_link_mode?: string | null;
  contact_phone?: string | null;
  whatsapp_number_id?: string | null;
  group_instance_overrides?: Record<string, string> | null;
}

interface RedirectLink {
  id: string;
  slug: string;
  label: string | null;
  is_deep_link: boolean;
  click_count: number;
  redirect_count: number;
  is_active: boolean;
  forced_group_id: string | null;
  forced_strict: boolean;
}

interface CampaignVariable {
  id: string;
  variable_name: string;
  variable_value: string;
}

const STATUS_ICONS: Record<string, React.ReactNode> = {
  draft: <Edit className="h-3.5 w-3.5 text-amber-600" />,
  pending: <Clock className="h-3.5 w-3.5 text-amber-500" />,
  sending: <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500" />,
  sent: <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />,
  failed: <XCircle className="h-3.5 w-3.5 text-red-500" />,
  cancelled: <XCircle className="h-3.5 w-3.5 text-muted-foreground" />,
};

/** Motivos de bloqueio da aprovação de rascunho → texto amigável. */
const DRAFT_BLOCK_REASONS: Record<string, string> = {
  missing_media: 'Bloco de mídia sem arquivo (suba a mídia)',
  poll_needs_2_options: 'Enquete com menos de 2 opções',
  missing_contact_phone: 'Cartão de contato sem número',
  missing_schedule: 'Sem data/horário agendado',
  missing_instance: 'Campanha/mensagem sem instância de WhatsApp',
  vip_link_without_mode: 'Usa {{link_atendimento}} sem link de atendimento',
  not_draft: 'Não está mais em rascunho',
  not_found: 'Mensagem não encontrada',
};

/** Validação local (espelho da approve_group_drafts) para montar o resumo antes de aprovar. */
function validateDraftLocally(anchor: ScheduledMessage, siblings: ScheduledMessage[], campaignNumberId: string | null): string | null {
  const blocks = siblings.length ? siblings : [anchor];
  if (blocks.some(b => ['image', 'video', 'audio', 'document'].includes(b.message_type) && !b.media_url)) return 'missing_media';
  if (blocks.some(b => b.message_type === 'poll' && (!Array.isArray(b.poll_options) || b.poll_options.length < 2))) return 'poll_needs_2_options';
  if (blocks.some(b => b.message_type === 'contact' && !b.contact_phone)) return 'missing_contact_phone';
  if (!anchor.scheduled_at) return 'missing_schedule';
  if (!anchor.whatsapp_number_id && !campaignNumberId) return 'missing_instance';
  if (hasVipLinkWithoutMode(blocks)) return 'vip_link_without_mode';
  return null;
}

const TYPE_LABELS: Record<string, string> = {
  text: "📝 Texto", image: "🖼️ Imagem", video: "🎬 Vídeo",
  audio: "🎵 Áudio", document: "📄 Doc", poll: "📊 Enquete",
};

export function CampaignDetailPanel({ campaignId, onBack }: CampaignDetailPanelProps) {
  const [campaign, setCampaign] = useState<any>(null);
  const [messages, setMessages] = useState<ScheduledMessage[]>([]);
  const [links, setLinks] = useState<RedirectLink[]>([]);
  const [variables, setVariables] = useState<CampaignVariable[]>([]);
  const [showMessageForm, setShowMessageForm] = useState(false);
  const [editingMessage, setEditingMessage] = useState<ScheduledMessage | null>(null);
  const [editingGroup, setEditingGroup] = useState<ScheduledMessage[] | null>(null);
  // Rascunhos: filtros, seleção múltipla e diálogo de aprovação
  const [msgStatusFilter, setMsgStatusFilter] = useState<'all' | 'draft' | 'pending' | 'sent' | 'cancelled'>('all');
  const [msgBatchFilter, setMsgBatchFilter] = useState<string>('all');
  const [msgDayFilter, setMsgDayFilter] = useState<string | null>(null);
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([]);
  const [isApproving, setIsApproving] = useState(false);
  const [approvePreview, setApprovePreview] = useState<{ ids: string[] } | null>(null);
  const [mirrorPrompt, setMirrorPrompt] = useState<{ updates: MirrorUpdate[]; campaignNames: Record<string, string> } | null>(null);
  const [pastScheduleAck, setPastScheduleAck] = useState(false);
  // Cópias da mesma mensagem em outras campanhas (sync_key), carregadas 1x ao abrir o resumo
  const [syncSiblings, setSyncSiblings] = useState<SyncSibling[]>([]);
  const [siblingChecked, setSiblingChecked] = useState<Record<string, boolean>>({});
  const [siblingsLoading, setSiblingsLoading] = useState(false);
  const previewKey = approvePreview?.ids.join(',') || '';
  useEffect(() => {
    if (!previewKey) { setSyncSiblings([]); setSiblingChecked({}); return; }
    let cancelled = false;
    setSiblingsLoading(true);
    (supabase as any).rpc('group_draft_sync_siblings', { p_ids: previewKey.split(',') }).then(({ data, error }: any) => {
      if (cancelled) return;
      setSiblingsLoading(false);
      if (error) { setSyncSiblings([]); return; }
      const rows = (data || []) as SyncSibling[];
      setSyncSiblings(rows);
      setSiblingChecked(Object.fromEntries(rows.map(r => [r.id, defaultSiblingChecked(r)])));
    });
    return () => { cancelled = true; };
  }, [previewKey]);
  const [isSending, setIsSending] = useState<string | null>(null);
  const [dispatchRefreshKey, setDispatchRefreshKey] = useState(0);
  const [newSlug, setNewSlug] = useState("");
  const [newLinkLabel, setNewLinkLabel] = useState("");
  const [newLinkGroup, setNewLinkGroup] = useState<string>("auto");
  const [qrLinkSlug, setQrLinkSlug] = useState<string | null>(null);
  const [isCreatingLink, setIsCreatingLink] = useState(false);
  const [newVarName, setNewVarName] = useState("");
  const [newVarValue, setNewVarValue] = useState("");
  const [showBulkSettings, setShowBulkSettings] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [allGroups, setAllGroups] = useState<any[]>([]);
  const [groupSearch, setGroupSearch] = useState("");
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [zapiContacts, setZapiContacts] = useState<{ phone: string; name: string; short: string }[]>([]);
  const [zapiContactsLoading, setZapiContactsLoading] = useState(false);
  const [zapiContactsLoaded, setZapiContactsLoaded] = useState(false);
  const [selectedGroupContacts, setSelectedGroupContacts] = useState<{ phone: string; name: string; short: string }[]>([]);
  const [showImportMessages, setShowImportMessages] = useState(false);
  const [otherCampaigns, setOtherCampaigns] = useState<any[]>([]);
  const [otherMessages, setOtherMessages] = useState<ScheduledMessage[]>([]);
  const [selectedImportCampaign, setSelectedImportCampaign] = useState<string | null>(null);
  const [selectedImportMsgs, setSelectedImportMsgs] = useState<string[]>([]);
  const [importScheduleDate, setImportScheduleDate] = useState<Date>(new Date());
  const [importScheduleTime, setImportScheduleTime] = useState("10:00");
  const [isImporting, setIsImporting] = useState(false);
  const [calendarSelectedDay, setCalendarSelectedDay] = useState<Date | null>(null);
  const [contactSearchQuery, setContactSearchQuery] = useState("");
  const [importFilterDateFrom, setImportFilterDateFrom] = useState<Date | undefined>(undefined);
  const [importFilterDateTo, setImportFilterDateTo] = useState<Date | undefined>(undefined);
  const [isSyncingFromZapi, setIsSyncingFromZapi] = useState(false);
  const { selectedNumberId } = useWhatsAppNumberStore();
  const sendingMessageIdsRef = useRef<Set<string>>(new Set());

  const fetchCampaign = useCallback(async () => {
    const { data } = await supabase.from('group_campaigns').select('*').eq('id', campaignId).single();
    setCampaign(data);
  }, [campaignId]);

  const handleCampaignNumberChange = useCallback(async (id: string) => {
    try {
      const { error } = await withNetworkRetry(async () =>
        await supabase
          .from('group_campaigns')
          .update({ whatsapp_number_id: id } as any)
          .eq('id', campaignId),
      );
      if (error) throw error;
    } catch (e) {
      toast.error(
        isTransientNetworkError(e)
          ? 'Falha de conexão ao trocar a instância. Tente novamente.'
          : 'Erro ao atualizar instância WhatsApp',
      );
      return;
    }

    setCampaign((prev: any) => prev ? { ...prev, whatsapp_number_id: id } : prev);
    toast.success('Instância WhatsApp atualizada');
  }, [campaignId]);

  const fetchMessages = useCallback(async () => {
    const { data } = await fetchAllCampaignMessageRows(() =>
      supabase
        .from('group_campaign_scheduled_messages')
        .select('*')
        .eq('campaign_id', campaignId)
        .order('scheduled_at', { ascending: true })
        .order('id', { ascending: true }),
    );
    setMessages((data || []) as ScheduledMessage[]);
  }, [campaignId]);

  const fetchLinks = useCallback(async () => {
    const { data } = await supabase
      .from('group_redirect_links')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('created_at', { ascending: false });
    setLinks((data || []) as RedirectLink[]);
  }, [campaignId]);

  const fetchVariables = useCallback(async () => {
    const { data } = await supabase
      .from('campaign_variables')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('variable_name');
    setVariables((data || []) as CampaignVariable[]);
  }, [campaignId]);

  // Grupos disponíveis = grupos ATIVOS da instância da campanha.
  // Grupos da campanha fora desse filtro entram em allGroups só para a seção "indisponíveis".
  const campaignNumberId: string | null = (campaign as any)?.whatsapp_number_id || null;
  const campaignLoadedKey = campaign ? (campaignNumberId || 'none') : null;
  const targetsRef = useRef<string[]>([]);
  targetsRef.current = campaign?.target_groups || [];
  const [availableGroupIds, setAvailableGroupIds] = useState<Set<string>>(new Set());
  const [groupsStale, setGroupsStale] = useState(false);
  const [activeTab, setActiveTab] = useState("strategy");
  const GROUP_COLS = 'id, group_id, name, photo_url, participant_count, previous_participant_count, max_participants, is_active, instance_id';

  const fetchAllGroups = useCallback(async () => {
    let avail: any[] = [];
    if (campaignNumberId) {
      const info = await fetchInstanceInfo(campaignNumberId);
      const keys = info ? instanceKeys(info) : [campaignNumberId];
      const { data } = await supabase.from('whatsapp_groups').select(GROUP_COLS)
        .in('instance_id', keys).eq('is_active', true).order('name');
      avail = data || [];
    }
    const ids = new Set(avail.map((g: any) => g.id));
    const missing = targetsRef.current.filter(id => !ids.has(id));
    let extra: any[] = [];
    if (missing.length) {
      const { data } = await supabase.from('whatsapp_groups').select(GROUP_COLS).in('id', missing);
      extra = data || [];
    }
    setAvailableGroupIds(ids);
    setAllGroups([...avail, ...extra]);
  }, [campaignNumberId]);

  const syncCampaignGroups = useCallback(async (silent: boolean) => {
    if (!campaignNumberId) return;
    setIsSyncingFromZapi(true);
    try {
      const info = await fetchInstanceInfo(campaignNumberId);
      if (!info) throw new Error('Instância não encontrada');
      const r = await syncInstanceGroups(info);
      setGroupsStale(false);
      if (!silent) toast.success(`${r.total} grupos atualizados da instância`);
    } catch (e) {
      console.error('sync grupos falhou:', e);
      setGroupsStale(true);
      toast.error('Não consegui buscar os grupos da instância agora. Mostrando a última lista salva.');
    } finally {
      await fetchAllGroups();
      setIsSyncingFromZapi(false);
    }
  }, [campaignNumberId, fetchAllGroups]);

  useEffect(() => {
    if (campaignLoadedKey === null) return;
    fetchAllGroups();
  }, [campaignLoadedKey, fetchAllGroups]);

  useEffect(() => {
    if (activeTab === 'groups' && campaignNumberId) syncCampaignGroups(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, campaignNumberId]);

  // Grupos já usados em OUTRAS campanhas (para sinalizar duplicidade)
  const [otherCampaignGroups, setOtherCampaignGroups] = useState<{ id: string; name: string; target_groups: string[] | null; whatsapp_number_id?: string | null; status?: string | null; created_at?: string }[]>([]);
  const fetchOtherCampaignGroups = useCallback(async () => {
    const { data, error } = await supabase.from('group_campaigns')
      .select('id, name, target_groups, whatsapp_number_id, status, created_at')
      .neq('id', campaignId)
      .order('created_at', { ascending: false });
    if (error) {
      console.error('Erro ao carregar campanhas VIP:', error);
      toast.error('Erro ao carregar outras campanhas VIP');
      setOtherCampaignGroups([]);
      return;
    }
    setOtherCampaignGroups((data || []) as any);
  }, [campaignId]);

  useEffect(() => { fetchCampaign(); fetchMessages(); fetchLinks(); fetchVariables(); fetchOtherCampaignGroups(); }, [fetchCampaign, fetchMessages, fetchLinks, fetchVariables, fetchOtherCampaignGroups]);

  // Ao mudar filtro, mantém selecionados só os rascunhos que continuam visíveis.
  useEffect(() => {
    setSelectedDraftIds(prev => {
      if (prev.length === 0) return prev;
      const next = prev.filter(id => {
        const m = messages.find(x => x.id === id);
        if (!m || m.status !== 'draft') return false;
        if (msgStatusFilter !== 'all' && msgStatusFilter !== 'draft') return false;
        if (msgBatchFilter !== 'all' && m.draft_batch !== msgBatchFilter) return false;
        if (msgDayFilter && (!m.scheduled_at || format(new Date(m.scheduled_at), 'yyyy-MM-dd') !== msgDayFilter)) return false;
        return true;
      });
      return next.length === prev.length ? prev : next;
    });
  }, [msgStatusFilter, msgBatchFilter, msgDayFilter, messages]);

  // Auto-refresh messages list to reflect server-side cron dispatches
  useEffect(() => {
    const interval = setInterval(() => {
      fetchMessages();
    }, 30000);
    return () => clearInterval(interval);
  }, [fetchMessages]);

  const insertScheduledMessage = async (
    data: ScheduledMessageData,
    targetCampaignId?: string,
    targetNumberId?: string | null,
    opts?: { asDraft?: boolean },
  ) => {
    const cid = targetCampaignId || campaignId;
    const asDraft = !!opts?.asDraft;
    const [hours, minutes] = data.scheduledTime.split(':').map(Number);
    // Rascunho pode ser salvo sem horário (scheduled_at fica nulo até a aprovação).
    const scheduledAtIso = data.scheduledAt
      ? (() => { const d = new Date(data.scheduledAt); d.setHours(hours, minutes, 0, 0); return d.toISOString(); })()
      : null;
    // Rascunho: bloco 0 = 'draft', irmãos = 'grouped' (nunca 'pending' sem aprovação).
    const statusFor = (offset: number, gid: string | null) =>
      asDraft
        ? (offset === 0 ? 'draft' : (gid ? 'grouped' : 'draft'))
        : (offset === 0 ? 'pending' : (gid ? 'grouped' : 'pending'));
    const campaignNumberId = targetNumberId || (campaign as any)?.whatsapp_number_id || selectedNumberId || null;

    const multiMediaTypes = ['image', 'video', 'document'];

    // Multi-block support
    if (data.blocks && data.blocks.length > 0) {
      let offset = 0;
      const messageGroupId = data.blocks.length > 1 ? crypto.randomUUID() : null;
      const allInserts: any[] = [];
      for (const block of data.blocks) {
        const vipStart = allInserts.length;
        try {
        if (asDraft && multiMediaTypes.includes(block.type) && block.mediaItems.length === 0) {
          // Rascunho: bloco de mídia sem arquivo vira 1 linha com media_url nulo (preserva legenda e media_brief).
          allInserts.push({
            campaign_id: cid,
            message_type: block.type,
            message_content: block.content || null,
            media_url: null,
            media_brief: (block as any).mediaBrief || null,
            scheduled_at: scheduledAtIso,
            disable_link_preview: !!(block as any).disableLinkPreview,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            created_by: 'user',
            status: statusFor(offset, messageGroupId),
          });
          offset++;
        } else if (multiMediaTypes.includes(block.type) && block.mediaItems.length > 0) {
          for (let i = 0; i < block.mediaItems.length; i++) {
            const item = block.mediaItems[i];
            allInserts.push({
              campaign_id: cid,
              message_type: block.type,
              message_content: item.caption || null,
              media_url: item.url,
              media_brief: (block as any).mediaBrief || null,
              scheduled_at: scheduledAtIso,
              disable_link_preview: !!(block as any).disableLinkPreview,
              send_speed: data.sendSpeed,
              mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
              whatsapp_number_id: campaignNumberId,
              message_group_id: messageGroupId,
              block_order: offset,
              created_by: 'user',
              status: statusFor(offset, messageGroupId),
            });
            offset++;
          }
        } else if (block.type === 'text') {
          allInserts.push({
            campaign_id: cid,
            message_type: 'text',
            message_content: block.content,
            disable_link_preview: !!block.disableLinkPreview,
            scheduled_at: scheduledAtIso,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            created_by: 'user',
            status: statusFor(offset, messageGroupId),
          });
          offset++;
        } else if (block.type === 'poll') {
          allInserts.push({
            campaign_id: cid,
            message_type: 'poll',
            message_content: block.content,
            poll_options: block.pollOptions.filter(o => o.trim()),
            poll_max_options: block.pollMaxOptions,
            scheduled_at: scheduledAtIso,
            disable_link_preview: !!(block as any).disableLinkPreview,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            created_by: 'user',
            status: statusFor(offset, messageGroupId),
          });
          offset++;
        } else if (block.type === 'contact') {
          allInserts.push({
            campaign_id: cid,
            message_type: 'contact',
            message_content: null,
            contact_name: (block as any).contactName?.trim() || null,
            contact_phone: String((block as any).contactPhone || '').replace(/\D/g, '') || null,
            scheduled_at: scheduledAtIso,
            disable_link_preview: false,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            created_by: 'user',
            status: statusFor(offset, messageGroupId),
          });
          offset++;
        } else if (block.type === 'audio') {
          allInserts.push({
            campaign_id: cid,
            message_type: 'audio',
            media_url: block.mediaUrl,
            media_brief: (block as any).mediaBrief || null,
            scheduled_at: scheduledAtIso,
            disable_link_preview: !!(block as any).disableLinkPreview,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            created_by: 'user',
            status: statusFor(offset, messageGroupId),
          });
          offset++;
        }
        } finally { tagVipLink(allInserts, vipStart, block); }
      }
      // PostgREST exige o mesmo conjunto de colunas em todas as linhas do insert:
      // colunas ausentes viram NULL (e não o DEFAULT), quebrando NOT NULL como disable_link_preview.
      const allKeys = Array.from(new Set(allInserts.flatMap(r => Object.keys(r))));
      const normalized = allInserts.map(row => {
        const full: any = {};
        for (const k of allKeys) full[k] = row[k] ?? null;
        full.disable_link_preview = !!row.disable_link_preview;
        full.mention_all = !!row.mention_all;
        if ('vip_link_mode' in full) full.vip_link_mode = row.vip_link_mode || 'none';
        if ('poll_max_options' in full && full.poll_max_options === null) full.poll_max_options = 1;
        return full;
      });
      const { error } = await supabase.from('group_campaign_scheduled_messages').insert(normalized as any);
      if (error) throw error;
      toast.success(asDraft ? `${offset} mensagem(ns) salva(s) como rascunho!` : `${offset} mensagem(ns) agendada(s)!`);
    } else {
      // Legacy fallback
      if (multiMediaTypes.includes(data.messageType) && data.mediaItems && data.mediaItems.length > 0) {
        for (let i = 0; i < data.mediaItems.length; i++) {
          const item = data.mediaItems[i];
          const itemTime = scheduledAtIso ? new Date(new Date(scheduledAtIso).getTime() + i * 5000).toISOString() : null;
          const { error } = await supabase.from('group_campaign_scheduled_messages').insert({
            campaign_id: cid,
            message_type: data.messageType,
            message_content: item.caption || null,
            media_url: item.url,
            scheduled_at: itemTime,
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            created_by: 'user',
            status: asDraft ? 'draft' : 'pending',
          } as any);
          if (error) throw error;
        }
        toast.success(asDraft ? `${data.mediaItems.length} arquivo(s) salvo(s) como rascunho!` : `${data.mediaItems.length} arquivo(s) agendado(s)!`);
      } else {
        const { error } = await supabase.from('group_campaign_scheduled_messages').insert({
          campaign_id: cid,
          message_type: data.messageType,
          message_content: data.messageContent,
          media_url: data.mediaUrl || null,
          poll_options: data.messageType === 'poll' ? data.pollOptions : null,
          poll_max_options: data.messageType === 'poll' ? data.pollMaxOptions : 1,
          scheduled_at: scheduledAtIso,
          send_speed: data.sendSpeed,
          mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
          whatsapp_number_id: campaignNumberId,
          created_by: 'user',
          status: asDraft ? 'draft' : 'pending',
        } as any);
        if (error) throw error;
        toast.success(asDraft ? "Rascunho salvo!" : "Mensagem agendada!");
      }
    }
    if (cid === campaignId) fetchMessages();
  };

  const handleAddMessage = async (data: ScheduledMessageData) => {
    await insertScheduledMessage(data);
  };

  const handleScheduleToCampaign = async (data: ScheduledMessageData, targetCampaignId: string) => {
    const target = otherCampaignGroups.find(c => c.id === targetCampaignId) as any;
    await insertScheduledMessage(data, targetCampaignId, target?.whatsapp_number_id ?? null);
  };

  const handleSendNow = async (data: ScheduledMessageData) => {
    const now = new Date();
    const multiMediaTypes = ['image', 'video', 'document'];
    const campaignNumberId = (campaign as any)?.whatsapp_number_id || selectedNumberId || null;

    if (data.blocks && data.blocks.length > 0) {
      let offset = 0;
      const messageGroupId = data.blocks.length > 1 ? crypto.randomUUID() : null;
      const allInserts: any[] = [];
      for (const block of data.blocks) {
        const vipStart = allInserts.length;
        try {
        if (multiMediaTypes.includes(block.type) && block.mediaItems.length > 0) {
          for (const item of block.mediaItems) {
            allInserts.push({
              campaign_id: campaignId,
              message_type: block.type,
              message_content: item.caption || null,
              media_url: item.url,
              scheduled_at: new Date(now.getTime()).toISOString(),
              send_speed: data.sendSpeed,
              mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
              whatsapp_number_id: campaignNumberId,
              message_group_id: messageGroupId,
              block_order: offset,
              status: offset === 0 ? 'pending' : (messageGroupId ? 'grouped' : 'pending'),
            });
            offset++;
          }
        } else if (block.type === 'text') {
          allInserts.push({
            campaign_id: campaignId,
            message_type: 'text',
            message_content: block.content,
            disable_link_preview: !!block.disableLinkPreview,
            scheduled_at: new Date(now.getTime()).toISOString(),
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            status: offset === 0 ? 'pending' : (messageGroupId ? 'grouped' : 'pending'),
          });
          offset++;
        } else if (block.type === 'poll') {
          allInserts.push({
            campaign_id: campaignId,
            message_type: 'poll',
            message_content: block.content,
            poll_options: block.pollOptions.filter(o => o.trim()),
            poll_max_options: block.pollMaxOptions,
            scheduled_at: new Date(now.getTime()).toISOString(),
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            status: offset === 0 ? 'pending' : (messageGroupId ? 'grouped' : 'pending'),
          });
          offset++;
        } else if (block.type === 'contact') {
          allInserts.push({
            campaign_id: campaignId,
            message_type: 'contact',
            message_content: null,
            contact_name: (block as any).contactName?.trim() || null,
            contact_phone: String((block as any).contactPhone || '').replace(/\D/g, '') || null,
            scheduled_at: new Date(now.getTime()).toISOString(),
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            status: offset === 0 ? 'pending' : (messageGroupId ? 'grouped' : 'pending'),
          });
          offset++;
        } else if (block.type === 'audio') {
          allInserts.push({
            campaign_id: campaignId,
            message_type: 'audio',
            media_url: block.mediaUrl,
            scheduled_at: new Date(now.getTime()).toISOString(),
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
            message_group_id: messageGroupId,
            block_order: offset,
            status: offset === 0 ? 'pending' : (messageGroupId ? 'grouped' : 'pending'),
          });
          offset++;
        }
        } finally { tagVipLink(allInserts, vipStart, block); }
      }
      // PostgREST exige o mesmo conjunto de colunas em todas as linhas do insert.
      const allKeysNow = Array.from(new Set(allInserts.flatMap(r => Object.keys(r))));
      const normalizedNow = allInserts.map(row => {
        const full: any = {};
        for (const k of allKeysNow) full[k] = row[k] ?? null;
        full.mention_all = !!row.mention_all;
        if ('vip_link_mode' in full) full.vip_link_mode = row.vip_link_mode || 'none';
        full.disable_link_preview = !!row.disable_link_preview;
        if ('poll_max_options' in full && full.poll_max_options === null) full.poll_max_options = 1;
        return full;
      });
      const { data: insertedRows, error } = await withNetworkRetry(async () =>
        await supabase
          .from('group_campaign_scheduled_messages')
          .insert(normalizedNow as any)
          .select('id, block_order'),
      );
      if (error) throw error;

      const orderedInserted = (insertedRows || []).sort((a: any, b: any) => (a.block_order ?? 0) - (b.block_order ?? 0));

      // Send only the first block — edge function handles the rest via message_group_id
      if (orderedInserted.length > 0) {
        await sendMessage(orderedInserted[0].id);
      }
    } else {
      // Legacy fallback
      if (multiMediaTypes.includes(data.messageType) && data.mediaItems && data.mediaItems.length > 0) {
        for (const item of data.mediaItems) {
          const { data: inserted, error } = await supabase.from('group_campaign_scheduled_messages').insert({
            campaign_id: campaignId,
            message_type: data.messageType,
            message_content: item.caption || null,
            media_url: item.url,
            scheduled_at: now.toISOString(),
            send_speed: data.sendSpeed,
            mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
            whatsapp_number_id: campaignNumberId,
          } as any).select().single();
          if (error) throw error;
          await sendMessage(inserted.id);
        }
      } else {
        const { data: inserted, error } = await supabase.from('group_campaign_scheduled_messages').insert({
          campaign_id: campaignId,
          message_type: data.messageType,
          message_content: data.messageContent,
          media_url: data.mediaUrl || null,
          poll_options: data.messageType === 'poll' ? data.pollOptions : null,
          poll_max_options: data.messageType === 'poll' ? data.pollMaxOptions : 1,
          scheduled_at: now.toISOString(),
          send_speed: data.sendSpeed,
          mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
          whatsapp_number_id: campaignNumberId,
        } as any).select().single();
        if (error) throw error;
        await sendMessage(inserted.id);
      }
    }
    fetchMessages();
  };

  // ============ RASCUNHOS (aprovação em massa) ============
  const handleSaveDraft = async (data: ScheduledMessageData) => {
    await insertScheduledMessage(data, undefined, undefined, { asDraft: true });
    await fetchMessages();
  };

  /** Retorna todos os blocos da mesma mensagem (message_group_id), ordenados. */
  const groupBlocksOf = (msg: ScheduledMessage): ScheduledMessage[] => {
    if (!msg.message_group_id) return [msg];
    return messages
      .filter(m => m.message_group_id === msg.message_group_id)
      .sort((a, b) => (a.block_order ?? 0) - (b.block_order ?? 0));
  };

  /** Salva a mensagem INTEIRA (todos os blocos do grupo), preservando ids e metadados. */
  const handleUpdateGroupMessage = async (anchorId: string, data: ScheduledMessageData) => {
    const anchor = messages.find(m => m.id === anchorId);
    if (!anchor) throw new Error('Mensagem não encontrada');
    const existing = groupBlocksOf(anchor);
    const groupId = anchor.message_group_id || null;
    const blocks = data.blocks || [];
    if (blocks.length === 0) throw new Error('A mensagem precisa de pelo menos 1 bloco');
    const [hours, minutes] = data.scheduledTime.split(':').map(Number);
    const scheduledAtIso = data.scheduledAt
      ? (() => { const d = new Date(data.scheduledAt); d.setHours(hours, minutes, 0, 0); return d.toISOString(); })()
      : null;
    const multiMediaTypes = ['image', 'video', 'document'];
    const rows: any[] = [];
    for (const block of blocks as any[]) {
      const vip = { vip_link_mode: block.vipLinkMode || 'none', vip_link_product: block.vipLinkProduct || null };
      if (multiMediaTypes.includes(block.type) && block.mediaItems?.length) {
        for (const item of block.mediaItems) {
          rows.push({
            message_type: block.type, message_content: item.caption || null, media_url: item.url,
            media_brief: block.mediaBrief || null, disable_link_preview: !!block.disableLinkPreview, ...vip,
          });
        }
      } else if (multiMediaTypes.includes(block.type)) {
        // Bloco de mídia sem arquivo: mantém 1 linha (media_url nulo) para não deslocar/apagar os demais blocos.
        rows.push({
          message_type: block.type, message_content: block.content || null, media_url: null,
          media_brief: block.mediaBrief || null, disable_link_preview: !!block.disableLinkPreview, ...vip,
        });
      } else if (block.type === 'text') {
        rows.push({ message_type: 'text', message_content: block.content, media_url: null, disable_link_preview: !!block.disableLinkPreview, media_brief: null, ...vip });
      } else if (block.type === 'poll') {
        rows.push({ message_type: 'poll', message_content: block.content, media_url: null, poll_options: block.pollOptions.filter((o: string) => o.trim()), poll_max_options: block.pollMaxOptions, disable_link_preview: !!block.disableLinkPreview, media_brief: null, ...vip });
      } else if (block.type === 'contact') {
        rows.push({ message_type: 'contact', message_content: block.contactName || null, contact_name: block.contactName || null, contact_phone: String(block.contactPhone || '').replace(/\D/g, '') || null, media_url: null, disable_link_preview: false, media_brief: null, ...vip });
      } else if (block.type === 'audio') {
        rows.push({ message_type: 'audio', message_content: null, media_url: block.mediaUrl || null, media_brief: block.mediaBrief || null, disable_link_preview: !!block.disableLinkPreview, ...vip });
      }
    }
    // Rascunho de bloco único que ganhou blocos: cria o message_group_id e grava no anchor também.
    const finalGroupId = groupId || (rows.length > 1 ? crypto.randomUUID() : null);
    // Atualiza blocos existentes por posição; insere os excedentes; remove os que sobraram.
    for (let i = 0; i < rows.length; i++) {
      const payload: any = {
        ...rows[i],
        scheduled_at: scheduledAtIso,
        send_speed: data.sendSpeed,
        mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
      };
      if (i < existing.length) {
        if (!groupId && finalGroupId) { payload.message_group_id = finalGroupId; payload.block_order = i; }
        const { error } = await supabase.from('group_campaign_scheduled_messages').update(payload as any).eq('id', existing[i].id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('group_campaign_scheduled_messages').insert({
          ...payload,
          campaign_id: campaignId,
          whatsapp_number_id: anchor.whatsapp_number_id || (campaign as any)?.whatsapp_number_id || selectedNumberId || null,
          message_group_id: finalGroupId,
          block_order: i,
          created_by: anchor.created_by || 'user',
          draft_batch: anchor.draft_batch || null,
          status: i === 0 ? anchor.status : 'grouped',
        } as any);
        if (error) throw error;
      }
    }
    for (let i = rows.length; i < existing.length; i++) {
      const { error } = await supabase.from('group_campaign_scheduled_messages').delete().eq('id', existing[i].id);
      if (error) throw error;
    }
    // Espelhamento: se a edição mexeu em mídia, oferece aplicar a mesma mídia
    // em mensagens idênticas (mesmo texto) de outras campanhas ainda não enviadas.
    const mediaRows = rows.filter(r => r.media_url && ['image', 'video', 'document', 'audio'].includes(r.message_type));
    if (mediaRows.length > 0) {
      try {
        const { data: candidates } = await fetchAllCampaignMessageRows(() =>
          supabase
            .from('group_campaign_scheduled_messages')
            .select('id, campaign_id, message_type, message_content, media_url')
            .neq('campaign_id', campaignId)
            .in('status', ['draft', 'pending', 'grouped'])
            .in('message_type', ['image', 'video', 'document', 'audio'])
            .not('message_content', 'is', null)
            .order('id', { ascending: true }),
        );
        const updates = findMirrorUpdates(mediaRows, (candidates || []) as any);
        if (updates.length > 0) {
          const campaignIds = [...new Set(updates.map(u => u.campaign_id))];
          const { data: camps } = await supabase.from('group_campaigns').select('id, name').in('id', campaignIds);
          const campaignNames = Object.fromEntries((camps || []).map((c: any) => [c.id, c.name as string]));
          setMirrorPrompt({ updates, campaignNames });
        }
      } catch { /* espelhamento é conveniência; falha não bloqueia o salvamento */ }
    }
    toast.success(anchor.status === 'draft' ? "Rascunho atualizado!" : "Mensagem atualizada!");
    await fetchMessages();
  };

  /** Aplica a mídia nas mensagens idênticas de outras campanhas (confirmado pelo usuário). */
  const applyMirror = async () => {
    if (!mirrorPrompt) return;
    let ok = 0;
    for (const u of mirrorPrompt.updates) {
      const { error } = await supabase.from('group_campaign_scheduled_messages').update({ media_url: u.newMediaUrl } as any).eq('id', u.id);
      if (!error) ok++;
    }
    if (ok > 0) toast.success(`Mídia aplicada em ${ok} mensagem(ns) de outra(s) campanha(s).`);
    setMirrorPrompt(null);
  };

  /** Abre o editor com a mensagem INTEIRA (todos os blocos do grupo). */
  const openEditGroup = (msg: ScheduledMessage) => {
    setEditingGroup(groupBlocksOf(msg));
    setEditingMessage(msg);
    setShowMessageForm(true);
  };

  const approveDrafts = async (ids: string[], siblingIds: string[] = []) => {
    if (ids.length === 0) return;
    setIsApproving(true);
    try {
      if (siblingIds.length > 0) {
        const { data, error } = await (supabase as any).rpc('approve_group_drafts_synced', { p_anchor_ids: ids, p_sibling_ids: siblingIds, p_approved_by: 'usuario' });
        if (error) throw error;
        const names: Record<string, string> = { [campaignId]: campaign?.name || 'Esta campanha' };
        syncSiblings.forEach(s => { names[s.campaign_id] = s.campaign_name || 'Campanha'; });
        const summary = summarizeByCampaign((data || []) as SyncApproveRow[]);
        const lines = Array.from(summary.entries()).map(([cid, v]) =>
          `${names[cid] || 'Campanha'}: ${v.ok} aprovada(s)${v.blocked.length ? `, ${v.blocked.length} bloqueada(s) (${v.blocked.map(r => DRAFT_BLOCK_REASONS[r] || r).join('; ')})` : ''}`);
        const anyBlocked = Array.from(summary.values()).some(v => v.blocked.length > 0);
        (anyBlocked ? toast.warning : toast.success)(lines.join(' · '), { duration: 10000 });
        setSelectedDraftIds([]);
        await fetchMessages();
        return;
      }
      const { data: results, error } = await (supabase as any).rpc('approve_group_drafts', { p_ids: ids, p_approved_by: 'usuario' });
      if (error) throw error;
      const rows = (results || []) as { id: string; ok: boolean; reason: string }[];
      const okCount = rows.filter(r => r.ok && r.reason !== 'past_schedule').length;
      const pastCount = rows.filter(r => r.ok && r.reason === 'past_schedule').length;
      const blocked = rows.filter(r => !r.ok);
      if (okCount > 0) toast.success(`${okCount} rascunho(s) aprovado(s) e agendado(s)!`);
      if (pastCount > 0) toast.warning(`${pastCount} mensagem(ns) com horário no passado serão enviadas imediatamente.`);
      if (blocked.length > 0) {
        toast.error(`${blocked.length} bloqueada(s): ${blocked.map(b => DRAFT_BLOCK_REASONS[b.reason] || b.reason).join('; ')}`);
      }
      setSelectedDraftIds([]);
      await fetchMessages();
    } catch (e: any) { toast.error(e.message || "Erro ao aprovar"); }
    finally { setIsApproving(false); setApprovePreview(null); }
  };

  const backToDraft = async (msg: ScheduledMessage) => {
    const { error } = await supabase.from('group_campaign_scheduled_messages')
      .update({ status: 'draft', approved_at: null, approved_by: null } as any)
      .eq('id', msg.id).eq('status', 'pending');
    if (error) { toast.error(error.message); return; }
    toast.success("Voltou para rascunho.");
    await fetchMessages();
  };

  const deleteDraftGroup = async (msg: ScheduledMessage) => {
    const blocks = groupBlocksOf(msg);
    const { error } = await supabase.from('group_campaign_scheduled_messages')
      .delete().in('id', blocks.map(b => b.id));
    if (error) { toast.error(error.message); return; }
    toast.success("Rascunho excluído.");
    await fetchMessages();
  };

  const handleUpdateMessage = async (id: string, data: ScheduledMessageData) => {
    const [hours, minutes] = data.scheduledTime.split(':').map(Number);
    const scheduledAt = new Date(data.scheduledAt);
    scheduledAt.setHours(hours, minutes, 0, 0);

    // Check if this is a duplicate (create new) or real edit
    const isDuplicate = id.startsWith('__duplicate__');
    
    // For update, use first block or legacy
    const block = data.blocks?.[0];
    const msgData = {
      message_type: block?.type || data.messageType,
      message_content: ['image', 'video', 'document'].includes(block?.type || data.messageType)
        ? (block?.mediaItems?.length ? block.mediaItems[0].caption : block?.content ?? data.messageContent) || null
        : block?.content || data.messageContent,
      media_url: block?.mediaItems?.[0]?.url || block?.mediaUrl || data.mediaUrl || null,
      poll_options: (block?.type || data.messageType) === 'poll' ? (block?.pollOptions || data.pollOptions) : null,
      poll_max_options: (block?.type || data.messageType) === 'poll' ? (block?.pollMaxOptions ?? data.pollMaxOptions) : 1,
      scheduled_at: data.scheduledAt ? scheduledAt.toISOString() : null,
      send_speed: data.sendSpeed,
      mention_all: data.mentionAll,
            group_instance_overrides: data.groupInstanceOverrides || {},
      disable_link_preview: !!block?.disableLinkPreview,
      vip_link_mode: ['product', 'general'].includes((block as any)?.vipLinkMode) ? (block as any).vipLinkMode : 'none',
      vip_link_product: (block as any)?.vipLinkMode === 'product' ? ((block as any).vipLinkProduct || null) : null,
      contact_name: (block as any)?.contactName?.trim() || null,
      contact_phone: String((block as any)?.contactPhone || '').replace(/\D/g, '') || null,
      whatsapp_number_id: (campaign as any)?.whatsapp_number_id || selectedNumberId || null,
    };

    if (isDuplicate) {
      // Create new message
      const { error } = await supabase.from('group_campaign_scheduled_messages').insert({
        campaign_id: campaignId,
        ...msgData,
        status: 'pending',
      });
      if (error) throw error;
      toast.success("Mensagem duplicada!");
    } else {
      const { error } = await supabase.from('group_campaign_scheduled_messages').update(msgData).eq('id', id);
      if (error) throw error;
      toast.success("Mensagem atualizada!");
    }
    setEditingMessage(null);
    fetchMessages();
  };

  const sendMessage = async (messageId: string, auto = false) => {
    if (sendingMessageIdsRef.current.has(messageId)) {
      toast.info('Esse disparo já está sendo processado.');
      return;
    }

    sendingMessageIdsRef.current.add(messageId);
    if (!auto) setIsSending(messageId);
    try {
      // Trigger first batch — cron will continue remaining batches automatically.
      // Retry on transient network failures ("Load failed") to survive instability.
      const hdrs = await authHeaders();
      const res = await withNetworkRetry(() =>
        fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/zapi-group-scheduled-send`, {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({ scheduledMessageId: messageId }),
        }),
      );
      const result = await res.json().catch(() => ({}));
      if (result.success) {
        const failed = Number(result.batchFailed ?? 0);
        const sent = Number(result.batchSent ?? 0);
        const total = Number(result.totalGroups ?? 0);
        if (failed > 0) {
          toast.error(
            `Disparo com falhas: ${failed} grupo(s) não receberam. Veja "envios com erro" na campanha.`,
          );
        } else if (result.complete) {
          toast.success(`Enviada! ${sent}/${total} grupos`);
        } else {
          toast.success(`Iniciado! ${result.processed ?? sent}/${total} grupos enviados, restante será processado automaticamente`);
        }
      } else if (res.status === 409 || result.status === 'sending') {
        toast.info('O disparo já foi iniciado e continuará automaticamente.');
      } else if (result.status === 'sent') {
        toast.info('Esse disparo já foi concluído.');
      } else {
        toast.error(result.error || `Erro ao enviar (HTTP ${res.status})`);
      }
      setDispatchRefreshKey((k) => k + 1);
      fetchMessages();
    } catch (e) {
      toast.error(
        isTransientNetworkError(e)
          ? 'Falha de conexão ao disparar. Verifique sua internet e tente novamente.'
          : `Erro ao enviar: ${e instanceof Error ? e.message : 'desconhecido'}`,
      );
    }
    finally {
      sendingMessageIdsRef.current.delete(messageId);
      if (!auto) setIsSending(null);
    }
  };

  const deleteMessage = async (id: string) => {
    await supabase.from('group_campaign_scheduled_messages').delete().eq('id', id);
    toast.success("Mensagem removida");
    fetchMessages();
  };

  const cancelMessage = async (id: string) => {
    await supabase.from('group_campaign_scheduled_messages')
      .update({ status: 'cancelled' }).eq('id', id);
    toast.success("Mensagem cancelada");
    fetchMessages();
  };

  const createLink = async () => {
    if (!newSlug.trim()) { toast.error("Slug obrigatório"); return; }
    setIsCreatingLink(true);
    const { error } = await supabase.from('group_redirect_links').insert({
      campaign_id: campaignId,
      slug: newSlug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
      label: newLinkLabel.trim() || null,
      is_deep_link: false,
      forced_group_id: newLinkGroup === "auto" ? null : newLinkGroup,
    });
    if (error) {
      toast.error(error.message.includes('unique') ? "Slug já existe" : "Erro ao criar link");
    } else {
      toast.success("Link criado!");
      setNewSlug("");
      setNewLinkLabel("");
      setNewLinkGroup("auto");
      fetchLinks();
    }
    setIsCreatingLink(false);
  };

  const toggleDeepLink = async (linkId: string, val: boolean) => {
    await supabase.from('group_redirect_links').update({ is_deep_link: val }).eq('id', linkId);
    fetchLinks();
  };

  const setForcedGroup = async (linkId: string, val: string) => {
    await supabase.from('group_redirect_links')
      .update({ forced_group_id: val === "auto" ? null : val })
      .eq('id', linkId);
    fetchLinks();
  };

  const toggleForcedStrict = async (linkId: string, val: boolean) => {
    await supabase.from('group_redirect_links').update({ forced_strict: val }).eq('id', linkId);
    fetchLinks();
  };

  const copyLink = (slug: string) => {
    const base = window.location.origin;
    const url = `${base}/vip/${slug}`;
    navigator.clipboard.writeText(url);
    toast.success("Link copiado!");
  };

  /** Renderiza o SVG do QR (dialog) em PNG de alta resolução — nítido para impressão. */
  const qrToHiResPng = (slug: string, px = 2000): Promise<string> =>
    new Promise((resolve, reject) => {
      const svg = document.getElementById(`qr-campaign-${slug}`);
      if (!svg) return reject(new Error("QR não encontrado"));
      const xml = new XMLSerializer().serializeToString(svg);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = px;
        canvas.height = px;
        const ctx = canvas.getContext("2d")!;
        // QR precisa de módulos nítidos — sem suavização e fundo branco sólido.
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, px, px);
        ctx.drawImage(img, 0, 0, px, px);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = reject;
      img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(xml)));
    });

  /** Baixa o QR como PNG de alta qualidade (2000×2000) para uso em artes. */
  const downloadQrPng = async (slug: string) => {
    try {
      const png = await qrToHiResPng(slug, 2000);
      const a = document.createElement("a");
      a.href = png;
      a.download = `qr-vip-${slug}.png`;
      a.click();
      toast.success("PNG de alta qualidade baixado!");
    } catch (e) {
      console.error(e);
      toast.error("Falha ao gerar PNG");
    }
  };

  /** Gera um PDF A4 com o QR grande e nítido, pronto para artes e impressão. */
  const downloadQrPdf = async (slug: string) => {
    try {
      const png = await qrToHiResPng(slug, 2000);
      const url = `${window.location.origin}/vip/${slug}`;

      // A4 retrato (210 × 297 mm).
      const W = 210, H = 297;
      const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });

      // Título / marca.
      doc.setFont("helvetica", "bold");
      doc.setFontSize(30);
      doc.setTextColor(20);
      doc.text("GRUPO VIP", W / 2, 40, { align: "center" });

      doc.setFont("helvetica", "normal");
      doc.setFontSize(14);
      doc.setTextColor(110);
      doc.text("Banana Calcados", W / 2, 50, { align: "center" });

      // QR grande e centralizado (150 mm) — margem de silêncio garantida pelo canvas branco.
      const qrSize = 150;
      const qrX = (W - qrSize) / 2;
      const qrY = 70;
      doc.addImage(png, "PNG", qrX, qrY, qrSize, qrSize, undefined, "FAST");

      // Chamada para ação.
      doc.setFont("helvetica", "bold");
      doc.setFontSize(22);
      doc.setTextColor(20);
      doc.text("Aponte a camera do celular", W / 2, qrY + qrSize + 22, { align: "center" });
      doc.text("e entre no nosso grupo!", W / 2, qrY + qrSize + 33, { align: "center" });

      // URL no rodapé.
      doc.setFont("helvetica", "normal");
      doc.setFontSize(11);
      doc.setTextColor(140);
      doc.text(url, W / 2, H - 20, { align: "center", maxWidth: W - 20 });

      doc.save(`qr-vip-${slug}.pdf`);
      toast.success("PDF para impressão gerado!");
    } catch (e) {
      console.error(e);
      toast.error("Falha ao gerar PDF");
    }
  };


  const addVariable = async () => {
    if (!newVarName.trim()) { toast.error("Nome obrigatório"); return; }
    const { error } = await supabase.from('campaign_variables').upsert({
      campaign_id: campaignId,
      variable_name: newVarName.trim().toLowerCase().replace(/\s+/g, '_'),
      variable_value: newVarValue,
    }, { onConflict: 'campaign_id,variable_name' });
    if (error) { toast.error("Erro ao salvar variável"); return; }
    toast.success("Variável salva!");
    setNewVarName(""); setNewVarValue("");
    fetchVariables();
  };

  const updateVariable = async (id: string, value: string) => {
    await supabase.from('campaign_variables').update({ variable_value: value }).eq('id', id);
    fetchVariables();
  };

  const deleteVariable = async (id: string) => {
    await supabase.from('campaign_variables').delete().eq('id', id);
    fetchVariables();
  };

  const deleteLink = async (id: string) => {
    await supabase.from('group_redirect_links').delete().eq('id', id);
    toast.success("Link excluído");
    fetchLinks();
  };

  const duplicateMessage = async (msg: ScheduledMessage) => {
    // Open edit form pre-filled with original content so user can see/edit
    const editMsg: ScheduledMessage = {
      ...msg,
      id: '__duplicate__' + msg.id,
      status: 'pending',
      scheduled_at: msg.scheduled_at,
    };
    setEditingMessage(editMsg);
    setShowMessageForm(true);
  };

  const openImportDialog = async () => {
    setShowImportMessages(true);
    setSelectedImportCampaign(null);
    setOtherMessages([]);
    setSelectedImportMsgs([]);
    setImportFilterDateFrom(undefined);
    setImportFilterDateTo(undefined);
    const { data } = await supabase.from('group_campaigns').select('id, name, created_at')
      .neq('id', campaignId).order('created_at', { ascending: false }).limit(50);
    setOtherCampaigns(data || []);
  };

  const loadOtherCampaignMessages = async (otherCampaignId: string) => {
    setSelectedImportCampaign(otherCampaignId);
    setSelectedImportMsgs([]);
    // Rascunhos (e blocos sem horário) não entram na importação.
    const { data } = await fetchAllCampaignMessageRows(() =>
      supabase.from('group_campaign_scheduled_messages')
        .select('*').eq('campaign_id', otherCampaignId).neq('status', 'draft')
        .not('scheduled_at', 'is', null)
        .order('scheduled_at', { ascending: true })
        .order('id', { ascending: true }),
    );
    setOtherMessages((data || []) as ScheduledMessage[]);
    if (data && data.length > 0) {
      const first = new Date(data[0].scheduled_at);
      setImportScheduleDate(first);
      setImportScheduleTime(format(first, "HH:mm"));
    }
  };

  const importSelectedMessages = async () => {
    if (selectedImportMsgs.length === 0) { toast.error("Selecione mensagens"); return; }
    setIsImporting(true);
    try {
      const [hours, minutes] = importScheduleTime.split(':').map(Number);
      const baseDate = new Date(importScheduleDate);
      baseDate.setHours(hours, minutes, 0, 0);

      const msgsToImport = otherMessages.filter(m => selectedImportMsgs.includes(m.id));
      for (let i = 0; i < msgsToImport.length; i++) {
        const msg = msgsToImport[i];
        const scheduledAt = new Date(baseDate.getTime() + i * 5000);
        await supabase.from('group_campaign_scheduled_messages').insert({
          campaign_id: campaignId,
          message_type: msg.message_type,
          message_content: msg.message_content,
          media_url: msg.media_url,
          poll_options: msg.poll_options,
          scheduled_at: scheduledAt.toISOString(),
          send_speed: msg.send_speed || 'normal',
          status: 'pending',
          whatsapp_number_id: (campaign as any)?.whatsapp_number_id || selectedNumberId || null,
        } as any);
      }
      toast.success(`${msgsToImport.length} mensagem(ns) importada(s)!`);
      setShowImportMessages(false);
      fetchMessages();
    } catch { toast.error("Erro ao importar"); }
    finally { setIsImporting(false); }
  };

  const targetGroups: string[] = campaign?.target_groups || [];
  const groupCount = targetGroups.length;

  // Check campaign groups status
  const campaignGroups = allGroups.filter(g => targetGroups.includes(g.id));
  const allGroupsFull = campaignGroups.length > 0 && campaignGroups.every(g => g.participant_count >= (g.max_participants || 1024));
  const hasNearFullGroup = campaignGroups.some(g => (g.participant_count || 0) >= 950 && !(g.participant_count >= (g.max_participants || 1024)));
  const hasStandbyGroup = campaignGroups.some(g => (g.participant_count || 0) < 50);

  const getGroupStatusBadge = (g: any) => {
    const count = g.participant_count || 0;
    const isFull = count >= (g.max_participants || 1024);
    if (isFull) return <Badge variant="destructive" className="text-[10px] shrink-0">🔴 Cheio</Badge>;
    if (count >= 950) return <Badge className="text-[10px] bg-amber-500 hover:bg-amber-600 text-white shrink-0">⚠️ Quase cheio</Badge>;
    if (count < 50) return <Badge className="text-[10px] bg-blue-500 hover:bg-blue-600 text-white shrink-0">🔵 Standby</Badge>;
    return <Badge className="text-[10px] bg-emerald-500 hover:bg-emerald-600 text-white shrink-0">🟢 Disponível</Badge>;
  };

  const SAVED_CONTACTS_KEY = 'vip_group_saved_contacts';
  const [savedContacts, setSavedContacts] = useState<{ phone: string; name: string; short: string }[]>([]);
  const [newContactName, setNewContactName] = useState("");
  const [newContactPhone, setNewContactPhone] = useState("");

  const persistSavedContacts = async (list: { phone: string; name: string; short: string }[]) => {
    const { data: existing } = await supabase.from('app_settings').select('id').eq('key', SAVED_CONTACTS_KEY).maybeSingle();
    const res = existing
      ? await supabase.from('app_settings').update({ value: list as any }).eq('id', existing.id)
      : await supabase.from('app_settings').insert({ key: SAVED_CONTACTS_KEY, value: list as any });
    if (res.error) { toast.error("Não consegui salvar o contato"); return false; }
    setSavedContacts(list);
    return true;
  };

  const addSavedContact = async () => {
    let digits = newContactPhone.replace(/\D/g, '');
    if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
    if (digits.length < 12) { toast.error("Número inválido. Use DDD + número"); return; }
    const name = newContactName.trim() || digits;
    if (savedContacts.some(c => c.phone === digits)) { toast.info("Esse número já está salvo"); return; }
    const contact = { phone: digits, name, short: name };
    if (await persistSavedContacts([...savedContacts, contact])) {
      setNewContactName(""); setNewContactPhone("");
      setSelectedGroupContacts(prev => prev.some(c => c.phone === digits) ? prev : [...prev, contact]);
      toast.success("Contato salvo");
    }
  };

  const removeSavedContact = async (phone: string) => {
    await persistSavedContacts(savedContacts.filter(c => c.phone !== phone));
    setSelectedGroupContacts(prev => prev.filter(c => c.phone !== phone));
  };

  const loadZapiContacts = async () => {
    if (zapiContactsLoaded) return;
    setZapiContactsLoading(true);
    try {
      const { data: saved } = await supabase.from('app_settings').select('value').eq('key', SAVED_CONTACTS_KEY).maybeSingle();
      if (Array.isArray(saved?.value)) setSavedContacts(saved!.value as any);
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/zapi-get-contacts`, {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (data?.success && data.contacts) setZapiContacts(data.contacts);
      setZapiContactsLoaded(true);
    } catch { /* ignore */ }
    finally { setZapiContactsLoading(false); }
  };

  useEffect(() => {
    if (showCreateGroup && !zapiContactsLoaded) loadZapiContacts();
  }, [showCreateGroup]);

  const allPickerContacts = useMemo(() => {
    const seen = new Set(savedContacts.map(c => c.phone));
    return [...savedContacts, ...zapiContacts.filter(c => !seen.has(c.phone))];
  }, [savedContacts, zapiContacts]);

  const filteredZapiContacts = useMemo(() => {
    if (!contactSearchQuery.trim()) return allPickerContacts.slice(0, 50);
    const q = contactSearchQuery.toLowerCase();
    return allPickerContacts.filter(c => c.name.toLowerCase().includes(q) || c.short.toLowerCase().includes(q) || c.phone.includes(q)).slice(0, 50);
  }, [allPickerContacts, contactSearchQuery]);

  const toggleGroupContact = (contact: { phone: string; name: string; short: string }) => {
    setSelectedGroupContacts(prev => {
      const exists = prev.find(c => c.phone === contact.phone);
      if (exists) return prev.filter(c => c.phone !== contact.phone);
      return [...prev, contact];
    });
  };

  const createGroupForCampaign = async () => {
    if (!newGroupName.trim()) { toast.error("Nome do grupo obrigatório"); return; }
    if (selectedGroupContacts.length === 0) { toast.error("Selecione pelo menos 1 participante"); return; }
    setIsCreatingGroup(true);
    try {
      const phones = selectedGroupContacts.map(c => String(c.phone).replace(/\D/g, ''));
      if (!campaignNumberId) { toast.error("Selecione a instância da campanha antes de criar o grupo"); return; }
      const instInfo = await fetchInstanceInfo(campaignNumberId);
      if (!instInfo) { toast.error("Instância da campanha não encontrada"); return; }
      const provider = instInfo.provider || 'zapi';
      let result: any;
      let newGroupId: string | null = null;
      if (provider === 'uazapi') {
        const { data, error } = await supabase.functions.invoke('uazapi-groups', {
          body: { action: 'create', name: newGroupName.trim(), participants: phones, whatsapp_number_id: instInfo.id },
        });
        result = data || { success: false, error: error?.message };
        const d: any = data?.data || {};
        newGroupId = d?.group?.JID || d?.JID || d?.jid || d?.group?.jid || d?.id || null;
      } else if (provider === 'zapi') {
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/zapi-group-settings`, {
          method: 'POST',
          headers: await authHeaders(),
          body: JSON.stringify({ action: 'create', groupName: newGroupName.trim(), phones, whatsapp_number_id: instInfo.id }),
        });
        result = await res.json().catch(() => ({ success: false }));
        newGroupId = result.groupId || result.data?.phone || result.data?.groupId || null;
      } else {
        toast.error(`Criar grupo não é suportado para o provedor ${provider}`);
        return;
      }

      if (result?.success !== false && !result?.error && newGroupId) {
        const instKey = provider === 'zapi' ? (instInfo.zapi_instance_id || instInfo.id) : instInfo.id;
        const { data: newGroup } = await supabase.from('whatsapp_groups').insert({
          group_id: newGroupId,
          name: newGroupName.trim(),
          is_vip: true,
          is_active: true,
          instance_id: instKey,
          participant_count: selectedGroupContacts.length,
          max_participants: 1024,
        }).select().single();

        if (newGroup) {
          const updated = [...targetGroups, newGroup.id];
          await supabase.from('group_campaigns').update({ target_groups: updated, total_groups: updated.length }).eq('id', campaignId);
          setCampaign((prev: any) => prev ? { ...prev, target_groups: updated, total_groups: updated.length } : prev);
          fetchAllGroups();
        }
        toast.success(`Grupo "${newGroupName}" criado e adicionado à campanha!`);
        setShowCreateGroup(false);
        setNewGroupName("");
        setSelectedGroupContacts([]);
        setContactSearchQuery("");
      } else {
        const errMsg = result.data?.message || result.error || "Erro ao criar grupo";
        console.error("Create group response:", JSON.stringify(result));
        toast.error(errMsg);
      }
    } catch { toast.error("Erro ao criar grupo"); }
    finally { setIsCreatingGroup(false); }
  };

  const toggleGroupInCampaign = async (groupId: string) => {
    const current: string[] = campaign?.target_groups || [];
    const updated = current.includes(groupId)
      ? current.filter((id: string) => id !== groupId)
      : [...current, groupId];
    await supabase.from('group_campaigns').update({ target_groups: updated, total_groups: updated.length }).eq('id', campaignId);
    setCampaign((prev: any) => prev ? { ...prev, target_groups: updated, total_groups: updated.length } : prev);
  };

  // Deduplica grupos pelo NÚMERO do JID (dígitos), pois o mesmo grupo pode ter
  // sido salvo em formatos diferentes (-group / @g.us) ou instâncias diferentes.
  // Prioriza a linha já usada pela campanha (preserva o id dos disparos).
  const dedupedAllGroups = (() => {
    const byDigits = new Map<string, any>();
    for (const g of allGroups) {
      const digits = String(g.group_id || g.id || "").replace(/\D/g, "") || g.id;
      const existing = byDigits.get(digits);
      if (!existing) { byDigits.set(digits, g); continue; }
      const gInCampaign = targetGroups.includes(g.id);
      const exInCampaign = targetGroups.includes(existing.id);
      // mantém o referenciado pela campanha; senão o de maior contagem (mais recente)
      if (gInCampaign && !exInCampaign) byDigits.set(digits, g);
      else if (gInCampaign === exInCampaign && (g.participant_count || 0) > (existing.participant_count || 0)) byDigits.set(digits, g);
    }
    return Array.from(byDigits.values());
  })();

  // Mapeia os DÍGITOS do grupo -> nomes de OUTRAS campanhas que já o utilizam.
  // Usa dígitos do JID para casar mesmo quando o grupo está salvo em ids/instâncias diferentes.
  const groupDigitsToOtherCampaigns = useMemo(() => {
    // id (UUID) do whatsapp_groups -> dígitos do JID
    const idToDigits = new Map<string, string>();
    for (const g of allGroups) {
      const digits = String(g.group_id || g.id || "").replace(/\D/g, "") || g.id;
      idToDigits.set(g.id, digits);
    }
    const map = new Map<string, string[]>();
    for (const camp of otherCampaignGroups) {
      const ids: string[] = Array.isArray(camp.target_groups) ? camp.target_groups : [];
      for (const gid of ids) {
        const digits = idToDigits.get(gid);
        if (!digits) continue;
        const arr = map.get(digits) || [];
        if (!arr.includes(camp.name)) arr.push(camp.name);
        map.set(digits, arr);
      }
    }
    return map;
  }, [allGroups, otherCampaignGroups]);

  const getOtherCampaignsForGroup = (g: any): string[] => {
    const digits = String(g.group_id || g.id || "").replace(/\D/g, "") || g.id;
    return groupDigitsToOtherCampaigns.get(digits) || [];
  };

  const unavailableTargetGroups = allGroups.filter(g => targetGroups.includes(g.id) && !availableGroupIds.has(g.id));
  const filteredAllGroups = dedupedAllGroups.filter(g => availableGroupIds.has(g.id)).filter(g => {
    if (!groupSearch) return true;
    return g.name?.toLowerCase().includes(groupSearch.toLowerCase());
  });

  // Calendar helpers
  const monthStart = startOfMonth(calendarMonth);
  const monthEnd = endOfMonth(calendarMonth);
  const days = eachDayOfInterval({ start: monthStart, end: monthEnd });
  const startDayOfWeek = getDay(monthStart); // 0=Sun

  const getMessagesForDay = (day: Date) => messages.filter(m => m.status !== 'grouped' && m.scheduled_at && isSameDay(new Date(m.scheduled_at), day));

  if (showBulkSettings) {
    return <CampaignBulkSettings campaignId={campaignId} targetGroups={campaign?.target_groups || []} onBack={() => setShowBulkSettings(false)} />;
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button>
          <div className="flex-1">
            <h3 className="text-sm font-semibold">{campaign?.name || "Campanha"}</h3>
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Users className="h-3 w-3" /> {groupCount} grupos
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setShowBulkSettings(true)} className="gap-1">
            <Settings className="h-3.5 w-3.5" /> Configurar Grupos
          </Button>
          <Button size="sm" onClick={() => { setEditingMessage(null); setShowMessageForm(true); }} className="gap-1">
            <Plus className="h-3.5 w-3.5" /> Enviar Mensagem
          </Button>
        </div>
        <div className="flex items-center gap-2 pl-10">
          <span className="text-xs text-muted-foreground whitespace-nowrap">Instância fallback:</span>
          <WhatsAppNumberSelector
            className="w-56"
            allowedProviders={["zapi", "wasender", "uazapi"]}
            value={(campaign as any)?.whatsapp_number_id ?? undefined}
            autoSelect={false}
            disabled={!campaign}
            onValueChange={handleCampaignNumberChange}
          />
        </div>
      </div>

      <GroupSendRoutingPanel groupIds={targetGroups} fallback={(campaign as any)?.whatsapp_number_id || null} />
      <ScrollArea className="h-[calc(100vh-300px)]">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="grid w-full grid-cols-7">
            <TabsTrigger value="strategy" className="text-xs">Estratégia</TabsTrigger>
            <TabsTrigger value="overview" className="text-xs">Visão Geral</TabsTrigger>
            <TabsTrigger value="groups" className="text-xs">Grupos</TabsTrigger>
            <TabsTrigger value="messages" className="text-xs">Mensagens</TabsTrigger>
            <TabsTrigger value="calendar" className="text-xs">Calendário</TabsTrigger>
            <TabsTrigger value="variables" className="text-xs">Variáveis</TabsTrigger>
            <TabsTrigger value="links" className="text-xs">Links</TabsTrigger>
          </TabsList>

          {/* OVERVIEW / DASHBOARD TAB */}
          <TabsContent value="overview" className="space-y-4">
            <CampaignDashboard targetGroups={targetGroups} allGroups={allGroups} links={links} messages={messages} campaignId={campaignId} onRefreshGroups={fetchAllGroups} />
          </TabsContent>

          {/* STRATEGY TAB */}
          <TabsContent value="strategy" className="space-y-4">
            <VipStrategyPanel campaignId={campaignId} campaignName={campaign?.name} />
          </TabsContent>

          {/* GROUPS TAB */}
          <TabsContent value="groups" className="space-y-3">
            {allGroupsFull && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription className="flex items-center justify-between">
                  <span className="text-xs">Todos os grupos desta campanha estão cheios!</span>
                  <Button size="sm" variant="outline" className="gap-1 ml-2 shrink-0" onClick={() => setShowCreateGroup(true)}>
                    <Plus className="h-3.5 w-3.5" /> Criar Novo Grupo
                  </Button>
               </AlertDescription>
              </Alert>
            )}
            {hasNearFullGroup && hasStandbyGroup && (
              <Alert className="border-emerald-500/50 bg-emerald-500/10">
                <CheckCircle className="h-4 w-4 text-emerald-500" />
                <AlertDescription className="text-xs text-emerald-700 dark:text-emerald-400">
                  ✅ Grupo standby pronto para receber novos membros
                </AlertDescription>
              </Alert>
            )}
            {hasNearFullGroup && !hasStandbyGroup && !allGroupsFull && (
              <Alert className="border-amber-500/50 bg-amber-500/10">
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                <AlertDescription className="flex items-center justify-between">
                  <span className="text-xs text-amber-700 dark:text-amber-400">Grupo próximo do limite! Crie um grupo standby.</span>
                  <Button size="sm" variant="outline" className="gap-1 ml-2 shrink-0" onClick={() => setShowCreateGroup(true)}>
                    <Plus className="h-3.5 w-3.5" /> Criar Standby
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input placeholder="Buscar grupos..." value={groupSearch} onChange={e => setGroupSearch(e.target.value)} className="pl-9" />
              </div>
              <Button variant="outline" size="sm" className="gap-1 shrink-0" onClick={() => syncCampaignGroups(false)} disabled={isSyncingFromZapi || !campaignNumberId}>
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingFromZapi ? 'animate-spin' : ''}`} />
                Atualizar grupos
              </Button>
              <Button variant="outline" size="sm" className="gap-1 shrink-0" onClick={() => setShowCreateGroup(true)}>
                <Plus className="h-3.5 w-3.5" /> Criar Grupo
              </Button>
            </div>
            {!campaignNumberId && (
              <Alert><AlertTriangle className="h-4 w-4" /><AlertDescription className="text-xs">Selecione a instância da campanha para ver os grupos</AlertDescription></Alert>
            )}
            {campaignNumberId && groupsStale && (
              <Alert className="border-amber-500/50 bg-amber-500/10"><AlertTriangle className="h-4 w-4 text-amber-500" /><AlertDescription className="text-xs text-amber-700 dark:text-amber-400">Lista pode estar desatualizada — não consegui falar com a instância agora.</AlertDescription></Alert>
            )}
            <p className="text-xs text-muted-foreground">{groupCount} grupos selecionados</p>
            <div className="space-y-1.5 max-h-[400px] overflow-y-auto">
              {filteredAllGroups.map(g => {
                const inOtherCampaigns = getOtherCampaignsForGroup(g);
                return (
                <div key={g.id} className="flex items-center gap-2 p-2 rounded-lg border bg-card hover:bg-muted/50 transition-colors">
                  <Checkbox checked={targetGroups.includes(g.id)} onCheckedChange={() => toggleGroupInCampaign(g.id)} />
                  {g.photo_url ? (
                    <img src={g.photo_url} alt="" className="h-8 w-8 rounded-full object-cover" />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center">
                      <Users className="h-4 w-4 text-muted-foreground" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate">{g.name}</p>
                    <p className="text-[10px] text-muted-foreground">{g.participant_count}/{g.max_participants}</p>
                  </div>
                  {inOtherCampaigns.length > 0 && (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge variant="outline" className="text-[10px] shrink-0 border-amber-500/60 text-amber-600 dark:text-amber-400 gap-1 cursor-default">
                            <AlertTriangle className="h-3 w-3" />
                            Em {inOtherCampaigns.length} campanha{inOtherCampaigns.length > 1 ? 's' : ''}
                          </Badge>
                        </TooltipTrigger>
                        <TooltipContent>
                          <p className="text-xs max-w-[220px]">
                            Já usado em: {inOtherCampaigns.join(', ')}
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                  {targetGroups.includes(g.id) && getGroupStatusBadge(g)}
                </div>
                );
              })}
            </div>
            {unavailableTargetGroups.length > 0 && (
              <div className="space-y-1.5 pt-2">
                <p className="text-xs font-medium text-destructive flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" /> Grupos indisponíveis nesta instância ({unavailableTargetGroups.length})
                </p>
                {unavailableTargetGroups.map(g => (
                  <div key={g.id} className="flex items-center gap-2 p-2 rounded-lg border border-destructive/40 bg-destructive/5">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate">{g.name}</p>
                      <p className="text-[10px] text-muted-foreground">{g.is_active === false ? 'Grupo não existe mais no WhatsApp' : 'Pertence a outra instância'}</p>
                    </div>
                    <Badge variant="destructive" className="text-[10px] shrink-0">Indisponível</Badge>
                    <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" onClick={() => toggleGroupInCampaign(g.id)}>
                      Remover da campanha
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          {/* MESSAGES TAB */}
          <TabsContent value="messages" className="space-y-2">
            {(() => {
              // Rascunhos NÃO contam nos totais de agendadas/pendentes.
              const nonDraft = messages.filter(m => m.status !== 'draft' && m.status !== 'grouped');
              const drafts = messages.filter(m => m.status === 'draft');
              const batches = Array.from(new Set(drafts.map(d => d.draft_batch).filter(Boolean))) as string[];
              const campaignNumberId = (campaign as any)?.whatsapp_number_id || selectedNumberId || null;

              // Faixa dos próximos 14 dias: pendentes x rascunhos por dia.
              const today = new Date(); today.setHours(0, 0, 0, 0);
              const next14 = Array.from({ length: 14 }, (_, i) => {
                const d = new Date(today); d.setDate(d.getDate() + i);
                const key = format(d, 'yyyy-MM-dd');
                const dayMsgs = messages.filter(m => m.scheduled_at && format(new Date(m.scheduled_at), 'yyyy-MM-dd') === key);
                return {
                  key, date: d,
                  pending: dayMsgs.filter(m => m.status === 'pending').length,
                  draft: dayMsgs.filter(m => m.status === 'draft').length,
                };
              });

              const filtered = messages.filter(m => {
                if (m.status === 'grouped') return false; // blocos irmãos não aparecem soltos
                if (msgStatusFilter === 'draft' && m.status !== 'draft') return false;
                if (msgStatusFilter === 'pending' && m.status !== 'pending') return false;
                if (msgStatusFilter === 'sent' && m.status !== 'sent') return false;
                if (msgStatusFilter === 'cancelled' && m.status !== 'cancelled' && m.status !== 'failed') return false;
                if (msgBatchFilter !== 'all' && m.draft_batch !== msgBatchFilter) return false;
                if (msgDayFilter && (!m.scheduled_at || format(new Date(m.scheduled_at), 'yyyy-MM-dd') !== msgDayFilter)) return false;
                return true;
              });
              const visibleDrafts = filtered.filter(m => m.status === 'draft');

              // Resumo da aprovação em massa (validação local espelha approve_group_drafts).
              const previewRows = (approvePreview?.ids || []).map(id => {
                const msg = messages.find(m => m.id === id)!;
                const reason = validateDraftLocally(msg, groupBlocksOf(msg), campaignNumberId);
                const isPast = !reason && msg.scheduled_at && new Date(msg.scheduled_at).getTime() < Date.now();
                return { msg, reason, isPast: !!isPast };
              });
              const previewOk = previewRows.filter(r => !r.reason);
              const previewPast = previewOk.filter(r => r.isPast);
              const previewBlocked = previewRows.filter(r => r.reason);
              const approvableIds = previewOk.filter(r => !r.isPast || pastScheduleAck).map(r => r.msg.id);
              const siblingIsPast = (s: SyncSibling) => !!s.scheduled_at && new Date(s.scheduled_at).getTime() < Date.now();
              const pastSiblings = syncSiblings.filter(s => !s.reason && siblingChecked[s.id] && siblingIsPast(s) && approvableIds.includes(s.anchor_id));
              const approvableSiblingIds = syncSiblings
                .filter(s => !s.reason && siblingChecked[s.id] && approvableIds.includes(s.anchor_id) && (!siblingIsPast(s) || pastScheduleAck))
                .map(s => s.id);

              return (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      MENSAGENS ({nonDraft.length}){drafts.length > 0 && ` · ${drafts.length} rascunho(s)`}
                    </p>
                    <div className="flex gap-1 flex-wrap">
                      {([['all', 'Todos'], ['draft', 'Rascunhos'], ['pending', 'Pendentes'], ['sent', 'Enviadas'], ['cancelled', 'Canceladas']] as const).map(([v, label]) => (
                        <Button key={v} size="sm" variant={msgStatusFilter === v ? 'default' : 'outline'}
                          className="h-6 text-[10px] px-2"
                          onClick={() => { setMsgStatusFilter(v); if (v !== 'draft' && v !== 'all') setMsgBatchFilter('all'); }}>
                          {label}{v === 'draft' && drafts.length > 0 ? ` (${drafts.length})` : ''}
                        </Button>
                      ))}
                      {batches.length > 0 && (
                        <Select value={msgBatchFilter} onValueChange={setMsgBatchFilter}>
                          <SelectTrigger className="h-6 text-[10px] w-[150px]"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">Todos os lotes</SelectItem>
                            {batches.map(b => <SelectItem key={b} value={b}>📦 {b}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </div>

                  {/* Faixa dos próximos 14 dias */}
                  <div className="grid grid-cols-7 sm:grid-cols-14 gap-1" style={{ gridTemplateColumns: 'repeat(14, minmax(0, 1fr))' }}>
                    {next14.map(day => {
                      const total = day.pending + day.draft;
                      const isHeavy = total > 2;
                      const isSelected = msgDayFilter === day.key;
                      return (
                        <button key={day.key}
                          onClick={() => setMsgDayFilter(isSelected ? null : day.key)}
                          className={cn(
                            "rounded border p-1 text-center transition-colors",
                            isHeavy ? "bg-amber-500/15 border-amber-500/40" : "bg-muted/30",
                            isSelected && "ring-2 ring-primary border-primary"
                          )}>
                          <p className="text-[9px] font-medium">{format(day.date, 'dd/MM')}</p>
                          <p className="text-[9px] text-muted-foreground">{format(day.date, 'EEE', { locale: ptBR })}</p>
                          <p className="text-[10px] font-semibold">{day.pending > 0 ? day.pending : '—'}</p>
                          {day.draft > 0 && <p className="text-[9px] text-amber-600 font-medium">✏️ {day.draft}</p>}
                        </button>
                      );
                    })}
                  </div>
                  {msgDayFilter && (
                    <Button variant="ghost" size="sm" className="h-6 text-[10px]" onClick={() => setMsgDayFilter(null)}>
                      Limpar filtro de dia
                    </Button>
                  )}

                  <GroupDispatchErrorsPanel campaignId={campaignId} refreshKey={dispatchRefreshKey} />

                  {/* Barra de ações dos rascunhos selecionados */}
                  {(selectedDraftIds.length > 0 || visibleDrafts.length > 0) && (
                    <div className="flex items-center gap-2 flex-wrap rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
                      <Button size="sm" variant="outline" className="h-7 text-xs"
                        onClick={() => setSelectedDraftIds(visibleDrafts.map(d => d.id))}>
                        Selecionar todos os rascunhos do filtro ({visibleDrafts.length})
                      </Button>
                      {selectedDraftIds.length > 0 && (<>
                      <p className="text-xs font-medium">{selectedDraftIds.length} rascunho(s) selecionado(s)</p>
                      <Button size="sm" className="h-7 text-xs gap-1"
                        onClick={() => { setPastScheduleAck(false); setApprovePreview({ ids: selectedDraftIds }); }}>
                        <CheckCircle className="h-3 w-3" /> Aprovar selecionados ({selectedDraftIds.length})
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive"
                        onClick={async () => {
                          const toDelete = messages.filter(m => selectedDraftIds.includes(m.id));
                          for (const m of toDelete) await deleteDraftGroup(m);
                          setSelectedDraftIds([]);
                        }}>
                        Excluir selecionados
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setSelectedDraftIds([])}>
                        Limpar
                      </Button>
                      </>)}
                    </div>
                  )}

                  {filtered.length === 0 ? (
                    <Card><CardContent className="py-8 text-center">
                      <Send className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                      <p className="text-xs text-muted-foreground">
                        {messages.length === 0 ? 'Nenhuma mensagem agendada' : 'Nenhuma mensagem neste filtro'}
                      </p>
                    </CardContent></Card>
                  ) : (
                    <div className="space-y-2">
                      {filtered.map(msg => {
                        const isDraft = msg.status === 'draft';
                        const siblings = isDraft ? groupBlocksOf(msg) : [];
                        const missingMedia = isDraft && siblings.some(b => ['image', 'video', 'audio', 'document'].includes(b.message_type) && !b.media_url);
                        return (
                          <Card key={msg.id} className={cn(isDraft && "border-amber-500/40")}>
                            <CardContent className="p-3">
                              <div className="flex items-start justify-between gap-2">
                                {isDraft && (
                                  <Checkbox className="mt-1 shrink-0"
                                    checked={selectedDraftIds.includes(msg.id)}
                                    onCheckedChange={v => setSelectedDraftIds(prev => v ? [...prev, msg.id] : prev.filter(x => x !== msg.id))} />
                                )}
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                                    {STATUS_ICONS[msg.status]}
                                    <span className="text-xs font-medium">{TYPE_LABELS[msg.message_type] || msg.message_type}</span>
                                    <Badge variant="outline" className="text-[10px]">
                                      {msg.scheduled_at ? format(new Date(msg.scheduled_at), "dd/MM HH:mm", { locale: ptBR }) : 'sem horário'}
                                    </Badge>
                                    {isDraft && <Badge className="text-[10px] bg-amber-500/20 text-amber-700 border-amber-500/40">Rascunho</Badge>}
                                    {isDraft && msg.created_by === 'claude' && <Badge variant="secondary" className="text-[10px]">Claude</Badge>}
                                    {isDraft && msg.draft_batch && <Badge variant="outline" className="text-[10px]">📦 {msg.draft_batch}</Badge>}
                                    {siblings.length > 1 && <Badge variant="outline" className="text-[10px]">{siblings.length} blocos</Badge>}
                                    {msg.status === 'sent' && (
                                      <span className="text-[10px] text-muted-foreground">
                                        ✅ {msg.sent_count} {msg.failed_count > 0 && `· ❌ ${msg.failed_count}`}
                                      </span>
                                    )}
                                  </div>
                                  {!isDraft && <GroupMessageSendHistory messageId={msg.id} />}
                                  {missingMedia && (
                                    <p className="text-[11px] font-semibold text-amber-600 mb-1">⚠️ Falta subir mídia</p>
                                  )}
                                  {isDraft && msg.media_brief && (
                                    <p className="text-[10px] text-muted-foreground mb-1">🖼️ Mídia: {msg.media_brief}</p>
                                  )}
                                  {isDraft && msg.draft_notes && (
                                    <p className="text-[10px] text-muted-foreground mb-1">📝 {msg.draft_notes}</p>
                                  )}
                                  <ScrollArea className="max-h-[200px]">
                                    {msg.media_url && ['image'].includes(msg.message_type) && (
                                      <img src={msg.media_url} alt="" className="max-h-40 rounded-md mt-1 mb-1 object-contain" />
                                    )}
                                    {msg.media_url && msg.message_type === 'video' && (
                                      <video src={msg.media_url} controls className="max-h-40 rounded-md mt-1 mb-1" />
                                    )}
                                    {msg.media_url && msg.message_type === 'audio' && (
                                      <audio src={msg.media_url} controls className="mt-1 mb-1 w-full h-8" />
                                    )}
                                    {msg.media_url && msg.message_type === 'document' && (
                                      <a href={msg.media_url} target="_blank" rel="noopener noreferrer" className="text-[10px] text-blue-500 underline mt-0.5 block">
                                        📄 {msg.media_url.split('/').pop()}
                                      </a>
                                    )}
                                    {msg.message_content && (
                                      <p className="text-xs text-muted-foreground whitespace-pre-wrap">{msg.message_content}</p>
                                    )}
                                    {msg.poll_options && Array.isArray(msg.poll_options) && (
                                      <div className="mt-1 space-y-0.5">
                                        {msg.poll_options.map((opt: string, i: number) => (
                                          <p key={i} className="text-[10px] text-muted-foreground">• {opt}</p>
                                        ))}
                                      </div>
                                    )}
                                    {isDraft && siblings.length > 1 && (
                                      <div className="mt-1 space-y-0.5 border-t pt-1">
                                        {siblings.slice(1).map(b => (
                                          <p key={b.id} className="text-[10px] text-muted-foreground">
                                            ↳ {TYPE_LABELS[b.message_type] || b.message_type}
                                            {['image', 'video', 'audio', 'document'].includes(b.message_type) && !b.media_url && ' ⚠️ sem mídia'}
                                            {b.message_content ? ` · ${b.message_content.slice(0, 60)}` : ''}
                                            {b.media_brief ? ` · 🖼️ ${b.media_brief}` : ''}
                                          </p>
                                        ))}
                                      </div>
                                    )}
                                  </ScrollArea>
                                </div>
                                <div className="flex gap-1 shrink-0">
                                  {isDraft && (
                                    <>
                                      <Button variant="outline" size="sm" className="h-7 text-[10px] gap-1"
                                        onClick={() => { setPastScheduleAck(false); setApprovePreview({ ids: [msg.id] }); }}>
                                        <CheckCircle className="h-3 w-3" /> Aprovar
                                      </Button>
                                      <Button variant="outline" size="icon" className="h-7 w-7" title="Editar rascunho"
                                        onClick={() => openEditGroup(msg)}>
                                        <Edit className="h-3 w-3" />
                                      </Button>
                                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Excluir rascunho"
                                        onClick={() => deleteDraftGroup(msg)}>
                                        <Trash2 className="h-3 w-3" />
                                      </Button>
                                    </>
                                  )}
                                  {msg.status === 'pending' && (
                                    <>
                                      <Button variant="outline" size="icon" className="h-7 w-7" title="Editar"
                                        onClick={() => msg.message_group_id ? openEditGroup(msg) : (setEditingGroup(null), setEditingMessage(msg), setShowMessageForm(true))}>
                                        <Edit className="h-3 w-3" />
                                      </Button>
                                      <Button variant="outline" size="icon" className="h-7 w-7" title="Voltar para rascunho"
                                        onClick={() => backToDraft(msg)}>
                                        <Clock className="h-3 w-3" />
                                      </Button>
                                      <Button variant="outline" size="icon" className="h-7 w-7"
                                        onClick={() => sendMessage(msg.id)} disabled={isSending === msg.id}>
                                        {isSending === msg.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                                      </Button>
                                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive"
                                        onClick={() => cancelMessage(msg.id)}>
                                        <XCircle className="h-3 w-3" />
                                      </Button>
                                    </>
                                  )}
                                  {msg.status === 'sent' && (
                                    <Button variant="outline" size="icon" className="h-7 w-7" title="Reenviar como nova"
                                      onClick={() => duplicateMessage(msg)}>
                                      <Copy className="h-3 w-3" />
                                    </Button>
                                  )}
                                  {(msg.status === 'cancelled' || msg.status === 'failed') && (
                                    <>
                                      <Button variant="outline" size="icon" className="h-7 w-7" title="Reagendar"
                                        onClick={() => duplicateMessage(msg)}>
                                        <Copy className="h-3 w-3" />
                                      </Button>
                                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive"
                                        onClick={() => deleteMessage(msg.id)}>
                                        <Trash2 className="h-3 w-3" />
                                      </Button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </CardContent>
                          </Card>
                        );
                      })}
                    </div>
                  )}

                  {/* Diálogo-resumo da aprovação em massa */}
                  <Dialog open={!!approvePreview} onOpenChange={o => !o && setApprovePreview(null)}>
                    <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
                      <DialogHeader><DialogTitle className="text-sm">Aprovar rascunhos</DialogTitle></DialogHeader>
                      <div className="space-y-3">
                        <p className="text-xs">
                          <strong>{previewOk.length}</strong> serão aprovadas e agendadas
                          {previewBlocked.length > 0 && <> · <strong className="text-destructive">{previewBlocked.length} bloqueada(s)</strong></>}
                        </p>
                        {siblingsLoading && <p className="text-[11px] text-muted-foreground">Procurando cópias em outras campanhas…</p>}
                        {previewOk.filter(r => syncSiblings.some(s => s.anchor_id === r.msg.id)).map(r => (
                          <div key={`sib-${r.msg.id}`} className="rounded-md border bg-muted/30 p-2 space-y-1">
                            <p className="text-[11px] font-medium">
                              {r.msg.scheduled_at ? format(new Date(r.msg.scheduled_at), 'dd/MM HH:mm') : 'sem horário'} · {TYPE_LABELS[r.msg.message_type] || r.msg.message_type} — esta mensagem também está em:
                            </p>
                            <p className="text-[10px] text-muted-foreground">Aprovar também nas outras campanhas:</p>
                            {syncSiblings.filter(s => s.anchor_id === r.msg.id).map(s => (
                              <div key={s.id} className="flex items-center gap-2 text-[11px] pl-1">
                                {s.reason ? <span className="text-destructive">❌</span> : (
                                  <Checkbox checked={!!siblingChecked[s.id]} onCheckedChange={v => setSiblingChecked(prev => ({ ...prev, [s.id]: !!v }))} />
                                )}
                                <span>{s.campaign_name || 'Campanha'} ({s.scheduled_at ? format(new Date(s.scheduled_at), 'dd/MM HH:mm') : 'sem horário'})</span>
                                {s.reason && <span className="text-destructive">{DRAFT_BLOCK_REASONS[s.reason] || s.reason}</span>}
                                {!s.reason && s.content_differs && <Badge variant="outline" className="text-[10px] border-amber-500/50 text-amber-600">conteúdo diferente</Badge>}
                                {!s.reason && siblingIsPast(s) && <span className="text-red-600">horário no passado</span>}
                              </div>
                            ))}
                          </div>
                        ))}
                        {previewBlocked.length > 0 && (
                          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 space-y-1">
                            {previewBlocked.map(r => (
                              <p key={r.msg.id} className="text-[11px]">
                                ❌ {r.msg.scheduled_at ? format(new Date(r.msg.scheduled_at), 'dd/MM HH:mm') : 'sem horário'} · {TYPE_LABELS[r.msg.message_type] || r.msg.message_type}: {DRAFT_BLOCK_REASONS[r.reason!] || r.reason}
                              </p>
                            ))}
                          </div>
                        )}
                        {(previewPast.length > 0 || pastSiblings.length > 0) && (
                          <div className="rounded-md border border-red-500/40 bg-red-500/10 p-2 space-y-2">
                            <p className="text-[11px] font-semibold text-red-600">
                              ⚠️ {previewPast.length + pastSiblings.length} mensagem(ns) com horário no passado serão ENVIADAS IMEDIATAMENTE após aprovar:
                            </p>
                            {previewPast.map(r => (
                              <p key={r.msg.id} className="text-[11px]">
                                • {format(new Date(r.msg.scheduled_at!), 'dd/MM HH:mm')} · {TYPE_LABELS[r.msg.message_type] || r.msg.message_type}
                              </p>
                            ))}
                            {pastSiblings.map(s => (
                              <p key={`past-${s.id}`} className="text-[11px]">
                                • {format(new Date(s.scheduled_at!), 'dd/MM HH:mm')} · {s.campaign_name || 'Campanha'}
                              </p>
                            ))}
                            <label className="flex items-center gap-2 text-[11px] font-medium">
                              <Checkbox checked={pastScheduleAck} onCheckedChange={v => setPastScheduleAck(!!v)} />
                              Entendi — incluir essas mensagens no envio imediato
                            </label>
                          </div>
                        )}
                      </div>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setApprovePreview(null)}>Cancelar</Button>
                        <Button onClick={() => approveDrafts(approvableIds, approvableSiblingIds)} disabled={isApproving || approvableIds.length === 0} className="gap-1">
                          {isApproving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}
                          Aprovar {approvableIds.length > 0 ? `(${approvableIds.length + approvableSiblingIds.length})` : ''}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </>
              );
            })()}
          </TabsContent>

          {/* CALENDAR TAB */}
          <TabsContent value="calendar" className="space-y-4">
            {/* Calendar grid */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setCalendarMonth(prev => new Date(prev.getFullYear(), prev.getMonth() - 1))}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <p className="text-sm font-medium">{format(calendarMonth, "MMMM yyyy", { locale: ptBR })}</p>
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setCalendarMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + 1))}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid grid-cols-7 gap-px text-center">
                {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map(d => (
                  <div key={d} className="text-[10px] font-medium text-muted-foreground py-1">{d}</div>
                ))}
                {Array.from({ length: startDayOfWeek }).map((_, i) => <div key={`empty-${i}`} />)}
                {days.map(day => {
                  const dayMsgs = getMessagesForDay(day);
                  const isSelected = calendarSelectedDay && isSameDay(day, calendarSelectedDay);
                  return (
                    <div key={day.toISOString()} 
                      onClick={() => setCalendarSelectedDay(prev => prev && isSameDay(prev, day) ? null : day)}
                      className={cn(
                        "min-h-[48px] p-1 border rounded text-[10px] cursor-pointer hover:bg-muted/50 transition-colors",
                        isSameDay(day, new Date()) && "bg-primary/10 border-primary/30",
                        isSelected && "ring-2 ring-primary border-primary"
                      )}>
                      <p className="font-medium">{day.getDate()}</p>
                      {dayMsgs.slice(0, 2).map(m => (
                        <div key={m.id} className={cn("rounded px-0.5 mt-0.5 truncate",
                          m.status === 'sent' ? 'bg-emerald-500/20' : m.status === 'pending' ? 'bg-amber-500/20' : 'bg-muted'
                        )}>
                          {m.scheduled_at ? format(new Date(m.scheduled_at), "HH:mm") : '--:--'}
                        </div>
                      ))}
                      {dayMsgs.length > 2 && <p className="text-muted-foreground">+{dayMsgs.length - 2}</p>}
                    </div>
                  );
                })}
              </div>
            </div>

            <Separator />

            {/* Action buttons */}
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-muted-foreground">
                {calendarSelectedDay 
                  ? `MENSAGENS DE ${format(calendarSelectedDay, "dd/MM/yyyy")}` 
                  : `TODAS AS MENSAGENS (${messages.filter(m => m.status !== 'draft' && m.status !== 'grouped').length})`}
              </p>
              <div className="flex gap-1.5">
                <Button variant="outline" size="sm" className="gap-1 text-xs" onClick={openImportDialog}>
                  <Copy className="h-3 w-3" /> Importar
                </Button>
                <Button size="sm" className="gap-1 text-xs" onClick={() => { setEditingMessage(null); setShowMessageForm(true); }}>
                  <Plus className="h-3 w-3" /> Nova
                </Button>
              </div>
            </div>

            {/* Message list below calendar */}
            {(() => {
              const displayMsgs = calendarSelectedDay 
                ? messages.filter(m => m.status !== 'grouped' && m.scheduled_at && isSameDay(new Date(m.scheduled_at), calendarSelectedDay))
                : messages.filter(m => m.status !== 'grouped' && m.scheduled_at);
              
              if (displayMsgs.length === 0) return (
                <Card><CardContent className="py-6 text-center">
                  <CalendarIcon className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                  <p className="text-xs text-muted-foreground">
                    {calendarSelectedDay ? "Nenhuma mensagem neste dia" : "Nenhuma mensagem agendada"}
                  </p>
                </CardContent></Card>
              );

              return (
                <div className="space-y-2">
                  {displayMsgs.map(msg => (
                    <Card key={msg.id} className="overflow-hidden">
                      <CardContent className="p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1 flex-wrap">
                              {STATUS_ICONS[msg.status]}
                              <span className="text-xs font-medium">{TYPE_LABELS[msg.message_type] || msg.message_type}</span>
                              <Badge variant="outline" className="text-[10px]">
                                {format(new Date(msg.scheduled_at), "dd/MM HH:mm", { locale: ptBR })}
                              </Badge>
                              {msg.status === 'sent' && (
                                <span className="text-[10px] text-muted-foreground">
                                  ✅ {msg.sent_count} {msg.failed_count > 0 && `· ❌ ${msg.failed_count}`}
                                </span>
                              )}
                            </div>
                            <GroupMessageSendHistory messageId={msg.id} />
                            <ScrollArea className="max-h-[250px]">
                              {msg.media_url && ['image'].includes(msg.message_type) && (
                                <img src={msg.media_url} alt="" className="max-h-40 rounded-md mt-1 mb-1 object-contain" />
                              )}
                              {msg.media_url && msg.message_type === 'video' && (
                                <video src={msg.media_url} controls className="max-h-40 rounded-md mt-1 mb-1" />
                              )}
                              {msg.media_url && msg.message_type === 'audio' && (
                                <audio src={msg.media_url} controls className="mt-1 mb-1 w-full h-8" />
                              )}
                              {msg.media_url && msg.message_type === 'document' && (
                                <a href={msg.media_url} target="_blank" rel="noopener noreferrer" className="text-[10px] text-blue-500 underline mt-0.5 block">
                                  📄 {msg.media_url.split('/').pop()}
                                </a>
                              )}
                              {msg.message_content && (
                                <p className="text-xs text-muted-foreground whitespace-pre-wrap">{msg.message_content}</p>
                              )}
                              {msg.poll_options && Array.isArray(msg.poll_options) && (
                                <div className="mt-1 space-y-0.5">
                                  {msg.poll_options.map((opt: string, i: number) => (
                                    <p key={i} className="text-[10px] text-muted-foreground">• {opt}</p>
                                  ))}
                                </div>
                              )}
                            </ScrollArea>
                          </div>
                          <div className="flex gap-1 shrink-0">
                            {msg.status === 'pending' && (
                              <>
                                <Button variant="outline" size="icon" className="h-7 w-7" title="Editar"
                                  onClick={() => { setEditingMessage(msg); setShowMessageForm(true); }}>
                                  <Edit className="h-3 w-3" />
                                </Button>
                                <Button variant="outline" size="icon" className="h-7 w-7" title="Enviar agora"
                                  onClick={() => sendMessage(msg.id)} disabled={isSending === msg.id}>
                                  {isSending === msg.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                                </Button>
                                <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Cancelar"
                                  onClick={() => cancelMessage(msg.id)}>
                                  <XCircle className="h-3 w-3" />
                                </Button>
                              </>
                            )}
                            {msg.status === 'sent' && (
                              <Button variant="outline" size="icon" className="h-7 w-7" title="Reenviar como nova"
                                onClick={() => duplicateMessage(msg)}>
                                <Copy className="h-3 w-3" />
                              </Button>
                            )}
                            {(msg.status === 'cancelled' || msg.status === 'failed') && (
                              <>
                                <Button variant="outline" size="icon" className="h-7 w-7" title="Reagendar"
                                  onClick={() => duplicateMessage(msg)}>
                                  <Copy className="h-3 w-3" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" title="Excluir"
                                  onClick={() => deleteMessage(msg.id)}>
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              );
            })()}
          </TabsContent>

          {/* VARIABLES TAB */}
          <TabsContent value="variables" className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground">VARIÁVEIS DA CAMPANHA</p>
            <p className="text-[10px] text-muted-foreground">
              Use <code className="bg-muted px-1 rounded">{`{{nome_variavel}}`}</code> nas mensagens. O valor é substituído na hora do envio.
            </p>
            {variables.map(v => (
              <div key={v.id} className="flex items-center gap-2">
                <Badge variant="outline" className="text-[10px] shrink-0">{`{{${v.variable_name}}}`}</Badge>
                <Input className="flex-1 h-8 text-xs" value={v.variable_value}
                  onChange={e => {
                    setVariables(prev => prev.map(x => x.id === v.id ? { ...x, variable_value: e.target.value } : x));
                  }}
                  onBlur={e => updateVariable(v.id, e.target.value)}
                  placeholder="Valor da variável..." />
                <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive shrink-0"
                  onClick={() => deleteVariable(v.id)}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            ))}
            <Separator />
            <div className="flex gap-2">
              <Input className="h-8 text-xs" placeholder="nome_variavel" value={newVarName} onChange={e => setNewVarName(e.target.value)} />
              <Input className="h-8 text-xs flex-1" placeholder="Valor" value={newVarValue} onChange={e => setNewVarValue(e.target.value)} />
              <Button size="sm" className="h-8" onClick={addVariable}><Plus className="h-3.5 w-3.5" /></Button>
            </div>
          </TabsContent>

          {/* LINKS TAB */}
          <TabsContent value="links" className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground">LINKS DE REDIRECIONAMENTO</p>
            <p className="text-[10px] text-muted-foreground -mt-2">
              Vários links podem apontar pro mesmo grupo (atribuição por origem). Cada link gera um QR Code.
            </p>
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input placeholder="slug-do-link" value={newSlug} onChange={e => setNewSlug(e.target.value)} className="flex-1" />
                <Button size="sm" onClick={createLink} disabled={isCreatingLink} className="gap-1">
                  {isCreatingLink ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LinkIcon className="h-3.5 w-3.5" />}
                  Criar
                </Button>
              </div>
              <Input placeholder="Origem/rótulo (opcional, ex: Instagram Bio)" value={newLinkLabel}
                onChange={e => setNewLinkLabel(e.target.value)} className="text-xs" />
              <div>
                <Label className="text-[10px] text-muted-foreground">Grupo de destino</Label>
                <Select value={newLinkGroup} onValueChange={setNewLinkGroup}>
                  <SelectTrigger className="h-8 text-xs mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">🔄 Automático (rotação por capacidade)</SelectItem>
                    {campaignGroups.map(g => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name} · {g.participant_count ?? 0}/{g.max_participants || 1024}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {links.map(link => (
              <Card key={link.id}>
                <CardContent className="p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate flex items-center gap-1.5">
                        /{link.slug}
                        {link.label && <Badge variant="secondary" className="text-[9px]">{link.label}</Badge>}
                        {link.forced_group_id && (
                          <Badge variant="outline" className="text-[9px] gap-0.5">
                            🔒 {campaignGroups.find(g => g.id === link.forced_group_id)?.name || "Fixo"}
                          </Badge>
                        )}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {link.click_count} cliques · {link.redirect_count} redirecionamentos
                        <TrackedLinkStats slug={link.slug} />
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1">
                        <Label className="text-[10px]">Deep Link</Label>
                        <Switch checked={link.is_deep_link} onCheckedChange={v => toggleDeepLink(link.id, v)} />
                      </div>
                      <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setQrLinkSlug(link.slug)} title="QR Code">
                        <QrCode className="h-3 w-3" />
                      </Button>
                      <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => copyLink(link.slug)}>
                        <Copy className="h-3 w-3" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => deleteLink(link.id)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Select value={link.forced_group_id || "auto"} onValueChange={v => setForcedGroup(link.id, v)}>
                      <SelectTrigger className="h-7 text-[11px] flex-1"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">🔄 Automático (rotação por capacidade)</SelectItem>
                        {campaignGroups.map(g => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name} · {g.participant_count ?? 0}/{g.max_participants || 1024}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {link.forced_group_id && (
                      <div className="flex items-center gap-1 shrink-0" title="Manter este grupo mesmo quando cheio (pode recusar entradas)">
                        <Label className="text-[10px]">Manter cheio</Label>
                        <Switch checked={link.forced_strict} onCheckedChange={v => toggleForcedStrict(link.id, v)} />
                      </div>
                    )}
                  </div>
                  {link.forced_group_id && !link.forced_strict && (
                    <p className="text-[9px] text-muted-foreground">
                      Se este grupo lotar, o link volta a rotacionar automaticamente entre os outros grupos da campanha.
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          {/* QR CODE DIALOG */}
          <Dialog open={!!qrLinkSlug} onOpenChange={o => !o && setQrLinkSlug(null)}>
            <DialogContent className="max-w-xs">
              <DialogHeader><DialogTitle className="text-sm">QR Code · /vip/{qrLinkSlug}</DialogTitle></DialogHeader>
              {qrLinkSlug && (
                <div className="flex flex-col items-center gap-3">
                  <div className="bg-white p-4 rounded-lg">
                    <QRCode id={`qr-campaign-${qrLinkSlug}`} value={`${window.location.origin}/vip/${qrLinkSlug}`} size={200} />
                  </div>
                  <p className="text-[11px] text-muted-foreground break-all text-center">
                    {window.location.origin}/vip/{qrLinkSlug}
                  </p>
                  <div className="grid grid-cols-2 gap-2 w-full">
                    <Button variant="outline" size="sm" className="gap-1" onClick={() => downloadQrPng(qrLinkSlug)}>
                      <Download className="h-3.5 w-3.5" /> PNG alta qualidade
                    </Button>
                    <Button variant="outline" size="sm" className="gap-1" onClick={() => downloadQrPdf(qrLinkSlug)}>
                      <Download className="h-3.5 w-3.5" /> PDF impressão
                    </Button>
                  </div>
                  <Button size="sm" className="w-full gap-1" onClick={() => copyLink(qrLinkSlug)}>
                    <Copy className="h-3.5 w-3.5" /> Copiar link
                  </Button>
                </div>
              )}

            </DialogContent>
          </Dialog>
        </Tabs>
      </ScrollArea>

      <ScheduledMessageForm
        open={showMessageForm}
        onOpenChange={open => { setShowMessageForm(open); if (!open) { setEditingMessage(null); setEditingGroup(null); } }}
        onSubmit={handleAddMessage}
        onSendNow={handleSendNow}
        onSaveDraft={handleSaveDraft}
        editingMessage={editingMessage}
        editingGroupMessages={editingGroup}
        onUpdate={handleUpdateMessage}
        onUpdateGroup={handleUpdateGroupMessage}
        campaignId={campaignId}
        targetGroups={targetGroups}
        fallbackNumberId={(campaign as any)?.whatsapp_number_id || null}
        otherCampaigns={otherCampaignGroups.map(c => ({ id: c.id, name: c.name }))}
        onScheduleToCampaign={handleScheduleToCampaign}
      />

      {/* CREATE GROUP DIALOG */}
      {/* Espelhamento de mídia em mensagens idênticas de outras campanhas */}
      <Dialog open={!!mirrorPrompt} onOpenChange={o => !o && setMirrorPrompt(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="text-sm">Aplicar a mesma mídia nas outras campanhas?</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Encontrei a mesma mensagem (texto idêntico) ainda não enviada em outra(s) campanha(s). Quer aplicar a mesma mídia lá também?
            </p>
            {mirrorPrompt && (
              <div className="space-y-1">
                {Object.entries(mirrorPrompt.updates.reduce<Record<string, number>>((acc, u) => { acc[u.campaign_id] = (acc[u.campaign_id] || 0) + 1; return acc; }, {})).map(([cid, count]) => (
                  <p key={cid} className="text-xs">• <strong>{mirrorPrompt.campaignNames[cid] || 'Campanha'}</strong>: {count} mensagem(ns)</p>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMirrorPrompt(null)}>Não, só nesta</Button>
            <Button onClick={applyMirror}>Aplicar nas outras</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCreateGroup} onOpenChange={setShowCreateGroup}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Criar Novo Grupo WhatsApp</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              O grupo será criado automaticamente no WhatsApp e adicionado a esta campanha como VIP. Você (número conectado) será o admin.
            </p>
            <Input placeholder="Nome do grupo (ex: VIP Banana #11)" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} />
            
            {/* Contact picker */}
            <div className="space-y-1.5">
              <Label className="text-xs font-medium flex items-center gap-1">
                <Users className="h-3.5 w-3.5" /> Participantes iniciais *
              </Label>

              {selectedGroupContacts.length > 0 && (
                <div className="flex flex-wrap gap-1 p-2 rounded-md border bg-muted/30">
                  {selectedGroupContacts.map(c => (
                    <Badge key={c.phone} variant="secondary" className="gap-1 text-xs pr-1">
                      {c.short || c.name}
                      <button onClick={() => toggleGroupContact(c)} className="ml-0.5 hover:text-destructive">
                        <XCircle className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}

              <div className="flex gap-1.5">
                <Input placeholder="Nome" value={newContactName} onChange={e => setNewContactName(e.target.value)} className="h-9 text-sm" />
                <Input placeholder="DDD + número" value={newContactPhone} onChange={e => setNewContactPhone(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addSavedContact(); }} className="h-9 text-sm" />
                <Button type="button" size="sm" variant="secondary" onClick={addSavedContact} className="h-9 shrink-0">Salvar contato</Button>
              </div>

              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar contato por nome ou número..."
                  value={contactSearchQuery}
                  onChange={(e) => setContactSearchQuery(e.target.value)}
                  className="pl-9"
                />
              </div>

              <ScrollArea className="h-[180px] rounded-md border">
                {zapiContactsLoading ? (
                  <div className="flex items-center justify-center h-full p-4">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    <span className="ml-2 text-sm text-muted-foreground">Carregando contatos...</span>
                  </div>
                ) : filteredZapiContacts.length === 0 ? (
                  <div className="flex items-center justify-center h-full p-4">
                    <span className="text-sm text-muted-foreground">
                      {contactSearchQuery ? "Nenhum contato encontrado" : "Nenhum contato salvo"}
                    </span>
                  </div>
                ) : (
                  <div className="p-1">
                    {filteredZapiContacts.map(c => {
                      const isSelected = selectedGroupContacts.some(sc => sc.phone === c.phone);
                      return (
                        <button
                          key={c.phone}
                          onClick={() => toggleGroupContact(c)}
                          className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between hover:bg-accent transition-colors ${
                            isSelected ? 'bg-primary/10 border border-primary/30' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="font-medium truncate">{c.short || c.name}</p>
                            <p className="text-xs text-muted-foreground">{c.phone}</p>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {isSelected && <Badge variant="default" className="text-[10px]">✓</Badge>}
                            {savedContacts.some(sc => sc.phone === c.phone) && (
                              <span role="button" title="Remover contato salvo" onClick={(e) => { e.stopPropagation(); removeSavedContact(c.phone); }} className="text-muted-foreground hover:text-destructive">
                                <XCircle className="h-3.5 w-3.5" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>

              <p className="text-[10px] text-muted-foreground">
                {allPickerContacts.length} contatos · {selectedGroupContacts.length} selecionado(s)
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCreateGroup(false)}>Cancelar</Button>
            <Button onClick={createGroupForCampaign} disabled={isCreatingGroup} className="gap-1">
              {isCreatingGroup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Criar Grupo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* IMPORT MESSAGES DIALOG */}
      <Dialog open={showImportMessages} onOpenChange={setShowImportMessages}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Importar Mensagens de Outra Campanha</DialogTitle></DialogHeader>
          <div className="space-y-4">
            {/* Campaign selector */}
            <div>
              <Label className="text-xs font-medium">Selecione a campanha</Label>
              <Select value={selectedImportCampaign || ''} onValueChange={loadOtherCampaignMessages}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Escolha uma campanha..." /></SelectTrigger>
                <SelectContent>
                  {otherCampaigns.map(c => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({format(new Date(c.created_at), "dd/MM/yy")})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Messages from selected campaign */}
            {selectedImportCampaign && (
              <>
                {/* Date filter */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">Filtrar por data</Label>
                  <div className="flex gap-2 items-center">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="text-xs gap-1">
                          <CalendarIcon className="h-3 w-3" />
                          {importFilterDateFrom ? format(importFilterDateFrom, "dd/MM/yy") : "De"}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={importFilterDateFrom} onSelect={d => setImportFilterDateFrom(d || undefined)} />
                      </PopoverContent>
                    </Popover>
                    <span className="text-xs text-muted-foreground">até</span>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="text-xs gap-1">
                          <CalendarIcon className="h-3 w-3" />
                          {importFilterDateTo ? format(importFilterDateTo, "dd/MM/yy") : "Até"}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={importFilterDateTo} onSelect={d => setImportFilterDateTo(d || undefined)} />
                      </PopoverContent>
                    </Popover>
                    {(importFilterDateFrom || importFilterDateTo) && (
                      <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => { setImportFilterDateFrom(undefined); setImportFilterDateTo(undefined); }}>
                        Limpar
                      </Button>
                    )}
                  </div>
                </div>

                {(() => {
                  const filteredImportMsgs = otherMessages.filter(m => {
                    const d = new Date(m.scheduled_at);
                    if (importFilterDateFrom && d < importFilterDateFrom) return false;
                    if (importFilterDateTo) {
                      const end = new Date(importFilterDateTo);
                      end.setHours(23, 59, 59, 999);
                      if (d > end) return false;
                    }
                    return true;
                  });

                  return (
                    <>
                      <div className="flex items-center justify-between">
                        <p className="text-xs text-muted-foreground">{filteredImportMsgs.length} mensagens{(importFilterDateFrom || importFilterDateTo) ? ' (filtradas)' : ''}</p>
                        <Button variant="ghost" size="sm" className="text-xs" onClick={() => {
                          setSelectedImportMsgs(prev => prev.length === filteredImportMsgs.length ? [] : filteredImportMsgs.map(m => m.id));
                        }}>
                          {selectedImportMsgs.length === filteredImportMsgs.length && filteredImportMsgs.length > 0 ? "Desmarcar todas" : "Selecionar todas"}
                        </Button>
                      </div>
                      <ScrollArea className="h-[250px] rounded-md border">
                        <div className="p-2 space-y-1.5">
                          {filteredImportMsgs.map(msg => (
                            <div key={msg.id} 
                              onClick={() => setSelectedImportMsgs(prev => prev.includes(msg.id) ? prev.filter(x => x !== msg.id) : [...prev, msg.id])}
                              className={cn(
                                "flex items-start gap-2 p-2 rounded-md border cursor-pointer hover:bg-muted/50 transition-colors",
                                selectedImportMsgs.includes(msg.id) && "bg-primary/10 border-primary/30"
                              )}>
                              <Checkbox checked={selectedImportMsgs.includes(msg.id)} className="mt-0.5" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5 mb-0.5">
                                  <span className="text-xs font-medium">{TYPE_LABELS[msg.message_type] || msg.message_type}</span>
                                  <Badge variant="outline" className="text-[10px]">
                                    {format(new Date(msg.scheduled_at), "dd/MM HH:mm")}
                                  </Badge>
                                </div>
                                {msg.media_url && ['image'].includes(msg.message_type) && (
                                  <img src={msg.media_url} alt="" className="max-h-20 rounded mt-1 mb-1 object-contain" />
                                )}
                                {msg.message_content && (
                                  <p className="text-[11px] text-muted-foreground whitespace-pre-wrap">{msg.message_content}</p>
                                )}
                                {msg.media_url && !['image'].includes(msg.message_type) && <p className="text-[10px] text-blue-500 truncate">📎 mídia</p>}
                                {msg.poll_options && Array.isArray(msg.poll_options) && (
                                  <div className="mt-0.5">
                                    {msg.poll_options.map((opt: string, i: number) => (
                                      <p key={i} className="text-[10px] text-muted-foreground">• {opt}</p>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </ScrollArea>
                    </>
                  );
                })()}

                <Separator />

                {/* Schedule config */}
                <div className="space-y-2">
                  <p className="text-xs font-medium">Agendar para:</p>
                  <div className="flex gap-2">
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="flex-1 justify-start text-xs gap-1">
                          <CalendarIcon className="h-3.5 w-3.5" />
                          {format(importScheduleDate, "dd/MM/yyyy")}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={importScheduleDate}
                          onSelect={d => d && setImportScheduleDate(d)} />
                      </PopoverContent>
                    </Popover>
                    <Input type="time" value={importScheduleTime} onChange={e => setImportScheduleTime(e.target.value)} className="w-[120px]" />
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    As mensagens serão importadas com 5s de intervalo a partir deste horário.
                  </p>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowImportMessages(false)}>Cancelar</Button>
            <Button onClick={importSelectedMessages} disabled={isImporting || selectedImportMsgs.length === 0} className="gap-1">
              {isImporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Importar {selectedImportMsgs.length > 0 ? `(${selectedImportMsgs.length})` : ''}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
