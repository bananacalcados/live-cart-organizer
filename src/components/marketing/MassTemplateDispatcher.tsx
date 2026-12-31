import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Send, Search, Users, Filter, Loader2, CheckCircle, TestTube,
  ChevronDown, ChevronUp, Phone, MapPin, Crown, FileSpreadsheet,
  AlertTriangle, Eye, Zap, RefreshCw, Image, Paperclip, Store,
  Calendar, ShoppingBag, Bookmark, Trash2, Save, X, Clock, Ban, Pencil
} from "lucide-react";
import { DispatchHistoryList, DuplicateDispatchData } from "./DispatchHistoryList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Accordion, AccordionContent, AccordionItem, AccordionTrigger,
} from "@/components/ui/accordion";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { ImageCropDialog } from "@/components/ImageCropDialog";
import { SavedAudiencePicker } from "@/components/marketing/SavedAudiencePicker";
import { SaveAudienceDialog } from "@/components/marketing/SaveAudienceDialog";
import type { AudienceFilter } from "@/components/pos/audience/AudienceFilterBuilder";
import { TouchLimitsReference } from "@/components/marketing/TouchLimitsReference";
import { CampaignExclusionFilter } from "@/components/marketing/CampaignExclusionFilter";
import { TemplateCategoryBadge } from "@/components/marketing/TemplateCategoryBadge";
import { TemplateGateConfirmDialog } from "@/components/marketing/TemplateGateConfirmDialog";
import { TemplateGateAlerts } from "@/components/marketing/TemplateGateAlerts";
import { categoryInfo, setMarketingAuthorization } from "@/lib/marketing/templateGate";

/**
 * Extrai o DDD (2 dígitos) de um telefone em qualquer formato.
 * Considera o prefixo 55 (DDI Brasil) quando presente.
 */
function extractDdd(phone?: string | null): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('55') && digits.length >= 12) return digits.slice(2, 4);
  if (digits.length >= 10) return digits.slice(0, 2);
  return null;
}

/**
 * Chave de deduplicação por pessoa: DDD (2 díg.) + sufixo de 8 díg.
 * Normaliza variações de formato (com/sem 9º dígito, com/sem 55) mantendo
 * DDDs distintos separados (mesmo sufixo em DDDs diferentes = pessoas diferentes).
 * Se não for possível extrair o DDD, cai no número completo (não colapsa por engano).
 */
function dedupKey(phone?: string | null): string {
  const digits = (phone || '').replace(/\D/g, '');
  const ddd = extractDdd(digits);
  const suffix = digits.slice(-8);
  return ddd ? `${ddd}${suffix}` : digits;
}

/**
 * Determina a região efetiva (loja física x online) de um cliente CRM.
 *
 * Regras:
 *  - region_type === 'local'  → loja física (dado explícito).
 *  - region_type === 'online' → online (dado explícito, minúsculo).
 *  - Qualquer outro valor ('Online' maiúsculo = indefinido pela view, null, etc.)
 *    → região desconhecida: decide pelo DDD. DDD 33 (Gov. Valadares) = loja física;
 *      qualquer outro DDD = online (mora fora, improvável frequentar a loja).
 */
function effectiveRegion(regionType?: string | null, phone?: string | null, ddd?: string | null): 'local' | 'online' {
  if (regionType === 'local') return 'local';
  if (regionType === 'online') return 'online';
  const effectiveDdd = ddd || extractDdd(phone);
  return effectiveDdd === '33' ? 'local' : 'online';
}

interface MetaTemplate {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  components: Array<{
    type: string;
    text?: string;
    format?: string;
    buttons?: Array<{ type: string; text: string; url?: string; phone_number?: string }>;
    // Carousel support
    cards?: Array<{
      components: Array<{
        type: string;
        text?: string;
        format?: string;
        buttons?: Array<{ type: string; text: string; url?: string; phone_number?: string }>;
      }>;
    }>;
  }>;
}

interface Recipient {
  phone: string;
  name: string;
  firstName: string;
  lastName: string;
  source: 'crm' | 'lead' | 'ravena' | 'orphan';
  segment?: string;
  city?: string;
  state?: string;
  email?: string;
  unified_id?: string | null;
  cashback?: { total: number; minPurchase: number; expiresAt: string | null; code: string | null };
}

type TipoComunicacao = '' | 'convite_live' | 'oferta' | 'reativacao' | 'lancamento' | 'pesquisa';

const TIPO_COMUNICACAO_OPTIONS: Array<{ value: Exclude<TipoComunicacao,''>; label: string }> = [
  { value: 'convite_live', label: 'Convite Live' },
  { value: 'oferta', label: 'Oferta' },
  { value: 'reativacao', label: 'Reativação' },
  { value: 'lancamento', label: 'Lançamento' },
  { value: 'pesquisa', label: 'Pesquisa' },
];

// Dynamic variable options that pull from recipient data
const DYNAMIC_VARIABLE_OPTIONS = [
  { value: '__static__', label: '✏️ Texto fixo' },
  { value: '__composed__', label: '🧩 Texto livre + variáveis' },
  { value: '__external__', label: '🔗 Campo externo (preencher ao disparar)' },
  { value: '__first_name__', label: '👤 Primeiro Nome' },
  { value: '__full_name__', label: '👤 Nome Completo' },
  { value: '__phone__', label: '📱 Telefone' },
  { value: '__city__', label: '🏙️ Cidade' },
  { value: '__state__', label: '📍 Estado' },
  { value: '__segment__', label: '🏷️ Segmento RFM' },
  { value: '__email__', label: '📧 Email' },
  { value: '__cashback_value__', label: '💰 Cashback disponível' },
  { value: '__cashback_expiry__', label: '📅 Validade do cashback' },
  { value: '__cashback_min__', label: '🛒 Compra mínima do cashback' },
  { value: '__cashback_code__', label: '🎟️ Código do cashback' },
  { value: '__cashback_days__', label: '⏳ Dias p/ expirar o cashback' },
];

// Marcadores aceitos no modo "Texto livre + variáveis"
const COMPOSE_TOKENS = [
  { token: '{{primeiro_nome}}', label: 'Primeiro nome', mode: '__first_name__' },
  { token: '{{nome_completo}}', label: 'Nome completo', mode: '__full_name__' },
  { token: '{{telefone}}', label: 'Telefone', mode: '__phone__' },
  { token: '{{cidade}}', label: 'Cidade', mode: '__city__' },
  { token: '{{estado}}', label: 'Estado', mode: '__state__' },
  { token: '{{segmento}}', label: 'Segmento RFM', mode: '__segment__' },
  { token: '{{email}}', label: 'Email', mode: '__email__' },
  { token: '{{cashback_valor}}', label: 'Cashback disponível', mode: '__cashback_value__' },
  { token: '{{cashback_validade}}', label: 'Validade do cashback', mode: '__cashback_expiry__' },
  { token: '{{cashback_minimo}}', label: 'Compra mínima', mode: '__cashback_min__' },
  { token: '{{cashback_codigo}}', label: 'Código do cashback', mode: '__cashback_code__' },
  { token: '{{cashback_dias}}', label: 'Dias p/ expirar', mode: '__cashback_days__' },
];

const brl = (n: number) => `R$ ${(Number(n) || 0).toFixed(2).replace('.', ',')}`;

function resolveVariableForRecipient(varConfig: { mode: string; staticValue: string }, recipient: Recipient): string {
  const cb = recipient.cashback;
  switch (varConfig.mode) {
    case '__first_name__': return recipient.firstName || recipient.name.split(' ')[0] || 'Cliente';
    case '__full_name__': return recipient.name || 'Cliente';
    case '__phone__': return recipient.phone || '';
    case '__city__': return recipient.city || 'N/A';
    case '__state__': return recipient.state || 'N/A';
    case '__segment__': return recipient.segment || 'N/A';
    case '__email__': return recipient.email || 'N/A';
    case '__cashback_value__': return brl(cb?.total || 0);
    case '__cashback_expiry__': return cb?.expiresAt ? new Date(cb.expiresAt).toLocaleDateString('pt-BR') : '-';
    case '__cashback_min__': return brl(cb?.minPurchase || 0);
    case '__cashback_code__': return cb?.code || '-';
    case '__cashback_days__': {
      if (!cb?.expiresAt) return '0 dias';
      const d = Math.max(0, Math.ceil((new Date(cb.expiresAt).getTime() - Date.now()) / 86400000));
      return `${d} ${d === 1 ? 'dia' : 'dias'}`;
    }
    case '__composed__': {
      let text = varConfig.staticValue || '';
      for (const t of COMPOSE_TOKENS) {
        if (text.includes(t.token)) text = text.split(t.token).join(resolveVariableForRecipient({ mode: t.mode, staticValue: '' }, recipient));
      }
      return text.trim() || 'Cliente';
    }
    default: return varConfig.staticValue || 'Cliente';
  }
}

function getPreviewLabel(mode: string, staticValue: string): string {
  const opt = DYNAMIC_VARIABLE_OPTIONS.find(o => o.value === mode);
  if (mode === '__static__') return staticValue || '{{?}}';
  if (mode === '__composed__') {
    let t = staticValue || '{{?}}';
    for (const tk of COMPOSE_TOKENS) t = t.split(tk.token).join(`[${tk.label}]`);
    return t;
  }
  if (mode === '__external__') return `[🔗 ${staticValue || 'Campo externo'}]`;
  return opt ? `[${opt.label}]` : staticValue || '{{?}}';
}

export function MassTemplateDispatcher() {
  const { numbers, selectedNumberId, fetchNumbers } = useWhatsAppNumberStore();
  const [selectedNumber, setSelectedNumber] = useState<string>("");
  const [templates, setTemplates] = useState<MetaTemplate[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<MetaTemplate | null>(null);
  const [variables, setVariables] = useState<Record<string, { mode: string; staticValue: string; externalValue?: string }>>({});

  // Audience
  const [audienceSource, setAudienceSource] = useState<'crm' | 'leads' | 'both' | 'ravena' | 'orphans'>('crm');
  const [crmCustomers, setCrmCustomers] = useState<any[]>([]);
  const [leads, setLeads] = useState<any[]>([]);
  const [ravenaCustomers, setRavenaCustomers] = useState<any[]>([]);
  const [orphanContacts, setOrphanContacts] = useState<any[]>([]);
  const [orphanGroupFilter, setOrphanGroupFilter] = useState<string>("all");
  const [orphanGroupNames, setOrphanGroupNames] = useState<string[]>([]);
  const [isLoadingAudience, setIsLoadingAudience] = useState(false);
  const [audienceLoaded, setAudienceLoaded] = useState(false);


  // CRM Filters (same as RFM tab)
  const [rfmFilter, setRfmFilter] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [dddFilter, setDddFilter] = useState<string>("all");
  const [regionFilter, setRegionFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [storeFilter, setStoreFilter] = useState<string>("all");
  const [sellerFilter, setSellerFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [ticketMin, setTicketMin] = useState("");
  const [ticketMax, setTicketMax] = useState("");
  const [ordersMin, setOrdersMin] = useState("");
  const [ordersMax, setOrdersMax] = useState("");
  const [topN, setTopN] = useState<string>("all");
  const [crmTagFilter, setCrmTagFilter] = useState<string>("all");
  const [crmUniqueTags, setCrmUniqueTags] = useState<string[]>([]);

  // Store/seller mapping
  const [customerStoreMap, setCustomerStoreMap] = useState<Map<string, { store_id: string; store_name: string; seller_id: string; seller_name: string }>>(new Map());
  const [storesList, setStoresList] = useState<{ id: string; name: string }[]>([]);
  const [sellersList, setSellersList] = useState<{ id: string; name: string }[]>([]);

  // Saved presets
  const [savedPresets, setSavedPresets] = useState<{ id: string; key: string; value: any }[]>([]);

  // Leads filters
  const [leadCampaignFilter, setLeadCampaignFilter] = useState<string>("all");
  const [leadCampaignTags, setLeadCampaignTags] = useState<string[]>([]);

  // Lead temperature (RFM/behavior) — include/exclude sets. Applies to CRM & Ravena
  // (records that carry `lead_temperature` in customers_unified). Pure lp_leads
  // rows don't have a temperature, so they pass through unaffected.
  const TEMPERATURES = ['muito_quente', 'quente', 'morno', 'frio', 'inerte'] as const;
  const [tempInclude, setTempInclude] = useState<Set<string>>(new Set());
  const [tempExclude, setTempExclude] = useState<Set<string>>(new Set());

  // VIP membership filter (based on whatsapp_group_members of groups flagged is_vip).
  //  - 'any'     → ignore VIP membership
  //  - 'exclude' → remove anyone already in any VIP group
  //  - 'only'    → keep only people already in any VIP group
  const [vipMembershipMode, setVipMembershipMode] = useState<'any' | 'exclude' | 'only'>('any');
  const [vipMemberSuffixes, setVipMemberSuffixes] = useState<Set<string>>(new Set());

  // Compradores de Live Shopping (pos_sales.sale_type = 'live', não canceladas).
  //  - 'any' ignora | 'only' mantém só compradores de Live | 'exclude' remove
  const [liveBuyerMode, setLiveBuyerMode] = useState<'any' | 'exclude' | 'only'>('any');
  const [liveBuyerSuffixes, setLiveBuyerSuffixes] = useState<Set<string>>(new Set());

  // Última compra (X dias) — filtro independente por recência da última compra.
  // mode: 'any' ignora | 'include' mantém apenas quem comprou há <= X dias
  //       | 'exclude' remove quem comprou há <= X dias (útil para não bater em quem acabou de comprar).
  // Só afeta registros com last_purchase_at (CRM/Ravena). Leads puros passam.
  const [lastPurchaseMode, setLastPurchaseMode] = useState<'any' | 'include' | 'exclude'>('any');
  const [lastPurchaseDays, setLastPurchaseDays] = useState<string>('30');

  // Saved audience (campanha_publicos) — filtro adicional final
  const [savedAudienceSuffixes, setSavedAudienceSuffixes] = useState<Set<string> | null>(null);
  const [campaignExcludeSuffixes, setCampaignExcludeSuffixes] = useState<Set<string> | null>(null);
  const [savedAudienceMeta, setSavedAudienceMeta] = useState<{ id: string; nome: string } | null>(null);
  // Quando o público salvo é modo phone_list (lista fixa criada pelo Estrategista),
  // usamos a lista bruta como fonte direta — bypass do baseRecipients (CRM/leads).
  const [phoneListRecipients, setPhoneListRecipients] = useState<Recipient[] | null>(null);

  const [saveAudienceOpen, setSaveAudienceOpen] = useState(false);


  // Selection
  const [selectAll, setSelectAll] = useState(false);
  const [selectedPhones, setSelectedPhones] = useState<Set<string>>(new Set());

  // Sending
  const [isSending, setIsSending] = useState(false);
  const [sendProgress, setSendProgress] = useState({ sent: 0, total: 0, failed: 0 });
  const [activeDispatchId, setActiveDispatchId] = useState<string | null>(null);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Tracks the highest sent/failed seen for the dispatch currently being polled so
  // the displayed progress can never visually regress (defense against any backend race).
  const progressGuardRef = useRef<{ id: string | null; sent: number; failed: number }>({ id: null, sent: 0, failed: 0 });
  // Re-entrancy guard: prevents a double-click / double-invoke from saving the
  // same scheduled dispatch twice (which previously duplicated recipients).
  const savingScheduledRef = useRef(false);
  const [testPhone, setTestPhone] = useState("");
  const [isTesting, setIsTesting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Conferência de categoria na Meta antes de disparar (a trava que vale é a do servidor).
  const [gateOpen, setGateOpen] = useState(false);
  const gateResultRef = useRef<{ category: string | null; authorizeMarketing: boolean } | null>(null);
  const [forceResend, setForceResend] = useState(false);
  const [trackClicks, setTrackClicks] = useState(true);
  // "Furar teto": libera quem foi barrado só por cota mensal / cooldown / classe×tipo.
  // Nunca libera opt-out (PARAR), banido, silêncio ou sem telefone.
  const [overrideQuota, setOverrideQuota] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const [scheduleMode, setScheduleMode] = useState<'none' | 'schedule' | 'paused'>('none');
  const [scheduledDate, setScheduledDate] = useState("");
  const [campaignName, setCampaignName] = useState("");
  // Motor de cotas: tipo_comunicacao é OBRIGATÓRIO, sem default pré-selecionado
  // (a decisão precisa ser consciente — matriz classe×tipo é editável em
  // dispatch_touch_limits, então quente/morno podem receber "reativacao" no
  // futuro por decisão de config, não por deploy).
  const [tipoComunicacao, setTipoComunicacao] = useState<TipoComunicacao>("");
  const [editDispatchId, setEditDispatchId] = useState<string | null>(null);
  // Editing a dispatch whose recipients are already stored: the audience is
  // read-only and saving never touches dispatch_recipients (tracking codes stay).
  const [lockedRecipientCount, setLockedRecipientCount] = useState<number | null>(null);
  // Split dispatch: divide the audience into N disjoint parts, each becoming its
  // own dispatch (same template/variables) so each part can fire at a different
  // time and prompt for its own external field value (e.g. a fresh live link).
  const [splitCount, setSplitCount] = useState("2");
  const [splitDialogOpen, setSplitDialogOpen] = useState(false);
  const [splitParts, setSplitParts] = useState<{ mode: 'schedule' | 'paused'; date: string }[]>([]);
  const [savingSplit, setSavingSplit] = useState(false);

  // Cooldown filter
  const [cooldownDays, setCooldownDays] = useState<string>("");
  const [cooldownExcludedPhones, setCooldownExcludedPhones] = useState<Set<string>>(new Set());
  const [cooldownRecentRecipients, setCooldownRecentRecipients] = useState<Array<{ phone: string; name: string; sentAt: string; campaign: string }>>([]);
  const [isLoadingCooldown, setIsLoadingCooldown] = useState(false);
  const [cooldownApplied, setCooldownApplied] = useState(false);

  // Check for active dispatches on mount (resume monitoring)
  useEffect(() => {
    const checkActiveDispatch = async () => {
      const { data } = await supabase
        .from('dispatch_history')
        .select('id, total_recipients, sent_count, failed_count, status')
        .eq('status', 'sending')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) {
        setActiveDispatchId(data.id);
        setIsSending(true);
        setSendProgress({ sent: data.sent_count || 0, total: data.total_recipients || 0, failed: data.failed_count || 0 });
        startPolling(data.id);
      }
    };
    checkActiveDispatch();
    return () => { if (pollingRef.current) clearInterval(pollingRef.current); };
  }, []);

  const startPolling = (dispatchId: string) => {
    if (pollingRef.current) clearInterval(pollingRef.current);
    // Reset the guard for this dispatch so a new run starts clean.
    progressGuardRef.current = { id: dispatchId, sent: 0, failed: 0 };
    pollingRef.current = setInterval(async () => {
      const { data: dispatch } = await supabase
        .from('dispatch_history')
        .select('status, total_recipients, sent_count, failed_count')
        .eq('id', dispatchId)
        .single();

      if (!dispatch) return;

      const rawSent = dispatch.sent_count || 0;
      const rawFailed = dispatch.failed_count || 0;

      // Monotonic guard: never let the displayed counts go backwards for this dispatch.
      const guard = progressGuardRef.current;
      if (guard.id !== dispatchId) {
        progressGuardRef.current = { id: dispatchId, sent: rawSent, failed: rawFailed };
      } else {
        guard.sent = Math.max(guard.sent, rawSent);
        guard.failed = Math.max(guard.failed, rawFailed);
      }
      const sent = progressGuardRef.current.sent;
      const failed = progressGuardRef.current.failed;
      const total = dispatch.total_recipients || sent + failed;

      setSendProgress({
        sent,
        total,
        failed,
      });

      if (dispatch.status === 'completed' || dispatch.status === 'cancelled' || dispatch.status === 'failed' || (total > 0 && sent + failed >= total)) {
        if (pollingRef.current) clearInterval(pollingRef.current);
        pollingRef.current = null;
        setIsSending(false);
        setActiveDispatchId(null);
        setHistoryKey(k => k + 1);
        if (dispatch.status === 'cancelled') toast.info("Disparo cancelado");
        else if (dispatch.status === 'failed') toast.error("Disparo falhou");
        else toast.success("✅ Disparo concluído em background!");
      }
    }, 4000);
  };

  useEffect(() => {
    if (numbers.length === 0) fetchNumbers();
  }, [numbers.length, fetchNumbers]);

  useEffect(() => {
    // Only auto-select if it's a Meta number (has phone_number_id)
    if (selectedNumberId && !selectedNumber) {
      const num = numbers.find(n => n.id === selectedNumberId);
      if (num && num.phone_number_id) {
        setSelectedNumber(selectedNumberId);
      } else {
        // Fallback to first Meta number
        const metaNum = numbers.find(n => !!n.phone_number_id);
        if (metaNum) setSelectedNumber(metaNum.id);
      }
    }
  }, [selectedNumberId, selectedNumber, numbers]);

  useEffect(() => {
    if (selectedNumber) fetchTemplates();
  }, [selectedNumber]);

  // Fetch store/seller mapping
  useEffect(() => {
    const fetchMapping = async () => {
      const [mapRes, storesRes, sellersRes] = await Promise.all([
        supabase.rpc('get_customer_store_seller_map' as any),
        supabase.from('pos_stores').select('id, name').eq('is_active', true).order('name'),
        supabase.from('pos_sellers').select('id, name').eq('is_active', true).order('name'),
      ]);
      if (mapRes.data) {
        const map = new Map<string, any>();
        for (const row of mapRes.data as any[]) {
          map.set(row.customer_phone, row);
        }
        setCustomerStoreMap(map);
      }
      setStoresList((storesRes.data || []) as any[]);
      setSellersList((sellersRes.data || []) as any[]);
    };
    fetchMapping();
  }, []);

  // Fetch saved presets
  useEffect(() => {
    const fetchPresets = async () => {
      const { data } = await supabase
        .from('app_settings')
        .select('id, key, value')
        .like('key', 'rfm_filter_preset_%')
        .order('created_at', { ascending: true });
      setSavedPresets((data || []) as any[]);
    };
    fetchPresets();
  }, []);

  const loadPreset = (preset: any) => {
    const f = preset.value?.filters || preset.value;
    if (f.rfmFilter) setRfmFilter(f.rfmFilter);
    if (f.regionFilter) setRegionFilter(f.regionFilter);
    if (f.dddFilter) setDddFilter(f.dddFilter);
    if (f.storeFilter) setStoreFilter(f.storeFilter);
    if (f.sellerFilter) setSellerFilter(f.sellerFilter);
    setDateFrom(f.dateFrom || "");
    setDateTo(f.dateTo || "");
    setTicketMin(f.ticketMin || "");
    setTicketMax(f.ticketMax || "");
    setOrdersMin(f.ordersMin || "");
    setOrdersMax(f.ordersMax || "");
    if (f.topN) setTopN(f.topN);
    setSelectAll(false);
    setSelectedPhones(new Set());
    toast.success(`Filtro "${(preset.value as any)?.name || 'Preset'}" aplicado`);
  };

  const clearAllFilters = () => {
    setRfmFilter("all"); setStateFilter("all"); setCityFilter("all");
    setDddFilter("all"); setRegionFilter("all"); setStoreFilter("all");
    setSellerFilter("all"); setDateFrom(""); setDateTo("");
    setTicketMin(""); setTicketMax(""); setOrdersMin("");
    setOrdersMax(""); setTopN("all"); setSearchQuery("");
    setSelectAll(false); setSelectedPhones(new Set());
    setCooldownDays(""); setCooldownExcludedPhones(new Set()); setCooldownRecentRecipients([]); setCooldownApplied(false);
  };

  // Apply cooldown filter: fetch phones that received dispatches in last X days
  const applyCooldownFilter = async () => {
    const days = parseInt(cooldownDays);
    if (!days || days <= 0) { toast.error("Informe um número de dias válido"); return; }
    setIsLoadingCooldown(true);
    try {
      const sinceDate = new Date();
      sinceDate.setDate(sinceDate.getDate() - days);
      const sinceISO = sinceDate.toISOString();

      // Get dispatches in the period (paginated + ordered — sem isso o
      // PostgREST corta em 1000 linhas silenciosamente e a ordem varia entre
      // execuções, causando contagens inconsistentes de "removidos").
      const dispatches: Array<{ id: string; campaign_name: string | null; template_name: string | null; started_at: string | null }> = [];
      {
        let dFrom = 0;
        const dPageSize = 1000;
        while (true) {
          const { data, error } = await supabase
            .from('dispatch_history')
            .select('id, campaign_name, template_name, started_at')
            .gte('created_at', sinceISO)
            .in('status', ['sending', 'completed'])
            .order('created_at', { ascending: false })
            .range(dFrom, dFrom + dPageSize - 1);
          if (error || !data || data.length === 0) break;
          dispatches.push(...data);
          if (data.length < dPageSize) break;
          dFrom += dPageSize;
        }
      }

      if (dispatches.length === 0) {
        setCooldownExcludedPhones(new Set());
        setCooldownRecentRecipients([]);
        setCooldownApplied(true);
        toast.info("Nenhum disparo encontrado no período");
        setIsLoadingCooldown(false);
        return;
      }

      // Use last 8 digits (suffix) for matching to catch same person with different DDDs
      const phoneSuffix = (p: string) => p.replace(/\D/g, '').slice(-8);
      const excludedSuffixes = new Set<string>();
      const excludedFullPhones = new Set<string>();
      const recentList: Array<{ phone: string; name: string; sentAt: string; campaign: string }> = [];

      for (const d of dispatches) {
        let from = 0;
        const pageSize = 1000;
        while (true) {
          const { data: recipients, error } = await supabase
            .from('dispatch_recipients')
            .select('phone, recipient_name, created_at')
            .eq('dispatch_id', d.id)
            .in('status', ['sent', 'delivered', 'read'])
            .order('created_at', { ascending: true })
            .range(from, from + pageSize - 1);
          if (error || !recipients || recipients.length === 0) break;
          for (const r of recipients) {
            const phone = r.phone?.replace(/\D/g, '');
            if (phone) {
              const suffix = phoneSuffix(phone);
              excludedSuffixes.add(suffix);
              excludedFullPhones.add(phone);
              recentList.push({
                phone,
                name: r.recipient_name || phone,
                sentAt: r.created_at || d.started_at || '',
                campaign: d.campaign_name || d.template_name || 'Sem nome',
              });
            }
          }
          if (recipients.length < pageSize) break;
          from += pageSize;
        }
      }

      setCooldownExcludedPhones(excludedSuffixes);
      setCooldownRecentRecipients(recentList);
      setCooldownApplied(true);
      setSelectAll(false);
      setSelectedPhones(new Set());
      toast.success(`🔍 ${excludedSuffixes.size} números receberam disparos nos últimos ${days} dias`);
    } catch (err) {
      console.error('Cooldown filter error:', err);
      toast.error("Erro ao aplicar filtro de cooldown");
    } finally {
      setIsLoadingCooldown(false);
    }
  };

  const clearCooldownFilter = () => {
    setCooldownDays("");
    setCooldownExcludedPhones(new Set());
    setCooldownRecentRecipients([]);
    setCooldownApplied(false);
    setSelectAll(false);
    setSelectedPhones(new Set());
  };

  const fetchTemplates = async () => {
    setIsLoadingTemplates(true);
    try {
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-get-templates?whatsappNumberId=${selectedNumber}`,
        { headers: { 'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY } }
      );
      const result = await res.json();
      if (result.success) {
        setTemplates((result.templates || []).filter((t: MetaTemplate) => t.status === 'APPROVED'));
      }
    } catch { toast.error("Erro ao buscar templates"); }
    finally { setIsLoadingTemplates(false); }
  };

  const fetchAudience = async () => {
    setIsLoadingAudience(true);
    try {
      // Fetch CRM customers in batches
      let allCustomers: any[] = [];
      let from = 0;
      let keepFetching = true;
      while (keepFetching) {
        const { data, error } = await supabase
          .from('crm_customers_v')
          .select('id, first_name, last_name, phone, email, city, state, ddd, rfm_segment, region_type, total_orders, total_spent, avg_ticket, last_purchase_at, tags, lead_temperature')
          .not('phone', 'is', null)
          .order('total_spent', { ascending: false })
          .range(from, from + 999);
        if (error) throw error;
        if (data && data.length > 0) {
          allCustomers = allCustomers.concat(data);
          from += 1000;
          if (data.length < 1000) keepFetching = false;
        } else keepFetching = false;
        // Sem teto: carrega TODA a base de clientes com telefone para que as
        // contagens de região/DDD reflitam o total real (antes cortava em 25k).
      }
      setCrmCustomers(allCustomers);
      // Extract unique tags from CRM customers
      const allTags: string[] = [...new Set(allCustomers.flatMap((c: any) => c.tags || []).filter(Boolean))].sort();
      setCrmUniqueTags(allTags);

      // Fetch leads (paginated to get ALL)
      const allLeads: any[] = [];
      let leadsFrom = 0;
      const leadsPageSize = 1000;
      while (true) {
        const { data: leadsPage, error: leadsErr } = await supabase
          .from('lp_leads')
          .select('id, name, phone, campaign_tag, source, created_at')
          .not('phone', 'is', null)
          .is('dispatch_excluded_reason', null)
          .order('created_at', { ascending: false })
          .range(leadsFrom, leadsFrom + leadsPageSize - 1);
        if (leadsErr || !leadsPage || leadsPage.length === 0) break;
        allLeads.push(...leadsPage);
        if (leadsPage.length < leadsPageSize) break;
        leadsFrom += leadsPageSize;
      }
      setLeads(allLeads);

      // Get unique campaign tags
      const tags: string[] = [...new Set(allLeads.map((l: any) => l.campaign_tag).filter(Boolean))];
      setLeadCampaignTags(tags);

      // Fetch Ravena customers (isolated base)
      const allRavena: any[] = [];
      let ravFrom = 0;
      while (true) {
        const { data: ravPage, error: ravErr } = await supabase
          .from('ravena_customers' as any)
          .select('id, name, phone, email, city, state, ddd, rfm_segment, region, total_orders, total_spent, avg_ticket, last_purchase_at, tags')
          .order('total_spent', { ascending: false })
          .range(ravFrom, ravFrom + 999);
        if (ravErr || !ravPage || ravPage.length === 0) break;
        allRavena.push(...ravPage);
        if (ravPage.length < 1000) break;
        ravFrom += 1000;
      }
      setRavenaCustomers(allRavena);

      // Fetch VIP orphan contacts (base de órfãos — não são clientes nem leads)
      const allOrphans: any[] = [];
      let orphFrom = 0;
      while (true) {
        const { data: orphPage, error: orphErr } = await supabase
          .from('vip_orphan_contacts')
          .select('id, phone, display_name, group_names, status, opted_out')
          .eq('status', 'orphan')
          .eq('opted_out', false)
          .range(orphFrom, orphFrom + 999);
        if (orphErr || !orphPage || orphPage.length === 0) break;
        allOrphans.push(...orphPage);
        if (orphPage.length < 1000) break;
        orphFrom += 1000;
      }
      setOrphanContacts(allOrphans);
      const orphGroups: string[] = [...new Set(allOrphans.flatMap((o: any) => o.group_names || []).filter(Boolean))].sort();
      setOrphanGroupNames(orphGroups);

      // VIP membership index — one round-trip returns the distinct 8-digit
      // phone suffixes of everyone already inside any group flagged is_vip.
      // Used by the include/exclude "Grupos VIP" filter below.
      try {
        const { data: vipSuffixes, error: vipErr } = await supabase.rpc('vip_group_member_phone_suffixes' as any);
        if (!vipErr && Array.isArray(vipSuffixes)) {
          setVipMemberSuffixes(new Set((vipSuffixes as string[]).filter(Boolean)));
        }
      } catch (e) { console.warn('vip_group_member_phone_suffixes failed', e); }

      // Índice de compradores de Live Shopping (sufixos de 8 dígitos).
      try {
        const { data: liveSuffixes, error: liveErr } = await supabase.rpc('live_buyer_phone_suffixes' as any);
        if (!liveErr && Array.isArray(liveSuffixes)) {
          setLiveBuyerSuffixes(new Set((liveSuffixes as string[]).filter(Boolean)));
        }
      } catch (e) { console.warn('live_buyer_phone_suffixes failed', e); }

      setAudienceLoaded(true);

    } catch (err) { console.error(err); toast.error("Erro ao carregar audiência"); }
    finally { setIsLoadingAudience(false); }
  };

  // Auto-load audience on mount so the client lists appear without manual refresh
  useEffect(() => {
    fetchAudience();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Header media state
  const [headerMediaUrl, setHeaderMediaUrl] = useState("");
  const [uploadingHeaderFile, setUploadingHeaderFile] = useState(false);
  const headerUploadRef = useRef<HTMLInputElement>(null);
  const handleHeaderFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.files?.[0];
    if (!raw) return;
    setUploadingHeaderFile(true);
    const { normalizeImageOrientation } = await import('@/lib/imageOrientation');
    const file = await normalizeImageOrientation(raw);
    const ext = file.name.split('.').pop();
    const fileName = `template-header-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from("chat-media").upload(fileName, file, { contentType: file.type });
    if (error) { toast.error("Erro ao enviar arquivo"); setUploadingHeaderFile(false); return; }
    const { data } = supabase.storage.from("chat-media").getPublicUrl(fileName);
    setHeaderMediaUrl(data.publicUrl);
    toast.success("Arquivo enviado!");
    setUploadingHeaderFile(false);
  };

  // Extract variables from template
  const templateVariables = useMemo(() => {
    if (!selectedTemplate) return [];
    const vars: { component: string; index: number; key: string }[] = [];
    for (const comp of selectedTemplate.components) {
      if (comp.text) {
        const matches = comp.text.matchAll(/\{\{(\d+)\}\}/g);
        for (const m of matches) {
          const key = `${comp.type.toLowerCase()}_${m[1]}`;
          vars.push({ component: comp.type, index: parseInt(m[1]), key });
        }
      }
    }
    return vars;
  }, [selectedTemplate]);

  // Extract header info
  const headerComponent = useMemo(() => {
    if (!selectedTemplate) return null;
    return selectedTemplate.components.find(c => c.type === 'HEADER') || null;
  }, [selectedTemplate]);

  // Extract buttons
  const templateButtons = useMemo(() => {
    if (!selectedTemplate) return [];
    const btnComp = selectedTemplate.components.find(c => c.type === 'BUTTONS');
    return btnComp?.buttons || [];
  }, [selectedTemplate]);

  // ── Carousel support ──
  // The CAROUSEL component (fixed, already approved). Weekly content (images +
  // text variables) is stored in `variables` under namespaced keys:
  //   card_{i}_image, card_{i}_body_{n}, card_{i}_button_url_{j}
  const carouselComponent = useMemo(() => {
    if (!selectedTemplate) return null;
    return selectedTemplate.components.find(c => (c.type || '').toUpperCase() === 'CAROUSEL') || null;
  }, [selectedTemplate]);
  const isCarousel = !!carouselComponent;
  const carouselCards = (carouselComponent?.cards || []) as NonNullable<MetaTemplate['components'][number]['cards']>;

  const [uploadingCardIdx, setUploadingCardIdx] = useState<number | null>(null);
  const cardUploadRefs = useRef<Record<number, HTMLInputElement | null>>({});
  // Image cropper (1:1 thumbnail) state
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [cropTargetCard, setCropTargetCard] = useState<number | null>(null);
  const [cropUploading, setCropUploading] = useState(false);

  const handleCardFileUpload = async (cardIdx: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.files?.[0];
    if (!raw) return;
    e.target.value = "";
    // Open the 1:1 cropper before uploading so the thumbnail isn't cropped by WhatsApp.
    const { normalizeImageOrientation } = await import('@/lib/imageOrientation');
    const file = await normalizeImageOrientation(raw);
    setCropTargetCard(cardIdx);
    setCropSrc(URL.createObjectURL(file));
    setCropOpen(true);
  };

  // Cropper confirmed → upload the square blob and set the card image.
  const applyCroppedCardImage = async (blob: Blob) => {
    const cardIdx = cropTargetCard;
    if (cardIdx === null) return;
    setCropUploading(true);
    try {
      const fileName = `carousel-${Date.now()}-c${cardIdx}.jpg`;
      const { error } = await supabase.storage.from("chat-media").upload(fileName, blob, { contentType: "image/jpeg" });
      if (error) { toast.error("Erro ao enviar imagem"); return; }
      const { data } = supabase.storage.from("chat-media").getPublicUrl(fileName);
      setVariables(prev => ({ ...prev, [`card_${cardIdx}_image`]: { mode: '__static__', staticValue: data.publicUrl } }));
      toast.success(`Imagem do card ${cardIdx + 1} ajustada e enviada!`);
      setCropOpen(false);
      setCropSrc(null);
      setCropTargetCard(null);
    } finally {
      setCropUploading(false);
    }
  };

  // Variable numbers used in a given card body text.
  const cardBodyVarNumbers = (cardIdx: number): number[] => {
    const body = carouselCards[cardIdx]?.components.find(c => (c.type || '').toUpperCase() === 'BODY');
    const matches = (body?.text || '').match(/\{\{\s*(\d+)\s*\}\}/g) || [];
    const nums = matches.map(m => parseInt(m.replace(/[^\d]/g, ''), 10));
    return Array.from(new Set(nums)).sort((a, b) => a - b);
  };

  // URL buttons (with {{n}}) for a given card.
  const cardUrlButtons = (cardIdx: number) => {
    const btns = carouselCards[cardIdx]?.components.find(c => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
    return btns.map((b: any, idx: number) => ({ b, idx })).filter(x => x.b.type === 'URL' && (x.b.url || '').includes('{{'));
  };

  // QUICK_REPLY buttons for a given card (used to identify which card the customer tapped).
  const cardQuickReplyButtons = (cardIdx: number) => {
    const btns = carouselCards[cardIdx]?.components.find(c => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
    return btns.map((b: any, idx: number) => ({ b, idx })).filter(x => (x.b.type || '').toUpperCase() === 'QUICK_REPLY');
  };





  // Build rendered message text (for preview, uses placeholder labels for dynamic vars)
  const renderedMessage = useMemo(() => {
    if (!selectedTemplate) return "";
    let parts: string[] = [];
    for (const comp of selectedTemplate.components) {
      if (comp.type === 'HEADER' && comp.format && comp.format !== 'TEXT') {
        parts.push(`[📎 ${comp.format}]`);
      } else if (comp.type === 'HEADER' && comp.text) {
        let text = comp.text;
        text = text.replace(/\{\{(\d+)\}\}/g, (_, n) => {
          const vc = variables[`header_${n}`];
          return vc ? getPreviewLabel(vc.mode, vc.staticValue) : `{{${n}}}`;
        });
        parts.push(`*${text}*`);
      }
      if (comp.type === 'BODY' && comp.text) {
        let text = comp.text;
        text = text.replace(/\{\{(\d+)\}\}/g, (_, n) => {
          const vc = variables[`body_${n}`];
          return vc ? getPreviewLabel(vc.mode, vc.staticValue) : `{{${n}}}`;
        });
        parts.push(text);
      }
      if (comp.type === 'FOOTER' && comp.text) {
        parts.push(`_${comp.text}_`);
      }
    }
    // Add buttons to preview
    if (templateButtons.length > 0) {
      parts.push(templateButtons.map((b: any) => `[ ${b.type === 'QUICK_REPLY' ? '↩️' : b.type === 'URL' ? '🔗' : '📞'} ${b.text} ]`).join('\n'));
    }
    return parts.join('\n\n');
  }, [selectedTemplate, variables, templateButtons]);

  // Mapa sufixo(8) → temperatura vinda do CRM unificado. Usado para aplicar o
  // filtro de temperatura também aos Leads Captados (lp_leads não têm a coluna).
  const tempBySuffix = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const c of crmCustomers) {
      const p = (c.phone || '').replace(/\D/g, '');
      if (p.length < 8) continue;
      const k = p.slice(-8);
      if (!m.has(k) || (!m.get(k) && c.lead_temperature)) m.set(k, c.lead_temperature ?? null);
    }
    return m;
  }, [crmCustomers]);

  // Base recipients (all filters EXCEPT cooldown)
  const baseRecipients = useMemo((): Recipient[] => {
    const list: Recipient[] = [];
    const addedPhones = new Set<string>();


    // Shared filters (temperature + VIP membership) work across CRM/Ravena/leads
    const passesTemperature = (temp: string | null | undefined) => {
      const t = temp || null;
      if (tempInclude.size > 0 && (!t || !tempInclude.has(t))) return false;
      if (tempExclude.size > 0 && t && tempExclude.has(t)) return false;
      return true;
    };
    const passesVipMembership = (phoneDigits: string) => {
      if (vipMembershipMode === 'any') return true;
      const suffix = phoneDigits.slice(-8);
      const inVip = vipMemberSuffixes.has(suffix);
      return vipMembershipMode === 'exclude' ? !inVip : inVip;
    };
    const passesLiveBuyer = (phoneDigits: string) => {
      if (liveBuyerMode === 'any') return true;
      const bought = liveBuyerSuffixes.has(phoneDigits.slice(-8));
      return liveBuyerMode === 'exclude' ? !bought : bought;
    };
    // Última compra: cutoff em ms; se sem data e mode=include => reprova; se exclude => passa.
    const lpDaysNum = parseInt(lastPurchaseDays || '0', 10);
    const lpCutoffMs = lpDaysNum > 0 ? Date.now() - lpDaysNum * 86400000 : 0;
    const passesLastPurchase = (lastPurchaseAt: string | null | undefined) => {
      if (lastPurchaseMode === 'any' || lpCutoffMs === 0) return true;
      if (!lastPurchaseAt) return lastPurchaseMode === 'exclude';
      const ts = new Date(lastPurchaseAt).getTime();
      if (Number.isNaN(ts)) return lastPurchaseMode === 'exclude';
      const recent = ts >= lpCutoffMs;
      return lastPurchaseMode === 'include' ? recent : !recent;
    };

    // Ravena is ISOLATED — never mixes with Banana CRM/leads
    if (audienceSource === 'ravena') {
      for (const c of ravenaCustomers) {
        if (!c.phone) continue;
        const phone = c.phone.replace(/\D/g, '');
        if (!phone || phone.length < 8) continue;
        if (rfmFilter !== 'all' && c.rfm_segment !== rfmFilter) continue;
        if (stateFilter !== 'all' && c.state !== stateFilter) continue;
        if (cityFilter !== 'all' && c.city !== cityFilter) continue;
        if (dddFilter !== 'all' && c.ddd !== dddFilter) continue;
        if (crmTagFilter !== 'all' && !(c.tags || []).includes(crmTagFilter)) continue;

        if (dateFrom && c.last_purchase_at && c.last_purchase_at < dateFrom) continue;
        if (dateTo && c.last_purchase_at && c.last_purchase_at > dateTo) continue;
        if (ticketMin && (c.avg_ticket || 0) < parseFloat(ticketMin)) continue;
        if (ticketMax && (c.avg_ticket || 0) > parseFloat(ticketMax)) continue;
        if (ordersMin && (c.total_orders || 0) < parseInt(ordersMin)) continue;
        if (ordersMax && (c.total_orders || 0) > parseInt(ordersMax)) continue;
        if (!passesTemperature(c.lead_temperature)) continue;
        if (!passesVipMembership(phone)) continue;
          if (!passesLiveBuyer(phone)) continue;
        if (!passesLastPurchase(c.last_purchase_at)) continue;

        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          if (!(c.name || '').toLowerCase().includes(q) && !phone.includes(q)) continue;
        }
        const dk = dedupKey(phone);
        if (addedPhones.has(dk)) continue;
        addedPhones.add(dk);
        const fullName = (c.name || '').trim();
        list.push({
          phone,
          name: fullName || phone,
          firstName: fullName.split(' ')[0] || '',
          lastName: fullName.split(' ').slice(1).join(' '),
          source: 'ravena',
          segment: c.rfm_segment || undefined,
          city: c.city || undefined,
          state: c.state || undefined,
          email: c.email || undefined,
        });
      }
    } else if (audienceSource === 'orphans') {
      // Base de órfãos VIP — isolada, filtra por grupo e busca
      for (const o of orphanContacts) {
        if (!o.phone) continue;
        const phone = (o.phone || '').replace(/\D/g, '');
        if (!phone || phone.length < 8) continue;
        if (orphanGroupFilter !== 'all' && !(o.group_names || []).includes(orphanGroupFilter)) continue;
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          if (!(o.display_name || '').toLowerCase().includes(q) && !phone.includes(q)) continue;
        }
        const dk = dedupKey(phone);
        if (addedPhones.has(dk)) continue;
        addedPhones.add(dk);
        const fullName = (o.display_name || '').trim();
        list.push({
          phone,
          name: fullName || phone,
          firstName: fullName.split(' ')[0] || '',
          lastName: fullName.split(' ').slice(1).join(' '),
          source: 'orphan',
        });
      }
    } else {

      if (audienceSource === 'crm' || audienceSource === 'both') {
        for (const c of crmCustomers) {
          if (!c.phone) continue;
          const phone = c.phone.replace(/\D/g, '');
          if (!phone || phone.length < 8) continue;
          if (rfmFilter !== 'all' && c.rfm_segment !== rfmFilter) continue;
          if (stateFilter !== 'all' && c.state !== stateFilter) continue;
          if (cityFilter !== 'all' && c.city !== cityFilter) continue;
          if (dddFilter !== 'all' && c.ddd !== dddFilter) continue;
          if (crmTagFilter !== 'all' && !(c.tags || []).includes(crmTagFilter)) continue;
          if (regionFilter !== 'all' && effectiveRegion(c.region_type, c.phone, c.ddd) !== regionFilter) continue;

          // Store/seller filters via mapping
          const phoneSuffix = phone.slice(-8);
          const mapping = customerStoreMap.get(phoneSuffix);
          if (storeFilter !== 'all' && mapping?.store_id !== storeFilter) continue;
          if (sellerFilter !== 'all' && mapping?.seller_id !== sellerFilter) continue;

          // Date filters
          if (dateFrom && c.last_purchase_at && c.last_purchase_at < dateFrom) continue;
          if (dateTo && c.last_purchase_at && c.last_purchase_at > dateTo) continue;

          // Ticket filters
          if (ticketMin && (c.avg_ticket || 0) < parseFloat(ticketMin)) continue;
          if (ticketMax && (c.avg_ticket || 0) > parseFloat(ticketMax)) continue;

          // Orders filters
          if (ordersMin && (c.total_orders || 0) < parseInt(ordersMin)) continue;
          if (ordersMax && (c.total_orders || 0) > parseInt(ordersMax)) continue;
          if (!passesTemperature(c.lead_temperature)) continue;
          if (!passesVipMembership(phone)) continue;
          if (!passesLiveBuyer(phone)) continue;
          if (!passesLastPurchase(c.last_purchase_at)) continue;

          if (searchQuery) {
            const q = searchQuery.toLowerCase();
            const name = `${c.first_name || ''} ${c.last_name || ''}`.toLowerCase();
            if (!name.includes(q) && !phone.includes(q)) continue;
          }
          const dk = dedupKey(phone);
          if (addedPhones.has(dk)) continue;
          addedPhones.add(dk);
          list.push({
            phone,
            name: `${c.first_name || ''} ${c.last_name || ''}`.trim() || phone,
            firstName: c.first_name || '',
            lastName: c.last_name || '',
            source: 'crm',
            segment: c.rfm_segment || undefined,
            city: c.city || undefined,
            state: c.state || undefined,
            email: c.email || undefined,
            unified_id: c.id || null,
          });
        }
      }

      if (audienceSource === 'leads' || audienceSource === 'both') {
        for (const l of leads) {
          if (!l.phone) continue;
          const phone = l.phone.replace(/\D/g, '');
          if (!phone || phone.length < 8) continue;
          if (leadCampaignFilter !== 'all' && l.campaign_tag !== leadCampaignFilter) continue;
          // lp_leads não guardam lead_temperature: resolvemos pelo CRM (sufixo 8 díg.).
          // Sem correspondência => temperatura nula (mesma semântica do CRM).
          if (!passesTemperature(tempBySuffix.get(phone.slice(-8)) ?? null)) continue;
          if (!passesVipMembership(phone)) continue;
          if (!passesLiveBuyer(phone)) continue;
          const dk = dedupKey(phone);
          if (addedPhones.has(dk)) continue;
          addedPhones.add(dk);
          const leadName = l.name || phone;
          const leadFirstName = leadName.split(' ')[0];
          list.push({
            phone,
            name: leadName,
            firstName: leadFirstName,
            lastName: leadName.split(' ').slice(1).join(' '),
            source: 'lead',
          });
        }
      }
    }

    // Apply topN limit
    const finalList = topN !== 'all' ? list.slice(0, parseInt(topN)) : list;

    return finalList;
  }, [crmCustomers, leads, ravenaCustomers, orphanContacts, orphanGroupFilter, audienceSource, rfmFilter, stateFilter, cityFilter, dddFilter, regionFilter, searchQuery, leadCampaignFilter, storeFilter, sellerFilter, dateFrom, dateTo, ticketMin, ticketMax, ordersMin, ordersMax, topN, customerStoreMap, crmTagFilter, tempInclude, tempExclude, vipMembershipMode, vipMemberSuffixes, liveBuyerMode, liveBuyerSuffixes, lastPurchaseMode, lastPurchaseDays, tempBySuffix]);

  // Recipients after applying cooldown exclusion + público salvo (interseção por sufixo 8 díg.)
  const cooldownStageRecipients = useMemo((): Recipient[] => {
    // Modo phone_list: a lista fixa é a fonte da verdade — ignora filtros de CRM/leads.
    let out: Recipient[] = phoneListRecipients ? phoneListRecipients : baseRecipients;
    if (cooldownApplied && cooldownExcludedPhones.size > 0) {
      out = out.filter(r => {
        const suffix = r.phone?.replace(/\D/g, '').slice(-8) || '';
        return !cooldownExcludedPhones.has(suffix);
      });
    }
    // Só aplica intersecção por sufixo quando NÃO estamos em phone_list
    // (nesse caso o próprio phoneListRecipients já é o filtro).
    if (savedAudienceSuffixes && !phoneListRecipients) {
      out = out.filter(r => {
        const suffix = r.phone?.replace(/\D/g, '').slice(-8) || '';
        return savedAudienceSuffixes.has(suffix);
      });
    }
    return out;
  }, [baseRecipients, cooldownApplied, cooldownExcludedPhones, savedAudienceSuffixes, phoneListRecipients]);

  // Exclusão por campanha: tira quem estava em campanhas de disparo escolhidas.
  const filteredRecipients = useMemo((): Recipient[] => {
    if (!campaignExcludeSuffixes || campaignExcludeSuffixes.size === 0) return cooldownStageRecipients;
    return cooldownStageRecipients.filter(r => {
      const suffix = r.phone?.replace(/\D/g, '').slice(-8) || '';
      return !campaignExcludeSuffixes.has(suffix);
    });
  }, [cooldownStageRecipients, campaignExcludeSuffixes]);

  // How many of the CURRENT audience were actually removed by the cooldown
  const cooldownRemovedFromAudience = baseRecipients.length - cooldownStageRecipients.length;
  const campaignExcludeRemoved = cooldownStageRecipients.length - filteredRecipients.length;

  // Unique filter options
  const uniqueSegments = useMemo(() => [...new Set(crmCustomers.map(c => c.rfm_segment).filter(Boolean))].sort(), [crmCustomers]);
  const uniqueStates = useMemo(() => [...new Set(crmCustomers.map(c => c.state).filter(Boolean))].sort(), [crmCustomers]);
  const uniqueCities = useMemo(() => {
    const cities = crmCustomers.filter(c => stateFilter === 'all' || c.state === stateFilter).map(c => c.city).filter(Boolean);
    return [...new Set(cities)].sort();
  }, [crmCustomers, stateFilter]);
  const uniqueDdds = useMemo(() => [...new Set(crmCustomers.map(c => c.ddd).filter(Boolean))].sort(), [crmCustomers]);

  // Selection handlers
  useEffect(() => {
    if (selectAll) {
      setSelectedPhones(new Set(filteredRecipients.map(r => r.phone)));
    } else {
      setSelectedPhones(new Set());
    }
  }, [selectAll, filteredRecipients]);

  const togglePhone = (phone: string) => {
    setSelectedPhones(prev => {
      const next = new Set(prev);
      if (next.has(phone)) next.delete(phone);
      else next.add(phone);
      return next;
    });
    setSelectAll(false);
  };

  // Build API components from variables for a specific recipient (or static only for test)
  const buildComponentsForRecipient = (recipient?: Recipient) => {
    const components: any[] = [];
    const bodyVars = templateVariables.filter(v => v.component === 'BODY');
    const headerVars = templateVariables.filter(v => v.component === 'HEADER');

    // ── Carousel: bubble body vars + carousel cards (image + text + url suffix) ──
    if (isCarousel) {
      if (bodyVars.length > 0) {
        components.push({
          type: 'body',
          parameters: bodyVars.map(v => ({ type: 'text', text: variables[v.key]?.staticValue || 'Cliente' })),
        });
      }
      const cards = carouselCards.map((_, i) => {
        const cardComps: any[] = [];
        cardComps.push({ type: 'header', parameters: [{ type: 'image', image: { link: variables[`card_${i}_image`]?.staticValue || '' } }] });
        const cbVars = cardBodyVarNumbers(i);
        if (cbVars.length > 0) {
          cardComps.push({ type: 'body', parameters: cbVars.map(n => ({ type: 'text', text: variables[`card_${i}_body_${n}`]?.staticValue || '' })) });
        }
        cardUrlButtons(i).forEach(({ idx }) => {
          cardComps.push({ type: 'button', sub_type: 'url', index: idx.toString(), parameters: [{ type: 'text', text: variables[`card_${i}_button_url_${idx}`]?.staticValue || '' }] });
        });
        // Quick-reply buttons carry a per-card payload so we can identify which card was tapped.
        // In this client/test path we don't have the dispatch id yet → use a "test" marker.
        cardQuickReplyButtons(i).forEach(({ idx }) => {
          cardComps.push({ type: 'button', sub_type: 'quick_reply', index: idx.toString(), parameters: [{ type: 'payload', payload: `bcq:test:${i}` }] });
        });
        return { card_index: i, components: cardComps };
      });
      components.push({ type: 'carousel', cards });
      return components;
    }


    const resolve = (key: string) => {
      const vc = variables[key];
      if (!vc) return '';
      if (vc.mode === '__static__') return vc.staticValue || 'Cliente';
      if (!recipient) {
        // Test send without recipient: use placeholder so Meta doesn't get empty text
        const opt = DYNAMIC_VARIABLE_OPTIONS.find(o => o.value === vc.mode);
        return opt ? opt.label.replace(/^.+\s/, '') : 'Cliente';
      }
      return resolveVariableForRecipient(vc, recipient) || 'Cliente';
    };

    // Header: media (IMAGE/VIDEO/DOCUMENT) or text variables
    if (headerComponent && headerComponent.format && headerComponent.format !== 'TEXT' && headerMediaUrl) {
      const mediaType = headerComponent.format.toLowerCase(); // image, video, document
      components.push({
        type: 'header',
        parameters: [{ type: mediaType, [mediaType]: { link: headerMediaUrl } }],
      });
    } else if (headerVars.length > 0) {
      components.push({
        type: 'header',
        parameters: headerVars.map(v => ({ type: 'text', text: resolve(v.key) })),
      });
    }

    if (bodyVars.length > 0) {
      components.push({
        type: 'body',
        parameters: bodyVars.map(v => ({ type: 'text', text: resolve(v.key) })),
      });
    }

    // URL buttons with dynamic suffixes
    const urlButtons = templateButtons.filter((b: any) => b.type === 'URL' && b.url?.includes('{{'));
    urlButtons.forEach((btn: any, idx: number) => {
      const suffix = variables[`button_url_${idx}`]?.staticValue || '';
      if (suffix) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: idx.toString(),
          parameters: [{ type: 'text', text: suffix }],
        });
      }
    });

    return components;
  };

  // Build rendered message for a specific recipient
  const buildRenderedForRecipient = (recipient: Recipient) => {
    if (!selectedTemplate) return "";
    let parts: string[] = [];
    for (const comp of selectedTemplate.components) {
      if (comp.type === 'HEADER' && comp.text) {
        let text = comp.text;
        text = text.replace(/\{\{(\d+)\}\}/g, (_, n) => {
          const vc = variables[`header_${n}`];
          if (!vc) return `{{${n}}}`;
          return vc.mode === '__static__' ? vc.staticValue : resolveVariableForRecipient(vc, recipient);
        });
        parts.push(`*${text}*`);
      }
      if (comp.type === 'BODY' && comp.text) {
        let text = comp.text;
        text = text.replace(/\{\{(\d+)\}\}/g, (_, n) => {
          const vc = variables[`body_${n}`];
          if (!vc) return `{{${n}}}`;
          return vc.mode === '__static__' ? vc.staticValue : resolveVariableForRecipient(vc, recipient);
        });
        parts.push(text);
      }
      if (comp.type === 'FOOTER' && comp.text) {
        parts.push(`_${comp.text}_`);
      }
    }
    return parts.join('\n\n');
  };

  // Check if any variable uses dynamic mode
  const hasDynamicVars = useMemo(() => {
    return Object.values(variables).some(v => v.mode !== '__static__');
  }, [variables]);

  // Whether the template uses at least one "external field" variable (filled at
  // trigger time via popup — e.g. a live link that changes each live).
  const hasExternalVars = useMemo(() => {
    return Object.values(variables).some(v => v.mode === '__external__');
  }, [variables]);

  // Test send
  const handleTestSend = async () => {
    if (!selectedNumber) { toast.error("Selecione um número de WhatsApp primeiro"); return; }
    if (!selectedTemplate || !testPhone.trim()) {
      toast.error("Selecione um template e insira um número para teste");
      return;
    }
    if (isCarousel && carouselCards.some((_, i) => !(variables[`card_${i}_image`]?.staticValue || '').trim())) {
      toast.error("Envie a imagem de todos os cards do carrossel antes de enviar.");
      return;
    }
    setIsTesting(true);
    try {
      // Teste usa um destinatário fictício com o cashback real do número de teste
      const tp = testPhone.replace(/\D/g, '');
      let testCb: Recipient['cashback'] = undefined;
      try {
        const { data: cbRows } = await supabase.rpc('lookup_cashback_by_phones' as any, { p_phones: [tp] });
        const row = (cbRows as any[] | null)?.[0];
        if (row) testCb = { total: Number(row.total_available) || 0, minPurchase: Number(row.min_purchase) || 0, expiresAt: row.expires_at, code: row.coupon_code };
      } catch { /* sem cashback */ }
      const testRecipient: Recipient = { phone: tp, name: 'Teste', firstName: 'Teste', lastName: '', source: 'crm', cashback: testCb };
      const components = buildComponentsForRecipient(testRecipient);
      const { data: sess } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send-template`, {
        method: 'POST',
        headers: { 'apikey': import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, 'Authorization': `Bearer ${sess.session?.access_token ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: testPhone.replace(/\D/g, ''),
          templateName: selectedTemplate.name,
          language: selectedTemplate.language,
          whatsappNumberId: selectedNumber,
          components: components.length > 0 ? components : undefined,
          renderedMessage,
        }),
      });
      const data = await res.json();
      if (data.success) toast.success("✅ Teste enviado com sucesso!");
      else toast.error(`Erro: ${data.error || data.details?.error?.message || 'Falha no envio'}`);
    } catch (err) { toast.error("Erro ao enviar teste"); }
    finally { setIsTesting(false); }
  };

  // Fetch phones that already received this template today (for resume)
  // Uses OR: matches both [Template: name] marker AND rendered messages containing the name
  const fetchAlreadySentPhones = async (templateName: string, whatsappNumId: string): Promise<Set<string>> => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayISO = today.toISOString();

    const alreadySent = new Set<string>();

    // Use dispatch_recipients for fast lookup — much faster than scanning whatsapp_messages
    const { data: recentDispatches } = await supabase
      .from('dispatch_history')
      .select('id')
      .eq('template_name', templateName)
      .eq('whatsapp_number_id', whatsappNumId)
      .gte('created_at', todayISO)
      .in('status', ['sending', 'completed']);

    if (recentDispatches && recentDispatches.length > 0) {
      const dispatchIds = recentDispatches.map(d => d.id);
      for (const dId of dispatchIds) {
        let from = 0;
        const pageSize = 1000;
        while (true) {
          const { data, error } = await supabase
            .from('dispatch_recipients')
            .select('phone')
            .eq('dispatch_id', dId)
            .eq('status', 'sent')
            .range(from, from + pageSize - 1);
          if (error || !data || data.length === 0) break;
          for (const row of data) {
            if (row.phone) alreadySent.add(row.phone.replace(/\D/g, ''));
          }
          if (data.length < pageSize) break;
          from += pageSize;
        }
      }
    }

    return alreadySent;
  };

  /**
   * Wire-in do motor de cotas — única entrada permitida em `dispatch_recipients`.
   * Chama a RPC SECURITY DEFINER `enqueue_dispatch_recipients_guarded`, que:
   *  - Auto-cria linha em `customers_unified` para candidatos sem unified_id
   *    (leads/órfãos entram no motor como `sem_classificacao`).
   *  - Aplica cota mensal, matriz classe×tipo e min_dias_entre_toques.
   *  - Grava `quota_check_summary` em `dispatch_history` para auditoria.
   * Retorna { inserted, overridden, auto_created_unified, summary }.
   */
  const enqueueRecipientsGuarded = async (
    dispatchId: string,
    phones: string[],
    recipientMap: Map<string, Recipient>,
    tipo: TipoComunicacao,
    provider: string = 'meta_cloud',
  ): Promise<{ inserted: number; summary: any; excludedTotal: number; excludedByReason: Record<string, number> } | null> => {
    if (!tipo) {
      toast.error("Escolha o tipo de comunicação antes de disparar.");
      return null;
    }
    const candidates = phones.map(p => {
      const r = recipientMap.get(p);
      return {
        unified_id: r?.unified_id || null,
        phone: p,
        name: r?.name || null,
      };
    });
    // Ravena é loja externa: não entra no CRM unificado nem no motor de cota.
    const skipUnify = audienceSource === 'ravena';
    // Batches de 1000 para não estourar payload em audiências grandes
    let totalInserted = 0;
    let lastSummary: any = null;
    let excludedTotal = 0;
    const excludedByReason: Record<string, number> = {};
    for (let i = 0; i < candidates.length; i += 1000) {
      const slice = candidates.slice(i, i + 1000);
      const { data, error } = await supabase.rpc('enqueue_dispatch_recipients_guarded', {
        p_dispatch_id: dispatchId,
        p_candidates: slice as any,
        p_tipo_comunicacao: tipo,
        p_provider: provider,
        p_overrides: [],
        p_skip_unify: skipUnify,
        p_override_quota: overrideQuota,
      } as any);
      if (error) {
        console.error('enqueue_dispatch_recipients_guarded error:', error);
        toast.error(`Motor de cota bloqueou: ${error.message}`);
        throw error;
      }
      const res = (data as any) || {};
      totalInserted += Number(res.inserted || 0);
      lastSummary = res.summary || lastSummary;
      const s = res.summary || {};
      excludedTotal += Number(s.excluded_total || 0);
      const ebr = (s.excluded_by_reason || {}) as Record<string, number>;
      for (const [k, v] of Object.entries(ebr)) {
        excludedByReason[k] = (excludedByReason[k] || 0) + Number(v || 0);
      }
    }
    return { inserted: totalInserted, summary: lastSummary, excludedTotal, excludedByReason };
  };

  // Warning legível pro operador: X pessoas bloqueadas pelo motor de cota + quebra por motivo.
  const notifyQuotaBlocked = (excludedTotal: number, excludedByReason: Record<string, number>) => {
    if (!excludedTotal) return;
    const reasonLabels: Record<string, string> = {
      cota_estourada: 'cota mensal atingida',
      cooldown_ativo: 'ainda em cooldown',
      classe_bloqueada: 'classe × tipo bloqueada',
      min_dias_entre_toques: 'intervalo mínimo entre toques',
      sem_telefone: 'sem telefone válido',
      blacklist: 'bloqueado (blacklist)',
      duplicado: 'duplicado na lista',
    };
    const parts = Object.entries(excludedByReason)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${v} ${reasonLabels[k] || k}`);
    toast.warning(
      `⚠️ ${excludedTotal} destinatário${excludedTotal === 1 ? '' : 's'} não pôde${excludedTotal === 1 ? '' : 'ram'} ser atingido${excludedTotal === 1 ? '' : 's'} (regra de disparos)`,
      { description: parts.length ? parts.join(' · ') : undefined, duration: 12000 },
    );
  };



  // Mass send — background via Edge Function
  const handleMassSend = async () => {
    setConfirmOpen(false);
    if (!selectedTemplate || !selectedNumber) return;
    if (!tipoComunicacao) {
      toast.error("Escolha o tipo de comunicação (obrigatório).");
      return;
    }

    const allPhones = [...selectedPhones];
    if (allPhones.length === 0) {
      toast.error("Selecione pelo menos um destinatário");
      return;
    }

    if (isCarousel && carouselCards.some((_, i) => !(variables[`card_${i}_image`]?.staticValue || '').trim())) {
      toast.error("Envie a imagem de todos os cards do carrossel antes de disparar.");
      return;
    }

    setIsSending(true);

    // Resume: skip phones that already received this template today (unless force resend)
    let phones = allPhones;
    if (!forceResend) {
      toast.info("Verificando envios anteriores para retomar de onde parou...");
      const alreadySent = await fetchAlreadySentPhones(selectedTemplate.name, selectedNumber);

      phones = allPhones.filter(p => {
        let formatted = p.replace(/\D/g, '');
        if (!formatted.startsWith('55')) formatted = '55' + formatted;
        return !alreadySent.has(formatted) && !alreadySent.has(p.replace(/\D/g, ''));
      });

      const skipped = allPhones.length - phones.length;
      if (skipped > 0) {
        toast.success(`⏩ ${skipped} destinatários já receberam hoje — retomando dos restantes.`);
      }

      if (phones.length === 0) {
        toast.success("✅ Todos os destinatários selecionados já receberam este template hoje!");
        setIsSending(false);
        return;
      }
    } else {
      toast.info("⚠️ Forçando reenvio para TODOS os selecionados...");
    }

    setSendProgress({ sent: 0, total: phones.length, failed: 0 });

    // Save dispatch history with template components for the Edge Function
    let dispatchId: string | null = null;
    try {
      const recipientMap = new Map(filteredRecipients.map(r => [r.phone, r]));
      const { data: dispatchData } = await supabase
        .from('dispatch_history')
        .insert({
          template_name: selectedTemplate.name,
          campaign_name: campaignName.trim() || null,
          template_language: selectedTemplate.language,
          whatsapp_number_id: selectedNumber,
          audience_source: audienceSource,
          audience_filters: {
            rfm: rfmFilter, state: stateFilter, city: cityFilter,
            ddd: dddFilter, region: regionFilter, campaign: leadCampaignFilter,
          } as any,
          total_recipients: 0,
          rendered_message: renderedMessage || null,
          variables_config: variables as any,
          force_resend: forceResend,
          track_clicks: trackClicks,
          // Create in a HOLDING status first. The dispatch must NOT be visible to
          // the orchestrator/worker until every recipient row is inserted, otherwise
          // a partial set could be picked up (and prematurely finalized).
          status: 'scheduled_paused',
          template_components: selectedTemplate.components as any,
          has_dynamic_vars: hasDynamicVars,
          header_media_url: headerMediaUrl || null,
          template_category: gateResultRef.current?.category || selectedTemplate.category || 'MARKETING',
        } as any)
        .select('id')
        .single();
      dispatchId = dispatchData?.id || null;

      // Enfileira via motor de cotas (única entrada permitida em dispatch_recipients).
      if (dispatchId) {
        const guardResult = await enqueueRecipientsGuarded(
          dispatchId,
          phones,
          recipientMap,
          tipoComunicacao,
          'meta_cloud',
        );
        if (!guardResult) throw new Error('tipo_comunicacao obrigatório');
        if (guardResult.inserted === 0) {
          toast.error("Nenhum destinatário elegível — motor de cota bloqueou todos. Verifique tipo de comunicação e classificações.");
          notifyQuotaBlocked(guardResult.excludedTotal, guardResult.excludedByReason);
          await supabase.from('dispatch_history').update({ status: 'failed' } as any).eq('id', dispatchId);
          setIsSending(false);
          return;
        }
        setSendProgress({ sent: 0, total: guardResult.inserted, failed: 0 });
        toast.success(`✅ ${guardResult.inserted} destinatários enfileirados (motor de cota aplicado).`);
        notifyQuotaBlocked(guardResult.excludedTotal, guardResult.excludedByReason);

        // Administrador marcou "será cobrado como marketing": a autorização vale só para ESTE disparo e é gravada
        // antes de ativar, para o servidor já encontrá-la na primeira conferência.
        if (gateResultRef.current?.authorizeMarketing) {
          const authErr = await setMarketingAuthorization({ kind: 'dispatch', id: dispatchId }, selectedTemplate.name, true);
          if (authErr) toast.error(`Autorização de marketing não gravada: ${authErr}`);
        }

        // Só agora ativa — os destinatários elegíveis já estão inseridos pela RPC.
        const { error: actErr } = await supabase
          .from('dispatch_history')
          .update({ status: 'sending', started_at: new Date().toISOString(), processing_batch: false, total_recipients: guardResult.inserted } as any)
          .eq('id', dispatchId);
        if (actErr) throw actErr;
      }
    } catch (err) {
      console.error('Error saving dispatch history:', err);
      toast.error("Erro ao salvar histórico de disparo");
      setIsSending(false);
      return;
    }

    if (!dispatchId) {
      toast.error("Erro ao criar disparo");
      setIsSending(false);
      return;
    }

    // Trigger background Edge Function
    try {
      setActiveDispatchId(dispatchId);
      startPolling(dispatchId);

      const { data, error } = await supabase.functions.invoke('vps-dispatch-proxy', {
        body: { dispatchId },
      });

      if (error || data?.error) {
        await supabase
          .from('dispatch_history')
          .update({ status: 'failed', processing_batch: false } as any)
          .eq('id', dispatchId);
        toast.error(`Erro ao iniciar disparo: ${data?.error || error?.message || 'falha no backend'}`);
        return;
      }

      toast.success("🚀 Disparo iniciado em background! Você pode fechar esta aba.");
    } catch (err) {
      console.error('Error triggering dispatch:', err);
      await supabase
        .from('dispatch_history')
        .update({ status: 'failed', processing_batch: false } as any)
        .eq('id', dispatchId);
      toast.error("Erro ao iniciar disparo em background");
    }
  };

  // Cancel dispatch
  const handleCancelDispatch = async () => {
    if (!activeDispatchId) return;
    await supabase.from('dispatch_history').update({ status: 'cancelled' }).eq('id', activeDispatchId);
    toast.info("Solicitação de cancelamento enviada...");
  };

  // Save as scheduled or paused (no immediate send)
  const handleSaveScheduledOrPaused = async (mode: 'schedule' | 'paused') => {
    if (!selectedTemplate || !selectedNumber) return;
    if (!tipoComunicacao) {
      toast.error("Escolha o tipo de comunicação (obrigatório).");
      return;
    }

    if (mode === 'schedule' && !scheduledDate) {
      toast.error("Defina a data e hora do agendamento");
      return;
    }

    if (editDispatchId && lockedRecipientCount !== null) {
      if (savingScheduledRef.current) return;
      savingScheduledRef.current = true;
      try {
        const patch: Record<string, any> = {
          template_name: selectedTemplate.name,
          campaign_name: campaignName.trim() || null,
          template_language: selectedTemplate.language,
          rendered_message: renderedMessage || null,
          variables_config: variables as any,
          track_clicks: trackClicks,
          template_components: selectedTemplate.components as any,
          has_dynamic_vars: hasDynamicVars,
          header_media_url: headerMediaUrl || null,
        };
        if (scheduledDate) patch.scheduled_at = new Date(scheduledDate).toISOString();
        const { error } = await supabase.from('dispatch_history').update(patch as any).eq('id', editDispatchId);
        if (error) throw error;
        toast.success(`✅ Disparo atualizado — lista mantida (${lockedRecipientCount} destinatários)`);
        setEditDispatchId(null);
        setLockedRecipientCount(null);
        setScheduleMode('none');
        setScheduledDate('');
        setHistoryKey(k => k + 1);
      } catch (err) {
        console.error('Error updating dispatch:', err);
        toast.error("Erro ao salvar disparo");
      } finally {
        savingScheduledRef.current = false;
      }
      return;
    }

    const allPhones = [...selectedPhones];
    if (allPhones.length === 0) {
      toast.error("Selecione pelo menos um destinatário");
      return;
    }

    // Block re-entrancy (double-click / duplicate invoke) while a save is running.
    if (savingScheduledRef.current) {
      toast.info("Salvamento já em andamento…");
      return;
    }
    savingScheduledRef.current = true;

    const status = mode === 'schedule' ? 'scheduled' : 'scheduled_paused';
    const recipientMap = new Map(filteredRecipients.map(r => [r.phone, r]));

    try {
      const insertData: Record<string, any> = {
        template_name: selectedTemplate.name,
        campaign_name: campaignName.trim() || null,
        template_language: selectedTemplate.language,
        whatsapp_number_id: selectedNumber,
        audience_source: audienceSource,
        audience_filters: {
          rfm: rfmFilter, state: stateFilter, city: cityFilter,
          ddd: dddFilter, region: regionFilter, campaign: leadCampaignFilter,
        } as any,
        // Começa em 0: o número real da "Lista" é gravado pelo motor de cota
        // (enqueue_dispatch_recipients_guarded) depois de aplicar as regras.
        total_recipients: 0,
        rendered_message: renderedMessage || null,
        variables_config: variables as any,
        force_resend: forceResend,
        track_clicks: trackClicks,
        status,
        template_components: selectedTemplate.components as any,
        has_dynamic_vars: hasDynamicVars,
        header_media_url: headerMediaUrl || null,
        template_category: selectedTemplate.category || 'MARKETING',
      };

      if (mode === 'schedule') {
        insertData.scheduled_at = new Date(scheduledDate).toISOString();
      }

      let dispatchId: string;
      if (editDispatchId) {
        // UPDATE existing dispatch
        const { error: updErr } = await supabase
          .from('dispatch_history')
          .update(insertData as any)
          .eq('id', editDispatchId);
        if (updErr) throw updErr;
        dispatchId = editDispatchId;

        // Replace recipients: delete old, then insert new. The delete MUST
        // succeed before we re-insert — otherwise the previous batch would stay
        // and every recipient would be enqueued (and messaged) twice.
        const { error: delErr } = await supabase
          .from('dispatch_recipients')
          .delete()
          .eq('dispatch_id', dispatchId);
        if (delErr) throw delErr;
      } else {
        const { data: dispatchData, error: dispErr } = await supabase
          .from('dispatch_history')
          .insert(insertData as any)
          .select('id')
          .single();
        if (dispErr || !dispatchData) throw dispErr || new Error('Failed to create dispatch');
        dispatchId = dispatchData.id;
      }

      // Enfileira via motor de cotas (única entrada permitida).
      const guardResult = await enqueueRecipientsGuarded(
        dispatchId,
        allPhones,
        recipientMap,
        tipoComunicacao,
        'meta_cloud',
      );
      if (!guardResult) throw new Error('tipo_comunicacao obrigatório');
      if (guardResult.inserted === 0) {
        toast.error("Motor de cota bloqueou todos os destinatários. Ajuste tipo de comunicação ou público.");
        notifyQuotaBlocked(guardResult.excludedTotal, guardResult.excludedByReason);
        throw new Error('quota_zero');
      }

      // Garante que a "Lista" exibida no relatório = elegíveis pós-motor de cota.
      await supabase
        .from('dispatch_history')
        .update({ total_recipients: guardResult.inserted } as any)
        .eq('id', dispatchId);



      if (editDispatchId) {
        toast.success(`✅ Disparo atualizado — ${guardResult.inserted} destinatários na lista`);
      } else if (mode === 'schedule') {
        toast.success(`📅 Disparo agendado (${guardResult.inserted} destinatários) para ${new Date(scheduledDate).toLocaleString('pt-BR')}`);
      } else {
        toast.success(`⏸️ Disparo salvo pausado — ${guardResult.inserted} destinatários na lista`);
      }
      notifyQuotaBlocked(guardResult.excludedTotal, guardResult.excludedByReason);

      setEditDispatchId(null);
      setScheduleMode('none');
      setScheduledDate('');
      setHistoryKey(k => k + 1);
    } catch (err) {
      console.error('Error saving scheduled dispatch:', err);
      toast.error("Erro ao salvar disparo");
    } finally {
      savingScheduledRef.current = false;
    }
  };

  // Open the split dialog, initializing one row per part (default: all paused).
  const openSplitDialog = () => {
    const n = Math.max(2, Math.min(10, Number(splitCount) || 2));
    setSplitParts(Array.from({ length: n }, () => ({ mode: 'paused' as const, date: '' })));
    setSplitDialogOpen(true);
  };

  // Deterministic round-robin split so every part is a comparable sample of the
  // audience (same RFM/region/DDD mix) — ideal for testing the same template at
  // different times. Slices are disjoint (a phone appears in exactly one part).
  const splitPhonesRoundRobin = (phones: string[], n: number): string[][] => {
    const parts: string[][] = Array.from({ length: n }, () => []);
    const sorted = [...phones].sort();
    sorted.forEach((p, i) => parts[i % n].push(p));
    return parts;
  };

  // Save the audience split into N independent dispatches (one per part). Each
  // part is a normal dispatch: it can be scheduled or left paused for manual
  // trigger, and (crucially) keeps its own variables_config, so each part prompts
  // for its own external field value at trigger time (fresh live link per part).
  const handleSaveSplitDispatch = async () => {
    if (!selectedTemplate || !selectedNumber) return;
    if (!tipoComunicacao) {
      toast.error("Escolha o tipo de comunicação (obrigatório).");
      return;
    }
    const n = splitParts.length;
    if (n < 2) return;


    const allPhones = [...selectedPhones];
    if (allPhones.length === 0) {
      toast.error("Selecione pelo menos um destinatário");
      return;
    }
    for (let i = 0; i < splitParts.length; i++) {
      if (splitParts[i].mode === 'schedule' && !splitParts[i].date) {
        toast.error(`Defina a data e hora da Parte ${i + 1}`);
        return;
      }
    }

    if (savingScheduledRef.current) {
      toast.info("Salvamento já em andamento…");
      return;
    }
    savingScheduledRef.current = true;
    setSavingSplit(true);

    const recipientMap = new Map(filteredRecipients.map(r => [r.phone, r]));
    const slices = splitPhonesRoundRobin(allPhones, n);
    const baseName = campaignName.trim() || selectedTemplate.name;

    try {
      let created = 0;
      for (let i = 0; i < n; i++) {
        const part = splitParts[i];
        const slicePhones = slices[i];
        if (slicePhones.length === 0) continue;

        const status = part.mode === 'schedule' ? 'scheduled' : 'scheduled_paused';
        const insertData: Record<string, any> = {
          template_name: selectedTemplate.name,
          campaign_name: `${baseName} — Parte ${i + 1}/${n}`,
          template_language: selectedTemplate.language,
          whatsapp_number_id: selectedNumber,
          audience_source: audienceSource,
          audience_filters: {
            rfm: rfmFilter, state: stateFilter, city: cityFilter,
            ddd: dddFilter, region: regionFilter, campaign: leadCampaignFilter,
          } as any,
          total_recipients: 0,
          rendered_message: renderedMessage || null,
          variables_config: variables as any,
          force_resend: forceResend,
          track_clicks: trackClicks,
          status,
          template_components: selectedTemplate.components as any,
          has_dynamic_vars: hasDynamicVars,
          header_media_url: headerMediaUrl || null,
          template_category: selectedTemplate.category || 'MARKETING',
        };
        if (part.mode === 'schedule') {
          insertData.scheduled_at = new Date(part.date).toISOString();
        }

        const { data: dispatchData, error: dispErr } = await supabase
          .from('dispatch_history')
          .insert(insertData as any)
          .select('id')
          .single();
        if (dispErr || !dispatchData) throw dispErr || new Error('Failed to create dispatch');
        const dispatchId = dispatchData.id;

        const guardResult = await enqueueRecipientsGuarded(
          dispatchId,
          slicePhones,
          recipientMap,
          tipoComunicacao,
          'meta_cloud',
        );
        if (!guardResult) throw new Error('tipo_comunicacao obrigatório');
        if (guardResult.inserted === 0) {
          console.warn(`Parte ${i + 1}: motor bloqueou todos os destinatários — dispatch criado vazio`);
        }
        await supabase
          .from('dispatch_history')
          .update({ total_recipients: guardResult.inserted } as any)
          .eq('id', dispatchId);
        created++;
      }

      toast.success(`✅ Público dividido em ${created} disparos — gerencie cada parte no histórico`);
      setSplitDialogOpen(false);
      setScheduleMode('none');
      setHistoryKey(k => k + 1);
    } catch (err) {
      console.error('Error saving split dispatch:', err);
      toast.error("Erro ao salvar disparo dividido");
    } finally {
      savingScheduledRef.current = false;
      setSavingSplit(false);
    }
  };



  // Handle duplicate from history
  const handleDuplicate = useCallback((data: DuplicateDispatchData) => {
    // Track edit mode (update existing dispatch instead of creating a new one)
    setEditDispatchId(data.edit_dispatch_id || null);
    setCampaignName(data.campaign_name || "");
    const locked = data.edit_dispatch_id && data.existing_recipients_count ? data.existing_recipients_count : null;
    setLockedRecipientCount(locked);
    if (data.tipo_comunicacao) setTipoComunicacao(data.tipo_comunicacao as TipoComunicacao);
    if (data.track_clicks !== null && data.track_clicks !== undefined) setTrackClicks(!!data.track_clicks);
    if (data.edit_dispatch_id && data.scheduled_at) {
      const d = new Date(data.scheduled_at);
      const pad = (n: number) => String(n).padStart(2, '0');
      setScheduledDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }

    // Set WhatsApp number
    if (data.whatsapp_number_id) {
      setSelectedNumber(data.whatsapp_number_id);
    }

    // Set audience source & filters
    if (data.audience_source) {
      setAudienceSource(data.audience_source as 'crm' | 'leads' | 'both' | 'ravena' | 'orphans');
    }
    if (data.audience_filters) {
      const f = data.audience_filters;
      if (f.rfm) setRfmFilter(f.rfm);
      if (f.state) setStateFilter(f.state);
      if (f.city) setCityFilter(f.city);
      if (f.ddd) setDddFilter(f.ddd);
      if (f.region) setRegionFilter(f.region);
      if (f.campaign) setLeadCampaignFilter(f.campaign);
    }

    // Set variables config
    if (data.variables_config && typeof data.variables_config === 'object') {
      setVariables(data.variables_config as Record<string, { mode: string; staticValue: string }>);
    }

    // Set other options
    setForceResend(data.force_resend || false);
    if (data.header_media_url) setHeaderMediaUrl(data.header_media_url);

    // Pre-select recipients from the original dispatch
    if (data.recipients && data.recipients.length > 0) {
      const phones = new Set(data.recipients.map(r => r.phone.replace(/\D/g, '')));
      setSelectedPhones(phones);
      setSelectAll(false);
    }

    // Find and select the template by name (after templates are loaded)
    if (data.template_name && templates.length > 0) {
      const tpl = templates.find(t => t.name === data.template_name);
      if (tpl) setSelectedTemplate(tpl);
    }

    // If templates haven't loaded yet, store the name to match later
    if (data.template_name) {
      pendingTemplateName.current = data.template_name;
    }

    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [templates]);

  const pendingTemplateName = useRef<string | null>(null);

  // Auto-select template when templates load and there's a pending duplicate
  useEffect(() => {
    if (pendingTemplateName.current && templates.length > 0) {
      const tpl = templates.find(t => t.name === pendingTemplateName.current);
      if (tpl) {
        setSelectedTemplate(tpl);
        pendingTemplateName.current = null;
      }
    }
  }, [templates]);

  const selectedCount = selectedPhones.size;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold flex items-center gap-2">
            <Send className="h-4 w-4" />
            Disparador de Templates em Massa
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Selecione um template, configure variáveis e dispare para sua audiência
          </p>
        </div>
        <Select value={selectedNumber} onValueChange={setSelectedNumber}>
          <SelectTrigger className="w-[260px] h-9 text-xs">
            <Phone className="h-3.5 w-3.5 mr-1" />
            <SelectValue placeholder="Selecionar número de WhatsApp" />
          </SelectTrigger>
          <SelectContent>
            {numbers.filter(num => !!num.phone_number_id).map(num => (
              <SelectItem key={num.id} value={num.id}>{num.label} - {num.phone_display}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <TouchLimitsReference />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">

        <Card className="lg:col-span-1">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Zap className="h-4 w-4" />
              1. Template & Variáveis
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Template selector */}
            <div className="space-y-2">
              <Label className="text-xs">Template aprovado</Label>
              {isLoadingTemplates ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground py-4 justify-center">
                  <Loader2 className="h-4 w-4 animate-spin" />Carregando...
                </div>
              ) : (
                <Select
                  value={selectedTemplate?.name || ""}
                  onValueChange={name => {
                    const t = templates.find(t => t.name === name);
                    setSelectedTemplate(t || null);
                    setVariables({});
                    setHeaderMediaUrl("");
                  }}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue placeholder="Selecione um template" />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map(t => (
                      <SelectItem key={t.id} value={t.name} className="text-xs">
                        {t.name} ({categoryInfo(t.category).label})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button variant="ghost" size="sm" className="h-6 text-[10px] gap-1" onClick={fetchTemplates}>
                <RefreshCw className="h-3 w-3" />Atualizar
              </Button>
            </div>

            {/* Variables */}
            {templateVariables.length > 0 && (
              <div className="space-y-3">
                <Label className="text-xs font-medium">Variáveis</Label>
                {templateVariables.map(v => {
                  const vc = variables[v.key] || { mode: '__static__', staticValue: '' };
                  return (
                    <div key={v.key} className="space-y-1.5 p-2 rounded-md border bg-muted/20">
                      <Label className="text-[10px] text-muted-foreground">
                        {v.component} - {`{{${v.index}}}`}
                      </Label>
                      <Select
                        value={vc.mode}
                        onValueChange={mode => setVariables(prev => ({
                          ...prev,
                          [v.key]: { mode, staticValue: prev[v.key]?.staticValue || '' },
                        }))}
                      >
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {DYNAMIC_VARIABLE_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value} className="text-xs">
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {vc.mode === '__static__' && (
                        <Input
                          className="h-7 text-xs"
                          placeholder={`Texto fixo para {{${v.index}}}`}
                          value={vc.staticValue}
                          onChange={e => setVariables(prev => ({
                            ...prev,
                            [v.key]: { ...prev[v.key], staticValue: e.target.value },
                          }))}
                        />
                      )}
                      {vc.mode === '__external__' && (
                        <div className="space-y-1">
                          <Input
                            className="h-7 text-xs"
                            placeholder="Nome do campo (ex.: Link da live)"
                            value={vc.staticValue}
                            onChange={e => setVariables(prev => ({
                              ...prev,
                              [v.key]: { ...prev[v.key], staticValue: e.target.value },
                            }))}
                          />
                          <p className="text-[10px] text-muted-foreground">
                            🔗 O valor será pedido no momento em que você clicar em "Disparar" no histórico.
                          </p>
                        </div>
                      )}
                      {vc.mode === '__composed__' && (
                        <div className="space-y-1">
                          <Input
                            id={`compose-${v.key}`}
                            className="h-7 text-xs"
                            placeholder="Ex.: {{cashback_valor}} em compras acima de {{cashback_minimo}}"
                            value={vc.staticValue}
                            onChange={e => setVariables(prev => ({
                              ...prev,
                              [v.key]: { ...prev[v.key], staticValue: e.target.value },
                            }))}
                          />
                          <div className="flex flex-wrap gap-1">
                            {COMPOSE_TOKENS.map(t => (
                              <button
                                key={t.token}
                                type="button"
                                className="text-[10px] px-1.5 py-0.5 rounded border bg-background hover:bg-secondary"
                                onClick={() => {
                                  const el = document.getElementById(`compose-${v.key}`) as HTMLInputElement | null;
                                  setVariables(prev => {
                                    const cur = prev[v.key]?.staticValue || '';
                                    const pos = el?.selectionStart ?? cur.length;
                                    return { ...prev, [v.key]: { ...prev[v.key], mode: '__composed__', staticValue: cur.slice(0, pos) + t.token + cur.slice(pos) } };
                                  });
                                }}
                              >
                                + {t.label}
                              </button>
                            ))}
                          </div>
                          <p className="text-[10px] text-muted-foreground">
                            Cada cliente recebe o texto com os próprios dados. Sem cashback ativo, o valor sai como R$ 0,00.
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
                {hasDynamicVars && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" />
                    Variáveis dinâmicas: cada destinatário receberá dados personalizados
                  </p>
                )}
              </div>
            )}

            {/* Header Media (IMAGE/VIDEO/DOCUMENT) */}
            {headerComponent && headerComponent.format && headerComponent.format !== 'TEXT' && (
              <div className="space-y-2 p-2 rounded-md border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/20">
                <Label className="text-xs font-medium flex items-center gap-1">
                  📎 Header ({headerComponent.format})
                </Label>
                <div className="flex gap-1.5">
                  <Input
                    className="h-7 text-xs flex-1"
                    placeholder={`URL da ${headerComponent.format === 'IMAGE' ? 'imagem' : headerComponent.format === 'VIDEO' ? 'vídeo' : 'documento'}...`}
                    value={headerMediaUrl}
                    onChange={e => setHeaderMediaUrl(e.target.value)}
                  />
                  <input ref={headerUploadRef} type="file" className="hidden" accept={headerComponent.format === 'IMAGE' ? 'image/*' : headerComponent.format === 'VIDEO' ? 'video/*' : '*/*'} onChange={handleHeaderFileUpload} />
                  <Button variant="outline" size="sm" className="h-7 px-2 text-[10px] gap-1 shrink-0" onClick={() => headerUploadRef.current?.click()} disabled={uploadingHeaderFile}>
                    {uploadingHeaderFile ? <Loader2 className="h-3 w-3 animate-spin" /> : <Paperclip className="h-3 w-3" />}
                    Upload
                  </Button>
                </div>
                {headerMediaUrl && headerComponent.format === 'IMAGE' && (
                  <img src={headerMediaUrl} alt="Header preview" className="max-h-24 rounded object-cover" />
                )}
                <p className="text-[10px] text-muted-foreground">
                  Envie um arquivo ou cole a URL pública da mídia
                </p>
              </div>
            )}

            {/* Carousel cards — weekly images + text variables */}
            {isCarousel && (
              <div className="space-y-2 p-2 rounded-md border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/20">
                <Label className="text-xs font-medium flex items-center gap-1">
                  🖼️ Cards do carrossel ({carouselCards.length}) — conteúdo desta semana
                </Label>
                <p className="text-[10px] text-muted-foreground">
                  Envie a imagem da semana de cada card (diferente da imagem de aprovação) e preencha as variáveis.
                </p>
                {carouselCards.map((_, i) => {
                  const imgUrl = variables[`card_${i}_image`]?.staticValue || '';
                  const cbVars = cardBodyVarNumbers(i);
                  return (
                    <div key={i} className="space-y-1.5 p-2 rounded-md border bg-background">
                      <Label className="text-[10px] font-medium">Card {i + 1}</Label>
                      <div className="flex gap-1.5">
                        <Input
                          className="h-7 text-xs flex-1"
                          placeholder="URL da imagem da semana..."
                          value={imgUrl}
                          onChange={e => setVariables(prev => ({ ...prev, [`card_${i}_image`]: { mode: '__static__', staticValue: e.target.value } }))}
                        />
                        <input ref={el => { cardUploadRefs.current[i] = el; }} type="file" className="hidden" accept="image/*" onChange={e => handleCardFileUpload(i, e)} />
                        <Button variant="outline" size="sm" className="h-7 px-2 text-[10px] gap-1 shrink-0" onClick={() => cardUploadRefs.current[i]?.click()} disabled={uploadingCardIdx === i}>
                          {uploadingCardIdx === i ? <Loader2 className="h-3 w-3 animate-spin" /> : <Paperclip className="h-3 w-3" />}
                          Upload
                        </Button>
                      </div>
                      {imgUrl && <img src={imgUrl} alt={`Card ${i + 1}`} className="max-h-24 rounded object-cover" />}
                      {cbVars.map(n => (
                        <Input
                          key={`cb-${i}-${n}`}
                          className="h-7 text-xs"
                          placeholder={`Texto da variável {{${n}}} do card ${i + 1}`}
                          value={variables[`card_${i}_body_${n}`]?.staticValue || ''}
                          onChange={e => setVariables(prev => ({ ...prev, [`card_${i}_body_${n}`]: { mode: '__static__', staticValue: e.target.value } }))}
                        />
                      ))}
                      {cardUrlButtons(i).map(({ b, idx }) => (
                        <Input
                          key={`cbtn-${i}-${idx}`}
                          className="h-7 text-xs"
                          placeholder={`Sufixo do botão "${b.text}" (URL)`}
                          value={variables[`card_${i}_button_url_${idx}`]?.staticValue || ''}
                          onChange={e => setVariables(prev => ({ ...prev, [`card_${i}_button_url_${idx}`]: { mode: '__static__', staticValue: e.target.value } }))}
                        />
                      ))}
                      {cardQuickReplyButtons(i).length > 0 && (
                        <Input
                          className="h-7 text-xs border-amber-300 dark:border-amber-700"
                          placeholder={`Produto deste card (ex: Tênis Run X) — aparece pro vendedor`}
                          value={variables[`card_${i}_product_name`]?.staticValue || ''}
                          onChange={e => setVariables(prev => ({ ...prev, [`card_${i}_product_name`]: { mode: '__static__', staticValue: e.target.value } }))}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}


            {templateButtons.filter((b: any) => b.type === 'URL' && b.url?.includes('{{')).length > 0 && (
              <div className="space-y-2 p-2 rounded-md border border-green-200 dark:border-green-800 bg-green-50/50 dark:bg-green-950/20">
                <Label className="text-xs font-medium flex items-center gap-1">
                  🔗 Botões URL com variável
                </Label>
                {templateButtons.filter((b: any) => b.type === 'URL' && b.url?.includes('{{')).map((btn: any, idx: number) => (
                  <div key={idx} className="space-y-1">
                    <Label className="text-[10px] text-muted-foreground">{btn.text} — {btn.url}</Label>
                    <Input
                      className="h-7 text-xs"
                      placeholder="Sufixo da URL dinâmica..."
                      value={variables[`button_url_${idx}`]?.staticValue || ''}
                      onChange={e => setVariables(prev => ({
                        ...prev,
                        [`button_url_${idx}`]: { mode: '__static__', staticValue: e.target.value },
                      }))}
                    />
                  </div>
                ))}
              </div>
            )}

            {/* Buttons preview */}
            {templateButtons.length > 0 && (
              <div className="space-y-1">
                <Label className="text-[10px] text-muted-foreground">Botões do template:</Label>
                <div className="flex flex-wrap gap-1">
                  {templateButtons.map((b: any, i: number) => (
                    <Badge key={i} variant="outline" className="text-[9px]">
                      {b.type === 'QUICK_REPLY' ? '↩️' : b.type === 'URL' ? '🔗' : '📞'} {b.text}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* Preview */}
            {selectedTemplate && (
              <div className="space-y-2">
                <Label className="text-xs font-medium flex items-center gap-1">
                  <Eye className="h-3 w-3" />Preview
                </Label>
                {headerMediaUrl && headerComponent?.format === 'IMAGE' && (
                  <img src={headerMediaUrl} alt="Header" className="rounded-lg max-h-32 w-full object-cover" />
                )}
                <div className="bg-[#dcf8c6] dark:bg-[#005c4b] rounded-lg p-3 text-sm whitespace-pre-wrap">
                  {renderedMessage || "Selecione um template"}
                </div>
                {isCarousel && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {carouselCards.map((card, i) => {
                      const cardBody = card.components.find(c => (c.type || '').toUpperCase() === 'BODY');
                      const cardBtns = card.components.find(c => (c.type || '').toUpperCase() === 'BUTTONS')?.buttons || [];
                      const imgUrl = variables[`card_${i}_image`]?.staticValue || '';
                      return (
                        <div key={i} className="w-40 shrink-0 rounded-md border bg-background overflow-hidden">
                          {imgUrl ? (
                            <img src={imgUrl} alt={`Card ${i + 1}`} className="h-20 w-full object-cover" />
                          ) : (
                            <div className="h-20 bg-muted flex items-center justify-center text-muted-foreground text-[10px]">Sem imagem</div>
                          )}
                          <div className="p-2">
                            <p className="text-[11px] whitespace-pre-wrap line-clamp-3">{cardBody?.text || ''}</p>
                            {cardBtns.length > 0 && (
                              <div className="mt-1 space-y-0.5 border-t pt-1">
                                {cardBtns.map((b: any, bi: number) => (
                                  <p key={bi} className="text-[10px] text-center text-primary font-medium truncate">{b.text}</p>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}


            <Separator />

            {/* Test send */}
            <div className="space-y-2">
              <Label className="text-xs font-medium flex items-center gap-1">
                <TestTube className="h-3 w-3" />Envio de Teste
              </Label>
              <div className="flex gap-2">
                <Input
                  className="h-8 text-xs flex-1"
                  placeholder="55 33 99999-9999"
                  value={testPhone}
                  onChange={e => setTestPhone(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 text-xs"
                  onClick={handleTestSend}
                  disabled={isTesting || !selectedTemplate}
                >
                  {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  Testar
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Envie para um número de teste antes do disparo em massa
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Column 2: Audience Selection */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Users className="h-4 w-4" />
                2. Audiência
              </span>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="text-xs">
                  {audienceLoaded ? `${filteredRecipients.length} disponíveis` : 'Audiência não carregada'}
                </Badge>
                <Badge className="text-xs bg-primary">
                  {lockedRecipientCount !== null ? `${lockedRecipientCount} na lista` : `${selectedCount} selecionados`}
                </Badge>
              </div>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {lockedRecipientCount !== null && (
              <div className="rounded-md border border-primary/40 bg-primary/10 p-3 text-xs space-y-1">
                <p className="font-medium">Público já resolvido: {lockedRecipientCount.toLocaleString('pt-BR')} destinatários (somente leitura)</p>
                <p className="text-muted-foreground">
                  Ao salvar, a lista e os códigos de rastreamento continuam iguais. Filtros e seleção abaixo são ignorados
                  — só mudam imagem, horário, variáveis e nome. Para trocar o público use "Recalcular público" (gera lista nova).
                </p>
              </div>
            )}
            {/* Público salvo (campanha_publicos) — filtro adicional final */}
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-blue-200 bg-blue-50/50 p-2">
              <span className="text-xs font-medium text-blue-800">Público salvo:</span>
              <SavedAudiencePicker
                activeId={savedAudienceMeta?.id ?? null}
                onApply={(suffixes, meta, phoneEntries) => {
                  setSavedAudienceSuffixes(suffixes);
                  setSavedAudienceMeta(meta);
                  if (phoneEntries && phoneEntries.length > 0) {
                    const list: Recipient[] = phoneEntries.map((entry) => {
                      const phone = String(entry.phone).replace(/\D/g, '');
                      const fullName = String(entry.name || '').trim();
                      const parts = fullName.split(/\s+/).filter(Boolean);
                      const firstName = parts[0] || '';
                      const lastName = parts.slice(1).join(' ');
                      return {
                        phone,
                        name: fullName || phone,
                        firstName,
                        lastName,
                        source: 'lead' as any,
                      };
                    });
                    setPhoneListRecipients(list);
                  } else {
                    setPhoneListRecipients(null);
                  }
                }}
              />
              {savedAudienceMeta && (
                <Badge variant="secondary" className="text-[10px]">
                  {phoneListRecipients ? "Lista fixa" : "Restringindo a"} "{savedAudienceMeta.nome}" ({savedAudienceSuffixes?.size ?? 0} contatos)
                </Badge>
              )}

              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-7 gap-1 text-xs"
                onClick={() => setSaveAudienceOpen(true)}
              >
                <Save className="h-3 w-3" /> Salvar filtros atuais como público
              </Button>
            </div>

            {/* Source tabs */}
            <div className="flex gap-2">

              {[
                { value: 'crm' as const, label: 'Clientes CRM', icon: Users },
                { value: 'leads' as const, label: 'Leads Captados', icon: FileSpreadsheet },
                { value: 'both' as const, label: 'Ambos', icon: Zap },
                { value: 'ravena' as const, label: '🌸 Ravena', icon: Store },
                { value: 'orphans' as const, label: '👥 Base Órfãos', icon: Crown },

              ].map(s => (
                <Button
                  key={s.value}
                  variant={audienceSource === s.value ? 'default' : 'outline'}
                  size="sm"
                  className="gap-1 text-xs"
                  onClick={() => { setAudienceSource(s.value); setSelectAll(false); setSelectedPhones(new Set()); }}
                >
                  <s.icon className="h-3 w-3" />{s.label}
                </Button>
              ))}
              <Button variant="ghost" size="sm" className="gap-1 text-xs ml-auto" onClick={fetchAudience} disabled={isLoadingAudience}>
                <RefreshCw className={`h-3 w-3 ${isLoadingAudience ? 'animate-spin' : ''}`} />
              </Button>
            </div>

            {/* Saved presets */}
            {savedPresets.length > 0 && (
              <div className="flex flex-wrap gap-1 items-center">
                <Bookmark className="h-3 w-3 text-muted-foreground" />
                {savedPresets.map(p => (
                  <Badge key={p.id} variant="outline" className="cursor-pointer gap-1 text-[10px] hover:bg-secondary" onClick={() => loadPreset(p)}>
                    {(p.value as any)?.name || 'Filtro'}
                  </Badge>
                ))}
              </div>
            )}

            {/* Filters */}
            <div className="flex flex-wrap gap-2">
              {(audienceSource === 'crm' || audienceSource === 'both') && (
                <>
                  <Select value={rfmFilter} onValueChange={v => { setRfmFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[160px] h-8 text-xs"><Crown className="h-3 w-3 mr-1" /><SelectValue placeholder="Segmento RFM" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos Segmentos</SelectItem>
                      {uniqueSegments.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={storeFilter} onValueChange={v => { setStoreFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[150px] h-8 text-xs"><Store className="h-3 w-3 mr-1" /><SelectValue placeholder="Loja" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todas Lojas</SelectItem>
                      {storesList.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={sellerFilter} onValueChange={v => { setSellerFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[150px] h-8 text-xs"><Users className="h-3 w-3 mr-1" /><SelectValue placeholder="Vendedora" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todas Vendedoras</SelectItem>
                      {sellersList.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={stateFilter} onValueChange={v => { setStateFilter(v); setCityFilter('all'); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[130px] h-8 text-xs"><MapPin className="h-3 w-3 mr-1" /><SelectValue placeholder="Estado" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos Estados</SelectItem>
                      {uniqueStates.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={cityFilter} onValueChange={v => { setCityFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[150px] h-8 text-xs"><SelectValue placeholder="Cidade" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todas Cidades</SelectItem>
                      {uniqueCities.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={dddFilter} onValueChange={v => { setDddFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[110px] h-8 text-xs"><Phone className="h-3 w-3 mr-1" /><SelectValue placeholder="DDD" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos DDDs</SelectItem>
                      {uniqueDdds.map(d => <SelectItem key={d} value={d}>DDD {d}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={regionFilter} onValueChange={v => { setRegionFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[140px] h-8 text-xs"><SelectValue placeholder="Região" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todas Regiões</SelectItem>
                      <SelectItem value="local">🏪 Loja Física</SelectItem>
                      <SelectItem value="online">🌐 Online</SelectItem>
                    </SelectContent>
                  </Select>
                  {crmUniqueTags.length > 0 && (
                    <Select value={crmTagFilter} onValueChange={v => { setCrmTagFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                      <SelectTrigger className="w-[140px] h-8 text-xs"><Filter className="h-3 w-3 mr-1" /><SelectValue placeholder="Tags" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">Todas Tags</SelectItem>
                        {crmUniqueTags.map(t => <SelectItem key={t} value={t}>🏷️ {t}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                  <Select value={topN} onValueChange={v => { setTopN(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[130px] h-8 text-xs"><Crown className="h-3 w-3 mr-1" /><SelectValue placeholder="Top N" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos</SelectItem>
                      <SelectItem value="10">Top 10</SelectItem>
                      <SelectItem value="20">Top 20</SelectItem>
                      <SelectItem value="50">Top 50</SelectItem>
                      <SelectItem value="100">Top 100</SelectItem>
                      <SelectItem value="200">Top 200</SelectItem>
                      <SelectItem value="500">Top 500</SelectItem>
                    </SelectContent>
                  </Select>
                </>
              )}
              {(audienceSource === 'leads' || audienceSource === 'both') && (
                <Select value={leadCampaignFilter} onValueChange={v => { setLeadCampaignFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                  <SelectTrigger className="w-[180px] h-8 text-xs"><FileSpreadsheet className="h-3 w-3 mr-1" /><SelectValue placeholder="Campanha do Lead" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas Campanhas</SelectItem>
                    {leadCampaignTags.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              {audienceSource === 'orphans' && (
                <Select value={orphanGroupFilter} onValueChange={v => { setOrphanGroupFilter(v); setSelectAll(false); setSelectedPhones(new Set()); }}>
                  <SelectTrigger className="w-[220px] h-8 text-xs"><Crown className="h-3 w-3 mr-1" /><SelectValue placeholder="Grupo VIP" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos os grupos</SelectItem>
                    {orphanGroupNames.map(g => <SelectItem key={g} value={g}>{g}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}

              <Input
                className="w-[200px] h-8 text-xs"
                placeholder="Buscar nome ou telefone..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>

            {/* Temperatura de leads — filtro comportamental (independente) */}
            {audienceSource !== 'orphans' && (
              <div className="rounded-md border border-border/60 bg-muted/30 p-2">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    Temperatura {audienceSource === 'leads' || audienceSource === 'both' ? '(leads são cruzados com o CRM pelo telefone)' : ''}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {TEMPERATURES.map((t) => {
                      const inc = tempInclude.has(t);
                      const exc = tempExclude.has(t);
                      const label = t.replace('_', ' ');
                      const cycle = () => {
                        setSelectAll(false); setSelectedPhones(new Set());
                        if (!inc && !exc) {
                          setTempInclude((s) => new Set(s).add(t));
                        } else if (inc) {
                          setTempInclude((s) => { const n = new Set(s); n.delete(t); return n; });
                          setTempExclude((s) => new Set(s).add(t));
                        } else {
                          setTempExclude((s) => { const n = new Set(s); n.delete(t); return n; });
                        }
                      };
                      return (
                        <button
                          key={t}
                          type="button"
                          onClick={cycle}
                          className={`px-2 h-7 rounded-full text-[11px] border transition ${
                            inc ? 'bg-emerald-500/20 border-emerald-500 text-emerald-100'
                              : exc ? 'bg-red-500/20 border-red-500 text-red-100 line-through'
                              : 'border-border text-muted-foreground hover:bg-accent'
                          }`}
                          title={inc ? 'Incluir apenas' : exc ? 'Excluir' : 'Clique para incluir · clique de novo para excluir'}
                        >
                          {inc ? '✓ ' : exc ? '✕ ' : ''}{label}
                        </button>
                      );
                    })}
                    {(tempInclude.size > 0 || tempExclude.size > 0) && (
                      <button
                        type="button"
                        onClick={() => { setTempInclude(new Set()); setTempExclude(new Set()); }}
                        className="px-2 h-7 rounded-full text-[11px] border border-border text-muted-foreground hover:bg-accent"
                      >
                        Limpar
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Grupos VIP — filtro de participação (independente da temperatura) */}
            {audienceSource !== 'orphans' && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-300 flex items-center gap-1">
                    <Crown className="h-3 w-3" />
                    Grupos VIP — participação {vipMemberSuffixes.size > 0 ? `(${vipMemberSuffixes.size} membros identificados)` : '(nenhum membro identificado)'}
                  </div>
                  <Select value={vipMembershipMode} onValueChange={(v) => { setVipMembershipMode(v as any); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[320px] h-8 text-xs bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="any">Sem filtro de Grupos VIP</SelectItem>
                      <SelectItem value="exclude">Excluir quem já está em algum Grupo VIP</SelectItem>
                      <SelectItem value="only">Somente quem já está em algum Grupo VIP</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground pt-0.5">
                    Cruza o telefone (últimos 8 dígitos) com membros dos grupos marcados como VIP na aba Grupos VIP e dos grupos usados como destino em campanhas de grupo.
                  </p>
                </div>
              </div>
            )}

            {/* Live Shopping — quem já comprou em Live */}
            {audienceSource !== 'orphans' && (
              <div className="rounded-md border border-fuchsia-500/40 bg-fuchsia-500/5 p-2">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wide text-fuchsia-600 dark:text-fuchsia-300">
                    Live Shopping — já comprou em Live {liveBuyerSuffixes.size > 0 ? `(${liveBuyerSuffixes.size} clientes identificados)` : '(carregando...)'}
                  </div>
                  <Select value={liveBuyerMode} onValueChange={(v) => { setLiveBuyerMode(v as any); setSelectAll(false); setSelectedPhones(new Set()); }}>
                    <SelectTrigger className="w-[320px] h-8 text-xs bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="any">Sem filtro de Live Shopping</SelectItem>
                      <SelectItem value="only">Somente quem já comprou em Live Shopping</SelectItem>
                      <SelectItem value="exclude">Excluir quem já comprou em Live Shopping</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-[10px] text-muted-foreground pt-0.5">
                    Cruza o telefone (últimos 8 dígitos) com as compras feitas no módulo Eventos {'>'} Live (vendas não canceladas).
                  </p>
                </div>
              </div>
            )}


            {/* Última compra (X dias) — filtro independente por recência */}
            {audienceSource !== 'orphans' && audienceSource !== 'leads' && (
              <div className="rounded-md border border-sky-500/40 bg-sky-500/5 p-2">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wide text-sky-600 dark:text-sky-300">
                    Última compra — recência
                  </div>
                  <div className="flex items-center gap-2">
                    <Select value={lastPurchaseMode} onValueChange={(v) => { setLastPurchaseMode(v as any); setSelectAll(false); setSelectedPhones(new Set()); }}>
                      <SelectTrigger className="w-[320px] h-8 text-xs bg-background">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Sem filtro por última compra</SelectItem>
                        <SelectItem value="include">Somente quem comprou nos últimos X dias</SelectItem>
                        <SelectItem value="exclude">Excluir quem comprou nos últimos X dias</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      type="number"
                      min={1}
                      className="w-[90px] h-8 text-xs"
                      value={lastPurchaseDays}
                      onChange={(e) => setLastPurchaseDays(e.target.value)}
                      disabled={lastPurchaseMode === 'any'}
                    />
                    <span className="text-[11px] text-muted-foreground">dias</span>
                  </div>
                  <p className="text-[10px] text-muted-foreground pt-0.5">
                    Analisa a data da última compra do cliente (CRM/Ravena). Em "Excluir", quem nunca comprou passa; em "Somente", quem nunca comprou é removido.
                  </p>
                </div>
              </div>
            )}


            {/* Date & value filters */}
            {(audienceSource === 'crm' || audienceSource === 'both') && (
              <div className="flex flex-wrap gap-2 items-end">
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Comprou depois de</label>
                  <Input type="date" className="w-[140px] h-8 text-xs" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
                </div>
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Comprou antes de</label>
                  <Input type="date" className="w-[140px] h-8 text-xs" value={dateTo} onChange={e => setDateTo(e.target.value)} />
                </div>
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Ticket min</label>
                  <Input type="number" className="w-[90px] h-8 text-xs" placeholder="R$" value={ticketMin} onChange={e => setTicketMin(e.target.value)} />
                </div>
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Ticket max</label>
                  <Input type="number" className="w-[90px] h-8 text-xs" placeholder="R$" value={ticketMax} onChange={e => setTicketMax(e.target.value)} />
                </div>
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Pedidos min</label>
                  <Input type="number" className="w-[80px] h-8 text-xs" value={ordersMin} onChange={e => setOrdersMin(e.target.value)} />
                </div>
                <div className="space-y-0.5">
                  <label className="text-[10px] text-muted-foreground">Pedidos max</label>
                  <Input type="number" className="w-[80px] h-8 text-xs" value={ordersMax} onChange={e => setOrdersMax(e.target.value)} />
                </div>
                <Button variant="ghost" size="sm" className="h-8 text-xs gap-1" onClick={clearAllFilters}>
                  <X className="h-3 w-3" />Limpar
                </Button>
              </div>
            )}

            <CampaignExclusionFilter onChange={setCampaignExcludeSuffixes} removedCount={campaignExcludeRemoved} />

            {/* Cooldown Filter */}
            <div className="border rounded-lg p-3 space-y-2 bg-muted/20">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-muted-foreground" />
                <span className="text-xs font-medium">Filtro de Cooldown</span>
                <span className="text-[10px] text-muted-foreground">(evitar disparos repetidos)</span>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  className="w-[100px] h-8 text-xs"
                  placeholder="Dias"
                  value={cooldownDays}
                  onChange={e => { setCooldownDays(e.target.value); if (cooldownApplied) clearCooldownFilter(); }}
                  min={1}
                />
                <span className="text-xs text-muted-foreground">dias</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs gap-1"
                  onClick={applyCooldownFilter}
                  disabled={isLoadingCooldown || !cooldownDays}
                >
                  {isLoadingCooldown ? <Loader2 className="h-3 w-3 animate-spin" /> : <Ban className="h-3 w-3" />}
                  Aplicar Cooldown
                </Button>
                {cooldownApplied && (
                  <Button variant="ghost" size="sm" className="h-8 text-xs gap-1" onClick={clearCooldownFilter}>
                    <X className="h-3 w-3" />Remover
                  </Button>
                )}
              </div>
              {cooldownApplied && (
                <div className="space-y-1">
                  <div className="flex items-center gap-3 text-xs flex-wrap">
                    <Badge variant="destructive" className="text-[10px]">
                      {cooldownRemovedFromAudience} removidos desta audiência
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      {filteredRecipients.length} restantes
                    </Badge>
                    <span className="text-[10px] text-muted-foreground">
                      ({cooldownExcludedPhones.size} já receberam disparos no geral)
                    </span>
                  </div>
                  {cooldownRecentRecipients.length > 0 && (
                    <Accordion type="single" collapsible className="w-full">
                      <AccordionItem value="cooldown-list" className="border-none">
                        <AccordionTrigger className="text-[10px] text-muted-foreground py-1 hover:no-underline">
                          Ver {cooldownExcludedPhones.size} pessoas que receberam disparos nos últimos {cooldownDays} dias
                        </AccordionTrigger>
                        <AccordionContent>
                          <ScrollArea className="h-[150px]">
                            <div className="space-y-0.5">
                              {cooldownRecentRecipients.slice(0, 200).map((r, i) => (
                                <div key={`${r.phone}-${i}`} className="flex items-center justify-between text-[10px] px-1 py-0.5 hover:bg-muted/50 rounded">
                                  <span className="truncate flex-1">{r.name}</span>
                                  <span className="text-muted-foreground font-mono mx-2">{r.phone}</span>
                                  <Badge variant="outline" className="text-[8px] h-3.5 shrink-0">{r.campaign}</Badge>
                                </div>
                              ))}
                              {cooldownRecentRecipients.length > 200 && (
                                <p className="text-[9px] text-muted-foreground text-center py-1">
                                  +{cooldownRecentRecipients.length - 200} mais...
                                </p>
                              )}
                            </div>
                          </ScrollArea>
                        </AccordionContent>
                      </AccordionItem>
                    </Accordion>
                  )}
                </div>
              )}
            </div>

            {/* Dedup info - visual summary */}
            {audienceSource === 'both' && filteredRecipients.length > 0 && (() => {
              // Count how many recipients were auto-deduped
              const totalBeforeDedup = (() => {
                let crmCount = 0;
                let leadCount = 0;
                for (const c of crmCustomers) {
                  const phone = c.phone?.replace(/\D/g, '');
                  if (phone && phone.length >= 8) crmCount++;
                }
                for (const l of leads) {
                  const phone = l.phone?.replace(/\D/g, '');
                  if (phone && phone.length >= 8) {
                    if (leadCampaignFilter === 'all' || l.campaign_tag === leadCampaignFilter) leadCount++;
                  }
                }
                return crmCount + leadCount;
              })();
              const dedupedCount = totalBeforeDedup - filteredRecipients.length;
              if (dedupedCount <= 0) return null;
              return (
                <div className="border rounded-lg p-3 bg-amber-500/10 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <span className="text-xs">
                    <strong>{dedupedCount}</strong> números duplicados foram removidos automaticamente entre CRM e Leads.
                  </span>
                  <Badge variant="outline" className="text-[10px]">{filteredRecipients.length} únicos</Badge>
                </div>
              );
            })()}

            {/* Select all */}
            <div className="flex items-center gap-2 py-1">
              <Checkbox
                checked={selectAll}
                onCheckedChange={(checked) => setSelectAll(!!checked)}
              />
              <span className="text-xs">Selecionar todos ({filteredRecipients.length})</span>
            </div>

            {/* Recipients list */}
            <ScrollArea className="h-[350px] border rounded-lg">
              <div className="p-1">
                {isLoadingAudience ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                ) : !audienceLoaded ? (
                  <div className="flex flex-col items-center gap-2 text-center py-8 text-muted-foreground text-xs">
                    <span>Audiência ainda não carregada.</span>
                    <Button variant="outline" size="sm" className="gap-1 text-xs" onClick={fetchAudience}>
                      <RefreshCw className="h-3 w-3" />Carregar clientes
                    </Button>
                  </div>
                ) : filteredRecipients.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground text-xs">
                    Nenhum destinatário encontrado com os filtros atuais
                  </div>
                ) : (
                  filteredRecipients.slice(0, 500).map(r => (
                    <div
                      key={r.phone}
                      className="flex items-center gap-2 px-2 py-1.5 hover:bg-muted/50 rounded text-xs"
                    >
                      <Checkbox
                        checked={selectedPhones.has(r.phone)}
                        onCheckedChange={() => togglePhone(r.phone)}
                      />
                      <span className="flex-1 truncate">{r.name}</span>
                      <span className="text-muted-foreground font-mono text-[10px]">{r.phone}</span>
                      {r.segment && (
                        <Badge variant="outline" className="text-[9px] h-4">{r.segment}</Badge>
                      )}
                      {r.city && r.state && (
                        <span className="text-[9px] text-muted-foreground">{r.city}/{r.state}</span>
                      )}
                      <Badge variant={r.source === 'crm' ? 'secondary' : 'default'} className="text-[9px] h-4">
                        {r.source === 'crm' ? 'CRM' : 'Lead'}
                      </Badge>
                    </div>
                  ))
                )}
                {filteredRecipients.length > 500 && (
                  <p className="text-[10px] text-muted-foreground text-center py-2">
                    Mostrando 500 de {filteredRecipients.length} destinatários
                  </p>
                )}
              </div>
            </ScrollArea>

            {/* Action bar */}
            <div className="flex items-center justify-between pt-2">
              <div className="text-xs text-muted-foreground">
                {editDispatchId && (
                  <span className="flex items-center gap-2 text-amber-600 font-medium">
                    <Pencil className="h-3 w-3" />
                    Editando disparo existente
                    {lockedRecipientCount !== null && (
                      <span className="text-muted-foreground font-normal">
                        · público já resolvido: {lockedRecipientCount.toLocaleString('pt-BR')} destinatários
                        <button
                          type="button"
                          className="ml-2 underline"
                          onClick={() => {
                            if (!confirm("Recalcular o público vai apagar a lista atual e gerar novos destinatários (e novos códigos de rastreamento) ao salvar. Continuar?")) return;
                            setLockedRecipientCount(null);
                            toast.info("Selecione o público novamente");
                          }}
                        >
                          Recalcular público
                        </button>
                      </span>
                    )}
                    <button
                      type="button"
                      className="underline hover:text-amber-700"
                      onClick={() => { setEditDispatchId(null); setLockedRecipientCount(null); toast.info("Edição cancelada"); }}
                    >
                      cancelar
                    </button>
                  </span>
                )}
                {!editDispatchId && selectedCount > 0 && (
                  <span className="flex items-center gap-1">
                    <CheckCircle className="h-3 w-3 text-emerald-500" />
                    {selectedCount} destinatários selecionados
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!editDispatchId && (
                  <div className="flex items-center gap-1 mr-1 rounded-md border px-2 py-1">
                    <Label className="text-[11px] text-muted-foreground">Dividir em</Label>
                    <Input
                      type="number"
                      min={2}
                      max={10}
                      value={splitCount}
                      onChange={e => setSplitCount(e.target.value)}
                      className="h-7 w-12 text-xs px-1 text-center"
                    />
                    <span className="text-[11px] text-muted-foreground">partes</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 gap-1 text-xs ml-1"
                      disabled={isSending || selectedCount === 0 || !selectedTemplate || (Number(splitCount) || 0) < 2}
                      onClick={openSplitDialog}
                    >
                      <Users className="h-3.5 w-3.5" />
                      Dividir
                    </Button>
                  </div>
                )}
                <Button
                  variant="outline"
                  className="gap-1.5 text-xs"
                  disabled={isSending || (lockedRecipientCount === null && selectedCount === 0) || !selectedTemplate}
                  onClick={() => setScheduleMode('paused')}
                >
                  <Save className="h-3.5 w-3.5" />
                  {editDispatchId ? "Salvar Alterações" : "Salvar Pausado"}
                </Button>
                <Button
                  variant="outline"
                  className="gap-1.5 text-xs"
                  disabled={isSending || (lockedRecipientCount === null && selectedCount === 0) || !selectedTemplate}
                  onClick={() => setScheduleMode('schedule')}
                >
                  <Calendar className="h-3.5 w-3.5" />
                  Agendar
                </Button>
                <Button
                  className="gap-2"
                  disabled={isSending || selectedCount === 0 || !selectedTemplate || lockedRecipientCount !== null}
                  onClick={() => setConfirmOpen(true)}
                >
                  {isSending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Enviando {sendProgress.sent}/{sendProgress.total}...
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4" />
                      Disparar Agora
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* Progress */}
            {isSending && (
              <div className="space-y-1">
                <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-300"
                    style={{ width: `${sendProgress.total > 0 ? (sendProgress.sent + sendProgress.failed) / sendProgress.total * 100 : 0}%` }}
                  />
                </div>
                <p className="text-[10px] text-muted-foreground text-center">
                  ✅ {sendProgress.sent} enviados · ❌ {sendProgress.failed} falharam · 📊 {sendProgress.total} total
                </p>
                <Button
                  variant="destructive"
                  size="sm"
                  className="w-full mt-1"
                  onClick={handleCancelDispatch}
                >
                  ✋ Cancelar Disparo
                </Button>
                <p className="text-[10px] text-muted-foreground text-center mt-1">
                  💡 Você pode fechar esta aba — o disparo continua em background
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Confirmation Dialog */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Confirmar Disparo em Massa
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm">Você está prestes a enviar:</p>
            <div className="space-y-2">
              <Label className="text-sm">Nome da campanha (opcional)</Label>
              <Input
                placeholder="Ex: Lançamento Verão 2026"
                value={campaignName}
                onChange={e => setCampaignName(e.target.value)}
                className="h-8 text-sm"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-sm">
                Tipo de comunicação <span className="text-red-500">*</span>
              </Label>
              <Select value={tipoComunicacao} onValueChange={(v) => setTipoComunicacao(v as TipoComunicacao)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="Escolha o tipo (obrigatório)" />
                </SelectTrigger>
                <SelectContent>
                  {TIPO_COMUNICACAO_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Motor de cota valida classe × tipo. Matriz editável em dispatch_touch_limits.
              </p>
            </div>
            <div className="bg-muted/50 rounded-lg p-3 space-y-1">
              <p className="text-sm font-medium">Template: <span className="font-mono">{selectedTemplate?.name}</span></p>
              <p className="text-sm">Destinatários: <span className="font-bold">{selectedCount}</span></p>
            </div>
            <div className="bg-[#dcf8c6] dark:bg-[#005c4b] rounded-lg p-3 text-sm whitespace-pre-wrap">
              {renderedMessage}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="force-resend"
                checked={forceResend}
                onCheckedChange={(v) => setForceResend(!!v)}
              />
              <Label htmlFor="force-resend" className="text-sm font-medium text-amber-600 dark:text-amber-400 cursor-pointer">
                ⚠️ Forçar reenvio (envia mesmo para quem já recebeu hoje)
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="track-clicks-0" checked={trackClicks} onCheckedChange={(v) => setTrackClicks(!!v)} />
              <Label htmlFor="track-clicks-0" className="text-sm font-medium cursor-pointer">
                🔗 Rastrear cliques por pessoa
                <span className="block text-xs font-normal text-muted-foreground">Links da live (/ao-vivo, /pedido, /vip) saem com um código por cliente para medir clique, cadastro, pedido e pago.</span>
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="override-quota-now"
                checked={overrideQuota}
                onCheckedChange={(v) => setOverrideQuota(!!v)}
              />
              <Label htmlFor="override-quota-now" className="text-sm font-medium text-red-600 dark:text-red-400 cursor-pointer">
                🚨 Furar teto do mês (fechamento) — ignora cota mensal, cooldown e classe×tipo.
                <span className="block font-normal text-[11px] text-muted-foreground">
                  Descadastrados (PARAR), banidos, silêncio e sem telefone continuam bloqueados.
                </span>
              </Label>
            </div>
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" />
              Esta ação não pode ser desfeita. Recomendamos testar antes do disparo.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancelar</Button>
            <Button onClick={() => setGateOpen(true)} disabled={!tipoComunicacao} className="gap-1">
              <Send className="h-4 w-4" />Confirmar Disparo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Split Dispatch Dialog — divide audience into N parts, each its own dispatch */}
      <Dialog open={splitDialogOpen} onOpenChange={setSplitDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" />
              Dividir público em {splitParts.length} partes
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-2">
              <Label className="text-sm">Nome da campanha (opcional)</Label>
              <Input
                placeholder="Ex: Convite Live"
                value={campaignName}
                onChange={e => setCampaignName(e.target.value)}
                className="h-8 text-sm"
              />
              <p className="text-[11px] text-muted-foreground">
                Cada parte fica com "— Parte X/{splitParts.length}". Divisão intercalada (amostras equivalentes), sem sobreposição de contatos.
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-sm">
                Tipo de comunicação <span className="text-red-500">*</span>
              </Label>
              <Select value={tipoComunicacao} onValueChange={(v) => setTipoComunicacao(v as TipoComunicacao)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="Escolha o tipo (obrigatório)" />
                </SelectTrigger>
                <SelectContent>
                  {TIPO_COMUNICACAO_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Motor de cota valida classe × tipo. Matriz editável em dispatch_touch_limits.
              </p>
            </div>
            <div className="bg-muted/50 rounded-lg p-3 space-y-1 text-sm">
              <p className="font-medium">Template: <span className="font-mono">{selectedTemplate?.name}</span></p>
              <p>Total selecionado: <span className="font-bold">{selectedCount}</span> · ≈ <span className="font-bold">{Math.ceil(selectedCount / Math.max(1, splitParts.length))}</span> por parte</p>
            </div>

            {hasExternalVars && (
              <div className="rounded-md border border-amber-400/50 bg-amber-50 dark:bg-amber-950/30 p-2 text-[11px] text-amber-700 dark:text-amber-300 flex gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  Este template usa <strong>campo externo</strong> (ex.: link da live). Para trocar o link a cada horário, deixe as partes como <strong>Pausada</strong> e dispare manualmente pelo histórico — cada parte pedirá seu próprio link. Se agendar, o link precisa ser preenchido antes do horário, senão sai vazio.
                </span>
              </div>
            )}

            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {splitParts.map((part, i) => (
                <div key={i} className="flex items-center gap-2 rounded-md border p-2">
                  <Badge variant="outline" className="shrink-0">Parte {i + 1}</Badge>
                  <Select
                    value={part.mode}
                    onValueChange={(v) => setSplitParts(prev => prev.map((p, idx) => idx === i ? { ...p, mode: v as 'schedule' | 'paused' } : p))}
                  >
                    <SelectTrigger className="h-8 w-[130px] text-xs shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="paused">⏸️ Pausada</SelectItem>
                      <SelectItem value="schedule">📅 Agendar</SelectItem>
                    </SelectContent>
                  </Select>
                  {part.mode === 'schedule' && (
                    <Input
                      type="datetime-local"
                      value={part.date}
                      onChange={e => setSplitParts(prev => prev.map((p, idx) => idx === i ? { ...p, date: e.target.value } : p))}
                      className="h-8 text-xs flex-1"
                    />
                  )}
                  {part.mode === 'paused' && (
                    <span className="text-[11px] text-muted-foreground flex-1">Dispara manualmente pelo histórico</span>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="force-resend-split"
                checked={forceResend}
                onCheckedChange={(v) => setForceResend(!!v)}
              />
              <Label htmlFor="force-resend-split" className="text-sm font-medium text-amber-600 dark:text-amber-400 cursor-pointer">
                ⚠️ Forçar reenvio (envia mesmo para quem já recebeu hoje)
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="track-clicks-1" checked={trackClicks} onCheckedChange={(v) => setTrackClicks(!!v)} />
              <Label htmlFor="track-clicks-1" className="text-sm font-medium cursor-pointer">
                🔗 Rastrear cliques por pessoa
                <span className="block text-xs font-normal text-muted-foreground">Links da live (/ao-vivo, /pedido, /vip) saem com um código por cliente para medir clique, cadastro, pedido e pago.</span>
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="override-quota-split"
                checked={overrideQuota}
                onCheckedChange={(v) => setOverrideQuota(!!v)}
              />
              <Label htmlFor="override-quota-split" className="text-sm font-medium text-red-600 dark:text-red-400 cursor-pointer">
                🚨 Furar teto do mês (fechamento) — ignora cota mensal, cooldown e classe×tipo.
                <span className="block font-normal text-[11px] text-muted-foreground">
                  Descadastrados (PARAR), banidos, silêncio e sem telefone continuam bloqueados.
                </span>
              </Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSplitDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleSaveSplitDispatch} disabled={savingSplit || !tipoComunicacao} className="gap-1">
              {savingSplit ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
              Criar {splitParts.length} disparos
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


      {/* Schedule/Pause Dialog */}
      <Dialog open={scheduleMode !== 'none'} onOpenChange={(o) => !o && setScheduleMode('none')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {scheduleMode === 'schedule' ? (
                <><Calendar className="h-5 w-5 text-blue-500" />Agendar Disparo</>
              ) : (
                <><Save className="h-5 w-5 text-muted-foreground" />Salvar Disparo Pausado</>
              )}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-2">
              <Label className="text-sm">Nome da campanha (opcional)</Label>
              <Input
                placeholder="Ex: Lançamento Verão 2026"
                value={campaignName}
                onChange={e => setCampaignName(e.target.value)}
                className="h-8 text-sm"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-sm">
                Tipo de comunicação <span className="text-red-500">*</span>
              </Label>
              <Select value={tipoComunicacao} onValueChange={(v) => setTipoComunicacao(v as TipoComunicacao)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="Escolha o tipo (obrigatório)" />
                </SelectTrigger>
                <SelectContent>
                  {TIPO_COMUNICACAO_OPTIONS.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Motor de cota valida classe × tipo. Matriz editável em dispatch_touch_limits.
              </p>
            </div>
            <div className="bg-muted/50 rounded-lg p-3 space-y-1">
              <p className="text-sm font-medium">Template: <span className="font-mono">{selectedTemplate?.name}</span></p>
              <p className="text-sm">Destinatários: <span className="font-bold">{selectedCount}</span></p>
            </div>
            {scheduleMode === 'schedule' && (
              <div className="space-y-2">
                <Label className="text-sm">Data e hora do disparo</Label>
                <Input
                  type="datetime-local"
                  value={scheduledDate}
                  onChange={e => setScheduledDate(e.target.value)}
                  className="w-full"
                />
              </div>
            )}
            {scheduleMode === 'paused' && (
              <p className="text-sm text-muted-foreground">
                O disparo será salvo com todos os dados configurados. Você poderá disparar manualmente a qualquer momento pelo histórico.
              </p>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Checkbox
                id="force-resend-schedule"
                checked={forceResend}
                onCheckedChange={(v) => setForceResend(!!v)}
              />
              <Label htmlFor="force-resend-schedule" className="text-sm font-medium text-amber-600 dark:text-amber-400 cursor-pointer">
                ⚠️ Forçar reenvio (envia mesmo para quem já recebeu hoje)
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="track-clicks-2" checked={trackClicks} onCheckedChange={(v) => setTrackClicks(!!v)} />
              <Label htmlFor="track-clicks-2" className="text-sm font-medium cursor-pointer">
                🔗 Rastrear cliques por pessoa
                <span className="block text-xs font-normal text-muted-foreground">Links da live (/ao-vivo, /pedido, /vip) saem com um código por cliente para medir clique, cadastro, pedido e pago.</span>
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="override-quota-schedule"
                checked={overrideQuota}
                onCheckedChange={(v) => setOverrideQuota(!!v)}
              />
              <Label htmlFor="override-quota-schedule" className="text-sm font-medium text-red-600 dark:text-red-400 cursor-pointer">
                🚨 Furar teto do mês (fechamento) — ignora cota mensal, cooldown e classe×tipo.
                <span className="block font-normal text-[11px] text-muted-foreground">
                  Descadastrados (PARAR), banidos, silêncio e sem telefone continuam bloqueados.
                </span>
              </Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScheduleMode('none')}>Cancelar</Button>
            <Button
              onClick={() => handleSaveScheduledOrPaused(scheduleMode as 'schedule' | 'paused')}
              className="gap-1"
              disabled={(scheduleMode === 'schedule' && !scheduledDate) || !tipoComunicacao}
            >
              {scheduleMode === 'schedule' ? (
                <><Calendar className="h-4 w-4" />Agendar</>
              ) : (
                <><Save className="h-4 w-4" />Salvar Pausado</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Human image cropper for the 1:1 WhatsApp carousel thumbnail */}
      <ImageCropDialog
        open={cropOpen}
        imageSrc={cropSrc}
        aspect={1}
        loading={cropUploading}
        onCancel={() => { setCropOpen(false); setCropSrc(null); setCropTargetCard(null); }}
        onConfirm={applyCroppedCardImage}
      />

      {/* Dispatch History */}
      <TemplateGateConfirmDialog
        open={gateOpen}
        onOpenChange={setGateOpen}
        whatsappNumberId={selectedNumber}
        templateName={selectedTemplate?.name || ""}
        language={selectedTemplate?.language}
        recipients={selectedCount}
        confirmLabel="Disparar agora"
        onConfirm={async (result) => {
          gateResultRef.current = result;
          try { await handleMassSend(); } finally { gateResultRef.current = null; }
        }}
      />
      <TemplateGateAlerts />
      <DispatchHistoryList key={historyKey} onDuplicate={handleDuplicate} />

      {/* Salvar filtros atuais como público reutilizável */}
      <SaveAudienceDialog
        open={saveAudienceOpen}
        onOpenChange={setSaveAudienceOpen}
        filter={(() => {
          const inc: any = {};
          if (rfmFilter !== 'all') inc.rfm_segments = [rfmFilter];
          if (stateFilter !== 'all') inc.states = [stateFilter];
          if (cityFilter !== 'all') inc.cities = [cityFilter];
          if (dddFilter !== 'all') inc.ddds = [dddFilter];
          if (crmTagFilter !== 'all') inc.tags = [crmTagFilter];
          if (ticketMin) inc.min_avg_ticket = ticketMin;
          if (ticketMax) inc.max_avg_ticket = ticketMax;
          if (ordersMin) inc.min_total_orders = ordersMin;
          if (ordersMax) inc.max_total_orders = ordersMax;
          if (dateFrom && dateTo) {
            inc.last_purchase_op = 'between';
            inc.last_purchase_from = dateFrom;
            inc.last_purchase_to = dateTo;
          } else if (dateFrom) {
            inc.last_purchase_op = 'after';
            inc.last_purchase_from = dateFrom;
          } else if (dateTo) {
            inc.last_purchase_op = 'before';
            inc.last_purchase_to = dateTo;
          } else if (lastPurchaseMode === 'include' && lastPurchaseDays) {
            inc.last_purchase_op = 'lt_days';
            inc.last_purchase_days = lastPurchaseDays;
          }
          const exc: any = {};
          if (lastPurchaseMode === 'exclude' && lastPurchaseDays) {
            exc.last_purchase_op = 'lt_days';
            exc.last_purchase_days = lastPurchaseDays;
          }
          if (vipMembershipMode === 'only') inc.in_vip_group = true;
          if (vipMembershipMode === 'exclude') exc.in_vip_group = true;
          return { include: inc, exclude: exc } as AudienceFilter;
        })()}
        ignoredFilters={[
          ...(regionFilter !== 'all' ? ['Região (derivada)'] : []),
          ...(storeFilter !== 'all' ? ['Loja'] : []),
          ...(sellerFilter !== 'all' ? ['Vendedora'] : []),
          ...(topN !== 'all' ? ['Top N'] : []),
          ...(searchQuery ? ['Busca livre'] : []),
        ]}
      />
    </div>

  );
}
