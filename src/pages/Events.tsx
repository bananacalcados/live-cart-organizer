import { MemberAreaLinkBanner } from "@/components/events/MemberAreaLinkBanner";
import { MemberAreaLeadsPanel } from "@/components/events/MemberAreaLeadsPanel";
import { GlobalTypebotsPanel } from "@/components/events/GlobalTypebotsPanel";
import { GlobalFollowupPanel } from '@/components/events/GlobalFollowupPanel';
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { Plus, Calendar, Trash2, Edit2, Play, Users, ShoppingBag, AlertCircle, MessageCircle, Truck, Home, AlertTriangle, Search, Loader2, UserCheck, Copy, Check, Monitor, Send, Store, Target, Trophy, Images, UserPlus, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { EventsDashboard } from "@/components/events/EventsDashboard";
import { EventCustomerOrderSearch } from "@/components/events/EventCustomerOrderSearch";

import { EventTeamManager } from "@/components/events/EventTeamManager";
import { EventTeamSelector } from "@/components/events/EventTeamSelector";
import { EventCatalogManager } from "@/components/events/EventCatalogManager";
import { EventTeamDisplay } from "@/components/events/EventTeamSelector";
import { useEventStore } from "@/stores/eventStore";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { isOrderMarkedPaid } from "@/lib/orderPaymentStages";
import { PresenterTeamChat } from "@/components/events/PresenterTeamChat";
import { ShippingRulesManager } from "@/components/events/ShippingRulesManager";
import { MetaTemplateConfigurator } from "@/components/events/MetaTemplateConfigurator";
import { InitialMessageEditor, type IgBlockButtonsEntry } from "@/components/events/InitialMessageEditor";
import { IgAutomationsManager, type IgAutomation } from "@/components/events/IgAutomationsManager";
import { EventFollowupTemplates, type FollowupTemplate } from "@/components/events/EventFollowupTemplates";
import { EventSetupWizard, EVENT_DRAFT_NAME } from "@/components/events/EventSetupWizard";
import { ParticipantScorePanel } from "@/components/events/ParticipantScorePanel";
import { LiveRedirectManager } from "@/components/events/LiveRedirectManager";
import { EventCarouselTemplatesTab } from "@/components/events/EventCarouselTemplatesTab";

import { DbEvent } from "@/types/database";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Phone } from "lucide-react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  getLiveDateParts,
  getLiveDayDuplicateCount,
  getLiveStatusLabel,
  getSaoPauloToday,
  groupLiveEvents,
  hasLiveDatePassed,
} from "@/lib/liveSchedule";

interface EventStats {
  eventId: string;
  totalOrders: number;
  unpaidOrders: number;
  paidOrders: number;
  missingShopify: number;
}

const Events = () => {
  const navigate = useNavigate();
  const { events, isLoading, fetchEvents, createEvent, updateEvent, deleteEvent, setCurrentEvent } = useEventStore();
  const { numbers: whatsappNumbers, fetchNumbers: fetchWhatsAppNumbers } = useWhatsAppNumberStore();
  
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardEvent, setWizardEvent] = useState<DbEvent | null>(null);
  // Tracks an event created as a pristine draft via "Nova Live", so we can
  // discard it if the user closes the wizard without naming it.
  const [draftEventId, setDraftEventId] = useState<string | null>(null);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [shippingCost, setShippingCost] = useState("");
  const [selectedWhatsAppId, setSelectedWhatsAppId] = useState<string>("");
  const [channel, setChannel] = useState<string>("site");
  const [operationMode, setOperationMode] = useState<string>("manual");
  const [memberAreaSlug, setMemberAreaSlug] = useState<string>("");
  const [channelPreference, setChannelPreference] = useState<string>("whatsapp");
  const [channelPreferences, setChannelPreferences] = useState<string[]>(["whatsapp"]);
  const [automationEnabled, setAutomationEnabled] = useState<boolean>(true);
  const [liveFollowupEnabled, setLiveFollowupEnabled] = useState(true);
  const [metaTemplateName, setMetaTemplateName] = useState<string | null>(null);
  const [metaTemplateLanguage, setMetaTemplateLanguage] = useState<string>("pt_BR");
  const [metaTemplateBodyVars, setMetaTemplateBodyVars] = useState<string[]>([]);
  const [metaTemplateHeaderVar, setMetaTemplateHeaderVar] = useState<string | null>(null);
  const [initialMessageEnabled, setInitialMessageEnabled] = useState<boolean>(false);
  const [initialMessageBlocks, setInitialMessageBlocks] = useState<string[]>([]);
  const [igButtons, setIgButtons] = useState<IgBlockButtonsEntry[]>([]);
  const [igAutomations, setIgAutomations] = useState<IgAutomation[]>([]);
  const [followupTemplates, setFollowupTemplates] = useState<FollowupTemplate[]>([]);
  const [eventStats, setEventStats] = useState<EventStats[]>([]);
  const [verifyingEventId, setVerifyingEventId] = useState<string | null>(null);
  const [copiedEventId, setCopiedEventId] = useState<string | null>(null);
  const [pastEventsOpen, setPastEventsOpen] = useState(false);
  const [pastVisibleCount, setPastVisibleCount] = useState(6);

  // Auto-save da mensagem inicial enquanto edita um evento existente (debounce 600ms)
  useEffect(() => {
    if (!editingEvent || !dialogOpen) return;
    const t = setTimeout(() => {
      updateEvent(editingEvent, {
        initial_message_enabled: initialMessageEnabled,
        initial_message_blocks: initialMessageBlocks,
        ig_initial_message_buttons: igButtons,
        ig_automations: igAutomations,
      } as any).catch((e) => console.error("[InitialMessage auto-save]", e));
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMessageEnabled, initialMessageBlocks, igButtons, igAutomations, editingEvent, dialogOpen]);

  const handleCopyEventId = async (eventId: string) => {
    await navigator.clipboard.writeText(eventId);
    setCopiedEventId(eventId);
    toast.success("Copiado!");
    setTimeout(() => setCopiedEventId(null), 2000);
  };

  useEffect(() => {
    fetchEvents();
    fetchWhatsAppNumbers();
  }, [fetchEvents]);

  useEffect(() => {
    // Fetch stats for all events and auto-verify Shopify
    const fetchStats = async () => {
      if (events.length === 0) return;

      const eventIds = events.map((e) => e.id);

      // 1) Traz os pedidos de TODOS os eventos, paginando (PostgREST corta em 1000 linhas)
      //    e incluindo `stage` — sem ele os pedidos pagos por etapa não eram contados.
      const allOrders: any[] = [];
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data: page, error } = await supabase
          .from('orders')
          .select('id, is_paid, paid_externally, stage, event_id')
          .in('event_id', eventIds)
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1);
        if (error || !page?.length) break;
        allOrders.push(...page);
        if (page.length < PAGE) break;
      }


      const ordersByEvent = new Map<string, any[]>();
      for (const o of allOrders || []) {
        const arr = ordersByEvent.get(o.event_id) || [];
        arr.push(o);
        ordersByEvent.set(o.event_id, arr);
      }

      const stats: EventStats[] = events.map((event) => {
        const orders = ordersByEvent.get(event.id) || [];
        const paidOrders = orders.filter((o) => isOrderMarkedPaid(o));
        return {
          eventId: event.id,
          totalOrders: orders.length,
          unpaidOrders: orders.length - paidOrders.length,
          paidOrders: paidOrders.length,
          missingShopify: -1, // -1 = loading
        };
      });

      setEventStats(stats);

      // 2) Verificação Shopify: usa cache da sessão quando disponível e roda
      //    as verificações restantes EM PARALELO (antes era sequencial, 1 por vez).
      await Promise.all(
        stats.map(async (stat) => {
          if (stat.paidOrders === 0) {
            setEventStats(prev => prev.map(s => s.eventId === stat.eventId ? { ...s, missingShopify: 0 } : s));
            return;
          }
          // Reaproveita resultado já verificado nesta sessão (evita chamada cara à Shopify).
          const cached = sessionStorage.getItem(`shopify-verify-${stat.eventId}`);
          if (cached) {
            try {
              const results = JSON.parse(cached) as { hasShopify: boolean }[];
              const missing = results.filter(r => !r.hasShopify).length;
              setEventStats(prev => prev.map(s => s.eventId === stat.eventId ? { ...s, missingShopify: missing } : s));
              return;
            } catch {
              /* cache inválido: segue para verificação */
            }
          }
          try {
            const { data, error } = await supabase.functions.invoke('shopify-verify-event-orders', {
              body: { eventId: stat.eventId },
            });
            if (error || data?.error) {
              setEventStats(prev => prev.map(s => s.eventId === stat.eventId ? { ...s, missingShopify: 0 } : s));
              return;
            }
            const results = data.results as { orderId: string; hasShopify: boolean; shopifyOrderName?: string }[];
            const missing = results.filter(r => !r.hasShopify).length;
            sessionStorage.setItem(`shopify-verify-${stat.eventId}`, JSON.stringify(results));
            setEventStats(prev => prev.map(s => s.eventId === stat.eventId ? { ...s, missingShopify: missing } : s));
          } catch {
            setEventStats(prev => prev.map(s => s.eventId === stat.eventId ? { ...s, missingShopify: 0 } : s));
          }
        })
      );
    };

    fetchStats();
  }, [events]);


  const handleVerifyShopify = async (eventId: string) => {
    setVerifyingEventId(eventId);
    try {
      const { data, error } = await supabase.functions.invoke('shopify-verify-event-orders', {
        body: { eventId },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      const results = data.results as { orderId: string; hasShopify: boolean; shopifyOrderName?: string }[];
      const missing = results.filter(r => !r.hasShopify).length;

      // Update stats
      setEventStats(prev => prev.map(s =>
        s.eventId === eventId ? { ...s, missingShopify: missing } : s
      ));

      // Store results in sessionStorage so OrderCardDb can read them
      sessionStorage.setItem(`shopify-verify-${eventId}`, JSON.stringify(results));

      if (missing === 0) {
        toast.success(`✅ Todos os ${results.length} pedidos pagos têm pedido na Shopify!`);
      } else {
        toast.warning(`⚠️ ${missing} de ${results.length} pedidos pagos NÃO foram encontrados na Shopify.`);
      }
    } catch (error: any) {
      toast.error(`Erro ao verificar: ${error.message}`);
    } finally {
      setVerifyingEventId(null);
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) return;
    
    const shippingValue = shippingCost ? parseFloat(shippingCost) : undefined;
    // Área de Clientes: slug público único da live (link fixado no Instagram)
    const slugify = (v: string) =>
      v
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
    const modeFields = {
      operation_mode: operationMode,
      member_area_slug:
        operationMode === "member_area" ? slugify(memberAreaSlug || name) || null : null,
    };
    const whatsappId = selectedWhatsAppId && selectedWhatsAppId !== 'none' ? selectedWhatsAppId : null;
    const PEROLA_ID = "1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2";
    const CENTRO_ID = "4ade7b44-5043-4ab1-a124-7a6ab5468e29";
    const STORE_BY_CHANNEL: Record<string, string | null> = {
      site: null,
      pos_perola: PEROLA_ID,
      pos_centro: CENTRO_ID,
      pos_multi: null,
    };
    const defaultStoreId = STORE_BY_CHANNEL[channel] ?? null;
    // Multi-loja → envio manual (sem auto-route); guarda as lojas candidatas.
    const isMulti = channel === "pos_multi";
    const storeIds = isMulti ? [PEROLA_ID, CENTRO_ID] : null;
    const manualPosRouting = isMulti;
    
    const hasMeta = channelPreferences.includes("meta_whatsapp");
    const metaTemplateFields = hasMeta
      ? {
          meta_template_name: metaTemplateName,
          meta_template_language: metaTemplateLanguage,
          meta_template_body_variables: metaTemplateBodyVars,
          meta_template_header_variable: metaTemplateHeaderVar,
        }
      : {
          meta_template_name: null,
          meta_template_body_variables: [],
          meta_template_header_variable: null,
        };

    // Primary channel kept for backward-compat (first selected)
    const primaryChannel = channelPreferences[0] || channelPreference || "whatsapp";

    if (editingEvent) {
      await updateEvent(editingEvent, {
        name,
        description,
        start_date: startDate || null,
        end_date: endDate || null,
        default_shipping_cost: shippingValue ?? null,
        whatsapp_number_id: whatsappId,
        channel,
        ...modeFields,
        channel_preference: primaryChannel,
        channel_preferences: channelPreferences,
        automation_enabled: automationEnabled,
        live_followup_enabled: liveFollowupEnabled,
        default_store_id: defaultStoreId,
        store_ids: storeIds,
        manual_pos_routing: manualPosRouting,
        initial_message_enabled: initialMessageEnabled,
        initial_message_blocks: initialMessageBlocks,
        ig_initial_message_buttons: igButtons,
        ig_automations: igAutomations,
        followup_templates: followupTemplates,
        ...metaTemplateFields,
      } as any);
    } else {
      const eventId = await createEvent(name, description);
      if (eventId) {
        const updates: any = {
          channel,
          ...modeFields,
          default_store_id: defaultStoreId,
          store_ids: storeIds,
          manual_pos_routing: manualPosRouting,
          channel_preference: primaryChannel,
          channel_preferences: channelPreferences,
          automation_enabled: automationEnabled,
          live_followup_enabled: liveFollowupEnabled,
          initial_message_enabled: initialMessageEnabled,
          initial_message_blocks: initialMessageBlocks,
          ig_initial_message_buttons: igButtons,
          ig_automations: igAutomations,
          followup_templates: followupTemplates,
          start_date: startDate || null,
          end_date: endDate || null,
          ...metaTemplateFields,
        };
        if (shippingValue) updates.default_shipping_cost = shippingValue;
        if (whatsappId) updates.whatsapp_number_id = whatsappId;
        await updateEvent(eventId, updates);
      }
    }
    
    setDialogOpen(false);
    resetForm();
  };

  const resetForm = () => {
    setName("");
    setDescription("");
    setStartDate("");
    setEndDate("");
    setShippingCost("");
    setSelectedWhatsAppId("");
    setChannel("site");
    setOperationMode("manual");
    setMemberAreaSlug("");
    setChannelPreference("whatsapp");
    setChannelPreferences(["whatsapp"]);
    setAutomationEnabled(true);
    setLiveFollowupEnabled(true);
    setMetaTemplateName(null);
    setMetaTemplateLanguage("pt_BR");
    setMetaTemplateBodyVars([]);
    setMetaTemplateHeaderVar(null);
    setInitialMessageEnabled(false);
    setInitialMessageBlocks([]);
    setIgButtons([]);
    setIgAutomations([]);
    setFollowupTemplates([]);
    setEditingEvent(null);
  };

  const handleEdit = (event: { id: string; name: string; description?: string; default_shipping_cost?: number; whatsapp_number_id?: string; channel?: string; channel_preference?: string }) => {
    setEditingEvent(event.id);
    setName(event.name);
    setDescription(event.description || "");
    setStartDate(((event as any).start_date as string) || "");
    setEndDate(((event as any).end_date as string) || "");
    setShippingCost(event.default_shipping_cost?.toString() || "");
    setSelectedWhatsAppId((event as any).whatsapp_number_id || "none");
    setChannel((event as any).channel || "site");
    setOperationMode((event as any).operation_mode || "manual");
    setMemberAreaSlug((event as any).member_area_slug || "");
    const singular = (event as any).channel_preference || "whatsapp";
    setChannelPreference(singular);
    const prefsArr = ((event as any).channel_preferences as string[]) || [];
    setChannelPreferences(prefsArr.length > 0 ? prefsArr : [singular]);
    setAutomationEnabled((event as any).automation_enabled !== false);
    setLiveFollowupEnabled((event as any).live_followup_enabled !== false);
    setMetaTemplateName((event as any).meta_template_name || null);
    setMetaTemplateLanguage((event as any).meta_template_language || "pt_BR");
    setMetaTemplateBodyVars(((event as any).meta_template_body_variables as string[]) || []);
    setMetaTemplateHeaderVar((event as any).meta_template_header_variable || null);
    setInitialMessageEnabled(Boolean((event as any).initial_message_enabled));
    setInitialMessageBlocks(((event as any).initial_message_blocks as string[]) || []);
    setIgButtons(((event as any).ig_initial_message_buttons as IgBlockButtonsEntry[]) || []);
    setIgAutomations(((event as any).ig_automations as IgAutomation[]) || []);
    setFollowupTemplates(((event as any).followup_templates as FollowupTemplate[]) || []);
    setDialogOpen(true);
  };

  const enterEvent = (eventId: string) => {
    setCurrentEvent(eventId);
    navigate("/dashboard");
  };

  // "Nova Live": cria um evento rascunho e abre o novo Wizard na etapa de identificação.
  const handleNewLive = async () => {
    if (creatingDraft) return;
    setCreatingDraft(true);
    try {
      const id = await createEvent(EVENT_DRAFT_NAME);
      if (!id) return;
      const ev = useEventStore.getState().events.find((e) => e.id === id) || null;
      setDraftEventId(id);
      setWizardEvent(ev);
      setWizardOpen(true);
    } finally {
      setCreatingDraft(false);
    }
  };

  // Descarta o rascunho se o usuário fechar o wizard sem nomear o evento.
  // Checa o estado REAL no banco (não o store local, que pode estar desatualizado
  // porque o wizard persiste direto via supabase) para nunca apagar um evento já configurado.
  const discardDraftIfPristine = async () => {
    const id = draftEventId;
    setDraftEventId(null);
    if (!id) return;
    const { data } = await supabase.from("events").select("name").eq("id", id).maybeSingle();
    const dbName = (data?.name || "").trim();
    if (!dbName || dbName === EVENT_DRAFT_NAME) {
      await deleteEvent(id);
    }
  };



  const handleOpenEvent = (eventId: string) => {
    const ev = events.find((e) => e.id === eventId);
    if (ev) {
      const e = ev as any;
      const liveActive =
        e.live_active_until && new Date(e.live_active_until).getTime() > Date.now();
      // Event still relevant (no end date, or end date is today/future).
      const stillRelevant =
        !e.end_date || new Date(`${e.end_date}T23:59:59`).getTime() >= Date.now();
      // Reopen the wizard if setup is incomplete OR the Live step wasn't activated yet
      // for an event that is still upcoming/current.
      const needsSetup = !e.setup_completed || (!liveActive && stillRelevant);
      if (needsSetup) {
        setWizardEvent(ev);
        setWizardOpen(true);
        return;
      }
    }
    enterEvent(eventId);
  };

  const handleOpenExistingEvent = async (eventId: string) => {
    setWizardOpen(false);
    setWizardEvent(null);
    await discardDraftIfPristine();
    handleOpenEvent(eventId);
  };

  const getStats = (eventId: string) => {
    return eventStats.find((s) => s.eventId === eventId) || {
      totalOrders: 0,
      unpaidOrders: 0,
      paidOrders: 0,
      missingShopify: 0,
    };
  };

  const scheduleToday = getSaoPauloToday();
  const scheduleGroups = groupLiveEvents(events, scheduleToday);

  const renderEventCard = (event: DbEvent) => {

    const stats = getStats(event.id);
    const statusLabel = getLiveStatusLabel(event, scheduleToday);
    const dateParts = getLiveDateParts(event.start_date);
    const duplicateCount = getLiveDayDuplicateCount(events, event, scheduleToday);
    const showBroadcastWarning = (event as any).is_live_broadcasting === true && hasLiveDatePassed(event, scheduleToday);
                  return (
                    <Card key={event.id} className="min-w-0 hover:shadow-lg transition-shadow">
                      <CardHeader className="min-w-0 pb-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-3">
                            <div
                              className="flex h-[70px] w-[58px] shrink-0 flex-col items-center justify-center rounded-lg border bg-secondary/40 text-center"
                              title={`Data da live: ${event.start_date || "sem data"}`}
                            >
                              <span className="text-2xl font-bold leading-none">{dateParts.day}</span>
                              <span className="mt-1 text-[10px] font-semibold tracking-wide">{dateParts.month}</span>
                              <span className="text-[10px] text-muted-foreground">{dateParts.weekday}</span>
                            </div>
                            <div className="min-w-0">
                              <CardTitle className="text-lg">{event.name}</CardTitle>
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                {statusLabel && (
                                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    statusLabel === "AO VIVO"
                                      ? "bg-destructive text-destructive-foreground"
                                      : statusLabel === "HOJE"
                                        ? "bg-stage-paid/15 text-stage-paid"
                                        : statusLabel === "SEM DATA"
                                          ? "bg-muted text-muted-foreground"
                                          : "bg-accent/15 text-accent"
                                  }`}>
                                    {statusLabel}
                                  </span>
                                )}
                                {duplicateCount > 1 && (
                                  <span className="rounded-full bg-stage-awaiting-confirm/15 px-2 py-0.5 text-[10px] font-semibold text-stage-awaiting-confirm">
                                    {duplicateCount} lives neste dia
                                  </span>
                                )}
                              </div>
                              <CardDescription className="mt-1 text-xs">
                                criada em {format(new Date(event.created_at), "dd/MM 'às' HH:mm", { locale: ptBR })}
                              </CardDescription>
                            <div className="flex items-center gap-1.5 mt-1">
                              <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[180px]" title={event.id}>
                                ID: {event.id}
                              </span>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-5 w-5 shrink-0"
                                onClick={(e) => { e.stopPropagation(); handleCopyEventId(event.id); }}
                              >
                                {copiedEventId === event.id ? (
                                  <Check className="h-3 w-3 text-green-500" />
                                ) : (
                                  <Copy className="h-3 w-3 text-muted-foreground" />
                                )}
                              </Button>
                            </div>
                            </div>
                          </div>
                          <div className="flex gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => handleEdit(event)}
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 text-destructive hover:text-destructive"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Excluir evento?</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    Esta ação não pode ser desfeita. Todos os pedidos deste evento serão excluídos permanentemente.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                                  <AlertDialogAction
                                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                    onClick={() => deleteEvent(event.id)}
                                  >
                                    Excluir
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="min-w-0 space-y-4">
                        {showBroadcastWarning && (
                          <div className="flex items-start gap-2 rounded-md border border-stage-awaiting-confirm/40 bg-stage-awaiting-confirm/10 p-2 text-xs text-foreground">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-stage-awaiting-confirm" />
                            <span>Ainda aparece no ar. Encerre a transmissão.</span>
                          </div>
                        )}
                        {(event as any).operation_mode === "member_area" && (
                          <MemberAreaLinkBanner event={event} />
                        )}
                        {event.description && (
                          <p className="text-sm text-muted-foreground line-clamp-2">
                            {event.description}
                          </p>
                        )}

                        {(event as any).whatsapp_number_id && (() => {
                          const wn = whatsappNumbers.find(n => n.id === (event as any).whatsapp_number_id);
                          return wn ? (
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                              <Phone className="h-4 w-4" />
                              <span>WhatsApp: <strong>{wn.label}</strong></span>
                            </div>
                          ) : null;
                        })()}

                        {/* Team avatars */}
                        <EventTeamDisplay eventId={event.id} />

                        <div className="grid grid-cols-4 gap-2 text-center">
                          <div className="bg-secondary/50 rounded-lg p-2">
                            <ShoppingBag className="h-4 w-4 mx-auto mb-1 text-muted-foreground" />
                            <p className="text-lg font-bold">{stats.totalOrders}</p>
                            <p className="text-xs text-muted-foreground">Total</p>
                          </div>
                          <div className="bg-stage-awaiting/20 rounded-lg p-2">
                            <AlertCircle className="h-4 w-4 mx-auto mb-1 text-stage-awaiting" />
                            <p className="text-lg font-bold text-stage-awaiting">{stats.unpaidOrders}</p>
                            <p className="text-xs text-muted-foreground">Não Pagos</p>
                          </div>
                          <div className="bg-stage-paid/20 rounded-lg p-2">
                            <Users className="h-4 w-4 mx-auto mb-1 text-stage-paid" />
                            <p className="text-lg font-bold text-stage-paid">{stats.paidOrders}</p>
                            <p className="text-xs text-muted-foreground">Pagos</p>
                          </div>
                          {stats.missingShopify >= 0 ? (
                            <div className={`rounded-lg p-2 cursor-pointer ${stats.missingShopify > 0 ? 'bg-destructive/10 animate-pulse' : 'bg-stage-paid/10'}`} onClick={() => handleVerifyShopify(event.id)}>
                              <AlertTriangle className={`h-4 w-4 mx-auto mb-1 ${stats.missingShopify > 0 ? 'text-destructive' : 'text-stage-paid'}`} />
                              <p className={`text-lg font-bold ${stats.missingShopify > 0 ? 'text-destructive' : 'text-stage-paid'}`}>{stats.missingShopify}</p>
                              <p className="text-xs text-muted-foreground">Sem Shopify</p>
                            </div>
                          ) : (
                            <div className="rounded-lg p-2 bg-secondary/50">
                              <Loader2 className="h-4 w-4 mx-auto mb-1 text-muted-foreground animate-spin" />
                              <p className="text-xs font-medium text-muted-foreground mt-1">Verificando...</p>
                            </div>
                          )}
                        </div>

                        <div className="flex gap-2">
                          <Button
                            className="flex-1 btn-accent"
                            onClick={() => handleOpenEvent(event.id)}
                          >
                            <Play className="h-4 w-4 mr-2" />
                            Abrir Evento
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => navigate(`/events/${event.id}/capture`)}
                            title="Captação / LP"
                          >
                            <Target className="h-4 w-4" />
                          </Button>
                          <Dialog>
                            <DialogTrigger asChild>
                              <Button
                                variant="outline"
                                size="icon"
                                title="Chat com Apresentadora"
                              >
                                <Send className="h-4 w-4" />
                              </Button>
                            </DialogTrigger>
                            <DialogContent className="sm:max-w-md h-[70vh] p-0 flex flex-col">
                              <DialogHeader className="px-4 pt-4 pb-0">
                                <DialogTitle className="flex items-center gap-2">
                                  <MessageCircle className="h-5 w-5 text-primary" />
                                  Chat com Apresentadora
                                </DialogTitle>
                              </DialogHeader>
                              <div className="flex-1 min-h-0">
                                <PresenterTeamChat eventId={event.id} presenterMode={false} />
                              </div>
                            </DialogContent>
                          </Dialog>
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => navigate(`/presenter/${event.id}`)}
                            title="Painel da Apresentadora"
                          >
                            <Monitor className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );

  };

  const renderEventGroup = (group: "today" | "upcoming" | "unscheduled" | "past", title: string) => {
    const items = scheduleGroups[group];
    if (items.length === 0 && group !== "upcoming") return null;
    const isPast = group === "past";
    const visibleItems = isPast ? items.slice(0, pastVisibleCount) : items;
    return (
      <section key={group} className="space-y-3" aria-label={title}>
        {isPast ? (
          <Button
            type="button"
            variant="ghost"
            className="h-auto justify-start gap-2 px-0 py-1 hover:bg-transparent"
            aria-expanded={pastEventsOpen}
            onClick={() => {
              setPastEventsOpen((open) => !open);
              if (pastEventsOpen) setPastVisibleCount(6);
            }}
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${pastEventsOpen ? "" : "-rotate-90"}`} />
            <span className="text-lg font-semibold">{title}</span>
            <span className="text-sm text-muted-foreground">({items.length})</span>
          </Button>
        ) : (
          <h2 className="text-lg font-semibold">
            {title} <span className="text-sm font-normal text-muted-foreground">({items.length})</span>
          </h2>
        )}
        {(!isPast || pastEventsOpen) && (
          items.length === 0 ? (
            <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">
              Nenhuma live marcada
            </p>
          ) : (
            <div className="grid min-w-0 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {visibleItems.map(renderEventCard)}
            </div>
          )
        )}
        {isPast && pastEventsOpen && pastVisibleCount < items.length && (
          <Button type="button" variant="outline" size="sm" onClick={() => setPastVisibleCount((count) => count + 6)}>
            Ver mais
          </Button>
        )}
      </section>
    );
  };

  return (
    <div className="events-corporate min-h-screen bg-background">
      <header className="corp-header sticky top-0 z-50 w-full">

        <div className="container flex min-h-16 flex-wrap items-center justify-between gap-2 py-2">
          <div className="flex items-center gap-2">
            <Calendar className="h-6 w-6 text-accent" />
            <h1 className="text-xl font-bold">Eventos / Lives</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ThemeToggle />
            <Button variant="ghost" size="sm" onClick={() => navigate('/')} className="gap-1">
              <Home className="h-4 w-4" />
              Início
            </Button>
            <Button variant="outline" onClick={() => navigate('/chat')} className="gap-2">
              <MessageCircle className="h-4 w-4" />
              Chat
            </Button>
            <Button className="btn-accent" onClick={handleNewLive} disabled={creatingDraft}>
              {creatingDraft ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Plus className="h-4 w-4 mr-2" />
              )}
              Nova Live
            </Button>
            <Dialog open={dialogOpen} onOpenChange={(open) => {
              setDialogOpen(open);
              if (!open) resetForm();
            }}>
              <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>
                    {editingEvent ? "Editar Evento" : "Novo Evento"}
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-4">
                  <div className="flex items-center justify-between gap-3"><Label htmlFor="live-followup">Follow-up automático</Label><Switch id="live-followup" checked={liveFollowupEnabled} onCheckedChange={setLiveFollowupEnabled}/></div>
                  <div className="space-y-2">
                    <Label htmlFor="name">Nome do Evento *</Label>
                    <Input
                      id="name"
                      placeholder="Ex: Live de Verão 2024"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="description">Descrição</Label>
                    <Textarea
                      id="description"
                      placeholder="Descrição opcional..."
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                  />
                  </div>
                  {/* Datas do evento — quando a live vai acontecer (pode durar vários dias) */}
                  <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                    <Label className="flex items-center gap-2 m-0">
                      <Calendar className="h-4 w-4" />
                      Data do Evento
                    </Label>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="startDate" className="text-xs text-muted-foreground">Início</Label>
                        <Input
                          id="startDate"
                          type="date"
                          value={startDate}
                          onChange={(e) => {
                            setStartDate(e.target.value);
                            if (endDate && e.target.value && endDate < e.target.value) setEndDate(e.target.value);
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="endDate" className="text-xs text-muted-foreground">Fim (opcional)</Label>
                        <Input
                          id="endDate"
                          type="date"
                          min={startDate || undefined}
                          value={endDate}
                          onChange={(e) => setEndDate(e.target.value)}
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Defina quando a live vai acontecer (pode ser uma data futura). Para eventos de vários dias, preencha a data de fim — assim conseguimos medir a duração depois.
                    </p>
                  </div>
                   {/* Modo de operação da live */}
                   <div className="space-y-2">
                     <Label>Como essa live vai funcionar? *</Label>
                     <div className="grid grid-cols-3 gap-2">
                       <button
                         type="button"
                         onClick={() => setOperationMode("manual")}
                         className={`rounded-lg border-2 p-3 text-left transition ${
                           operationMode === "manual"
                             ? "border-primary bg-primary/10"
                             : "border-border hover:border-primary/40"
                         }`}
                       >
                         <p className="font-semibold text-sm">Manual</p>
                         <p className="text-xs text-muted-foreground">
                           Do jeito de hoje: a equipe monta e envia o link de pagamento.
                         </p>
                       </button>
                       <button
                         type="button"
                         onClick={() => setOperationMode("member_area")}
                         className={`rounded-lg border-2 p-3 text-left transition ${
                           operationMode === "member_area"
                             ? "border-primary bg-primary/10"
                             : "border-border hover:border-primary/40"
                         }`}
                       >
                         <p className="font-semibold text-sm">Área de Clientes</p>
                         <p className="text-xs text-muted-foreground">
                           Link único na live: a cliente confirma e paga sozinha.
                         </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => setOperationMode("whatsapp")}
                          className={`rounded-lg border-2 p-3 text-left transition ${
                            operationMode === "whatsapp"
                              ? "border-primary bg-primary/10"
                              : "border-border hover:border-primary/40"
                          }`}
                        >
                          <p className="font-semibold text-sm">WhatsApp</p>
                          <p className="text-xs text-muted-foreground">
                            O botão da live leva pro WhatsApp e o atendimento roda na Central da Live.
                          </p>
                        </button>
                      </div>

                     {operationMode === "member_area" && (
                       <div className="space-y-1 pt-1">
                         <Label htmlFor="memberAreaSlug" className="text-xs text-muted-foreground">
                           Link público da área
                         </Label>
                         <Input
                           id="memberAreaSlug"
                           placeholder="live-julho-2"
                           value={memberAreaSlug}
                           onChange={(e) => setMemberAreaSlug(e.target.value)}
                         />
                         <p className="text-xs text-muted-foreground break-all">
                           checkout.bananacalcados.com.br/minha-area/
                           {(memberAreaSlug || name || "sua-live")
                             .normalize("NFD")
                             .replace(/[\u0300-\u036f]/g, "")
                             .toLowerCase()
                             .replace(/[^a-z0-9]+/g, "-")
                             .replace(/^-+|-+$/g, "")}
                         </p>
                       </div>
                     )}
                   </div>
                   {/* Canal do evento — define onde o pedido é roteado */}

                   <div className="space-y-2">
                     <Label className="flex items-center gap-2">
                       <Store className="h-4 w-4" />
                       Canal de Venda *
                     </Label>
                     <Select value={channel} onValueChange={setChannel}>
                       <SelectTrigger>
                         <SelectValue />
                       </SelectTrigger>
                       <SelectContent>
                         <SelectItem value="site">🌐 Site (Shopify) — venda online</SelectItem>
                         <SelectItem value="pos_perola">🏬 Loja Pérola — venda física</SelectItem>
                         <SelectItem value="pos_centro">🏬 Loja Centro — venda física</SelectItem>
                         <SelectItem value="pos_multi">🏬🏬 Duas lojas (Pérola + Centro) — envio manual</SelectItem>
                       </SelectContent>
                     </Select>
                     <p className="text-xs text-muted-foreground">
                       {channel === "site"
                         ? "Pedidos vão pra Shopify. Se cliente pedir retirada, vai à aba Retiradas (sem contar no faturamento da loja)."
                         : channel === "pos_multi"
                         ? "Pedido pago NÃO é enviado automático. No card de cada pedido você escolhe a loja e a vendedora que fez a venda. Conta como Faturamento Live da loja escolhida."
                         : "TODOS os pedidos pagos serão roteados automaticamente à aba Pedidos da loja escolhida e contam como venda dela."}
                     </p>
                   </div>
                   {/* Frete fixo do evento */}
                   <div className="space-y-2">
                     <Label htmlFor="shipping">Frete padrão (R$)</Label>
                     <Input
                       id="shipping"
                       type="number"
                       step="0.01"
                       min="0"
                       placeholder="Ex: 19.90 (deixe vazio para usar regras dinâmicas)"
                       value={shippingCost}
                       onChange={(e) => setShippingCost(e.target.value)}
                     />
                     <p className="text-xs text-muted-foreground">
                       Mesmo eventos de loja física podem ter frete (clientes de outras cidades / mototaxi).
                     </p>
                   </div>
                    <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
                      <div className="flex items-center justify-between">
                        <Label className="flex items-center gap-2 m-0">
                          <Send className="h-4 w-4" />
                          Canais de Disparo das Automações *
                        </Label>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-muted-foreground">
                            {automationEnabled ? "Ativada" : "Desativada"}
                          </span>
                          <Switch
                            checked={automationEnabled}
                            onCheckedChange={setAutomationEnabled}
                          />
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Selecione um ou mais canais. Quando mais de um for marcado, a mensagem inicial é disparada em todos ao mesmo tempo.
                      </p>
                      {[
                        { id: "whatsapp", label: "📱 WhatsApp (Z-API)", hint: "Risco de banimento em larga escala." },
                        { id: "instagram", label: "📷 Instagram DM", hint: "Janela de 24h do Meta. Ideal pra Lives no IG." },
                        { id: "meta_whatsapp", label: "🟢 WhatsApp API Oficial (Meta Cloud)", hint: "Usa templates aprovados, não sofre banimento." },
                      ].map((opt) => {
                        const checked = channelPreferences.includes(opt.id);
                        return (
                          <label
                            key={opt.id}
                            className="flex items-start gap-3 cursor-pointer rounded-md border bg-background p-2 hover:bg-muted/50"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(v) => {
                                setChannelPreferences((prev) => {
                                  const next = v
                                    ? Array.from(new Set([...prev, opt.id]))
                                    : prev.filter((c) => c !== opt.id);
                                  if (next.length > 0) setChannelPreference(next[0]);
                                  return next;
                                });
                              }}
                            />
                            <div className="flex-1">
                              <div className="text-sm font-medium">{opt.label}</div>
                              <div className="text-xs text-muted-foreground">{opt.hint}</div>
                            </div>
                          </label>
                        );
                      })}
                      {channelPreferences.length === 0 && (
                        <p className="text-xs text-destructive">Selecione pelo menos um canal.</p>
                      )}
                    </div>
                     {(channelPreferences.includes("whatsapp") || channelPreferences.includes("meta_whatsapp")) && (
                       <div className="space-y-2">
                         <Label className="flex items-center gap-2">
                           <Phone className="h-4 w-4" />
                           WhatsApp do Evento
                         </Label>
                         <Select value={selectedWhatsAppId} onValueChange={setSelectedWhatsAppId}>
                           <SelectTrigger>
                             <SelectValue placeholder="Selecione o número WhatsApp..." />
                           </SelectTrigger>
                           <SelectContent>
                             <SelectItem value="none">Nenhum (padrão)</SelectItem>
                             {whatsappNumbers.map(n => (
                               <SelectItem key={n.id} value={n.id}>
                                 {n.label} ({n.phone_display})
                               </SelectItem>
                             ))}
                           </SelectContent>
                         </Select>
                         <p className="text-xs text-muted-foreground">
                           Número WhatsApp usado para disparos automáticos neste evento.
                         </p>
                       </div>
                     )}
                     {channelPreferences.includes("meta_whatsapp") && (
                       <MetaTemplateConfigurator
                         whatsappNumberId={selectedWhatsAppId && selectedWhatsAppId !== "none" ? selectedWhatsAppId : null}
                         templateName={metaTemplateName}
                         language={metaTemplateLanguage}
                         bodyVariables={metaTemplateBodyVars}
                         headerVariable={metaTemplateHeaderVar}
                         onChange={(next) => {
                           setMetaTemplateName(next.templateName);
                           setMetaTemplateLanguage(next.language);
                           setMetaTemplateBodyVars(next.bodyVariables);
                           setMetaTemplateHeaderVar(next.headerVariable);
                         }}
                       />
                     )}
                     {channelPreferences.includes("meta_whatsapp") && (
                       <EventFollowupTemplates
                         whatsappNumberId={selectedWhatsAppId && selectedWhatsAppId !== "none" ? selectedWhatsAppId : null}
                         templates={followupTemplates}
                         onChange={setFollowupTemplates}
                       />
                     )}
                  <InitialMessageEditor
                    enabled={initialMessageEnabled}
                    blocks={initialMessageBlocks}
                    onChange={(next) => {
                      setInitialMessageEnabled(next.enabled);
                      setInitialMessageBlocks(next.blocks);
                    }}
                    buttons={igButtons}
                    onChangeButtons={setIgButtons}
                    automations={igAutomations}
                  />
                  <IgAutomationsManager
                    eventId={editingEvent}
                    automations={igAutomations}
                    onChange={setIgAutomations}
                  />
                  {editingEvent && operationMode === "whatsapp_autoatendimento" && (
                    <EventCatalogManager eventId={editingEvent} />
                  )}
                  {editingEvent && (
                    <EventTeamSelector eventId={editingEvent} />
                  )}
                  <div className="flex gap-3">
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={() => {
                        setDialogOpen(false);
                        resetForm();
                      }}
                    >
                      Cancelar
                    </Button>
                    <Button
                      className="flex-1 btn-accent"
                      onClick={handleSubmit}
                      disabled={!name.trim() || channelPreferences.length === 0}
                    >
                      {editingEvent ? "Salvar" : "Criar Evento"}
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </header>

      <main className="container py-6">
        <Tabs defaultValue="events" className="min-w-0">
          <TabsList className="mb-4 flex h-auto w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="events" className="gap-1">
              <Calendar className="h-4 w-4" /> Eventos
            </TabsTrigger>
             <TabsTrigger value="team" className="gap-1">

              <UserCheck className="h-4 w-4" /> Equipe
            </TabsTrigger>
            <TabsTrigger value="shipping" className="gap-1">
              <Truck className="h-4 w-4" /> Frete
            </TabsTrigger>
            <TabsTrigger value="participants" className="gap-1">
              <Trophy className="h-4 w-4" /> Participante Score
            </TabsTrigger>
            <TabsTrigger value="redirects" className="gap-1">
              <Send className="h-4 w-4" /> Redirecionador Live
            </TabsTrigger>
            <TabsTrigger value="carousel-templates" className="gap-1">
              <Images className="h-4 w-4" /> Templates API
            </TabsTrigger>
            <TabsTrigger value="typebots" className="gap-1">
              <MessageCircle className="h-4 w-4" /> Typebots
            </TabsTrigger>
            <TabsTrigger value="member-leads" className="gap-1">
              <UserPlus className="h-4 w-4" /> Leads Área de Membros
            </TabsTrigger>
            <TabsTrigger value="followup" className="gap-1"><MessageCircle className="h-4 w-4"/>Follow-up</TabsTrigger>
          </TabsList>

          <TabsContent value="typebots">
            <GlobalTypebotsPanel />
          </TabsContent>
          <TabsContent value="followup"><GlobalFollowupPanel events={events} numbers={whatsappNumbers}/></TabsContent>


          <TabsContent value="member-leads">
            <MemberAreaLeadsPanel />
          </TabsContent>



          <TabsContent value="events">
            <EventCustomerOrderSearch />
            <EventsDashboard />
            
            {isLoading ? (
              <div className="text-center py-12 text-muted-foreground">
                Carregando eventos...
              </div>
            ) : events.length === 0 ? (
              <Card className="border-dashed">
                <CardContent className="flex flex-col items-center justify-center py-12">
                  <Calendar className="h-12 w-12 text-muted-foreground mb-4" />
                  <h3 className="text-lg font-medium mb-2">Nenhum evento criado</h3>
                  <p className="text-muted-foreground text-center mb-4">
                    Crie seu primeiro evento para começar a organizar os pedidos das lives.
                  </p>
                  <Button className="btn-accent" onClick={handleNewLive} disabled={creatingDraft}>
                    <Plus className="h-4 w-4 mr-2" />
                    Criar Primeiro Evento
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-6">
                {renderEventGroup("today", "Hoje")}
                {renderEventGroup("upcoming", "Próximas")}
                {renderEventGroup("unscheduled", "Sem data")}
                {renderEventGroup("past", "Já passaram")}
              </div>
            )}
          </TabsContent>



          <TabsContent value="team">
            <EventTeamManager />
          </TabsContent>

          <TabsContent value="shipping">
            <div className="space-y-4">
              {events.map(event => (
                <ShippingRulesManager key={event.id} eventId={event.id} />
              ))}
              {events.length === 0 && (
                <p className="text-center text-muted-foreground py-6">Crie um evento primeiro para configurar fretes.</p>
              )}
            </div>
          </TabsContent>

          <TabsContent value="participants">
            <ParticipantScorePanel />
          </TabsContent>

          <TabsContent value="redirects">
            <LiveRedirectManager />
          </TabsContent>

          <TabsContent value="carousel-templates">
            <EventCarouselTemplatesTab />
          </TabsContent>
        </Tabs>

      </main>

      <EventSetupWizard
        event={wizardEvent}
        events={events}
        onOpenExisting={handleOpenExistingEvent}
        open={wizardOpen}
        onOpenChange={(open) => {
          setWizardOpen(open);
          if (!open) {
            setWizardEvent(null);
            // If closed without finishing, drop a pristine draft.
            discardDraftIfPristine();
          }
        }}
        onCompleted={() => {
          const id = wizardEvent?.id;
          setDraftEventId(null);
          setWizardOpen(false);
          setWizardEvent(null);
          fetchEvents();
          if (id) enterEvent(id);
        }}
      />
    </div>
  );
};

export default Events;
