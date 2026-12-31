import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { TemplateGateConfirmDialog } from "@/components/marketing/TemplateGateConfirmDialog";
import { TemplateCategoryBadge } from "@/components/marketing/TemplateCategoryBadge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  History, Send, CheckCircle, XCircle, Eye, Clock, RefreshCw,
  MessageSquare, BarChart3, Users, ChevronDown, ChevronUp,
  Pause, Play, CalendarClock, Trash2, Copy, Pencil, Check, X,
  Download, FileSpreadsheet, FileText, TestTube,
} from "lucide-react";
import { DispatchAttributionPanel } from "./DispatchAttributionPanel";
import { DispatchTrackingFunnel } from "./DispatchTrackingFunnel";
import { countDispatchRecipients, fetchAllDispatchRecipients } from "@/lib/marketing/dispatchRecipients";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";

interface DispatchRecord {
  id: string;
  template_name: string;
  template_category?: string | null;
  campaign_name: string | null;
  audience_source: string;
  audience_filters: any;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  rendered_message: string | null;
  force_resend: boolean;
  created_at: string;
  started_at: string;
  completed_at: string | null;
  status: string;
  whatsapp_number_id?: string | null;
  whatsapp_instance_label?: string | null;
  whatsapp_phone_display?: string | null;
  variables_config?: any;
  stats?: {
    delivered: number;
    read: number;
    sent: number;
    failed: number;
    total: number;
    dispatched: number;
    interactions: number;
  };
}

interface RecipientRow {
  phone: string;
  recipient_name: string | null;
  status: string;
  message_wamid: string | null;
}

export interface DuplicateDispatchData {
  template_name: string;
  template_language: string | null;
  whatsapp_number_id: string | null;
  audience_source: string | null;
  audience_filters: any;
  variables_config: any;
  force_resend: boolean;
  header_media_url: string | null;
  template_components: any;
  has_dynamic_vars: boolean;
  recipients: { phone: string; name: string | null }[];
  // When set, the dispatcher should UPDATE this existing dispatch instead of creating a new one
  edit_dispatch_id?: string | null;
  campaign_name?: string | null;
  /** Edit mode: number of recipients already stored (list is kept as-is). */
  existing_recipients_count?: number | null;
  scheduled_at?: string | null;
  tipo_comunicacao?: string | null;
  track_clicks?: boolean | null;
}

interface DispatchHistoryListProps {
  onDuplicate?: (data: DuplicateDispatchData) => void;
}

function DispatchMetadataCard({ dispatch, getAudienceLabel, onCostUpdate }: {
  dispatch: DispatchRecord;
  getAudienceLabel: (source: string, filters: any) => string;
  onCostUpdate: (newCost: number) => void;
}) {
  const [editingCost, setEditingCost] = useState(false);
  const [costValue, setCostValue] = useState("");

  const currentCost = (dispatch as any).cost_per_message;
  const categoryDefault = dispatch.template_category === 'UTILITY' ? 0.05 : 0.40;
  const displayCost = currentCost != null ? Number(currentCost) : categoryDefault;

  const handleSaveCost = async () => {
    const parsed = parseFloat(costValue.replace(",", "."));
    if (isNaN(parsed) || parsed < 0) { toast.error("Valor inválido"); return; }
    try {
      await supabase.from('dispatch_history').update({ cost_per_message: parsed } as any).eq('id', dispatch.id);
      onCostUpdate(parsed);
      setEditingCost(false);
      toast.success(`Custo atualizado para R$ ${parsed.toFixed(2)}/msg`);
    } catch { toast.error("Erro ao salvar custo"); }
  };

  return (
    <Card className="p-3 space-y-1 text-sm">
      <div><strong>Início:</strong> {format(new Date(dispatch.created_at), "dd/MM/yyyy HH:mm:ss", { locale: ptBR })}</div>
      {dispatch.completed_at && (
        <div><strong>Fim:</strong> {format(new Date(dispatch.completed_at), "dd/MM/yyyy HH:mm:ss", { locale: ptBR })}</div>
      )}
      <div><strong>Instância WhatsApp:</strong> {dispatch.whatsapp_instance_label || '—'}{dispatch.whatsapp_phone_display ? ` (${dispatch.whatsapp_phone_display})` : ''}</div>
      <div><strong>Template:</strong> {dispatch.template_name || '—'}</div>
      <div><strong>Categoria (no envio):</strong> {dispatch.template_category === 'UTILITY' ? 'Utilidade' : dispatch.template_category === 'MARKETING' ? 'Marketing' : '—'}</div>
      <div className="flex items-center gap-2 flex-wrap">
        <strong>Custo/msg:</strong>
        {editingCost ? (
          <div className="flex items-center gap-1">
            <span className="text-xs">R$</span>
            <Input
              className="h-6 w-[80px] text-xs"
              value={costValue}
              onChange={e => setCostValue(e.target.value)}
              placeholder="0.05"
              autoFocus
              onKeyDown={e => { if (e.key === 'Enter') handleSaveCost(); if (e.key === 'Escape') setEditingCost(false); }}
            />
            <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={handleSaveCost}>
              <Check className="h-3 w-3 text-emerald-500" />
            </Button>
            <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditingCost(false)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <span className="flex items-center gap-1">
            R$ {displayCost.toFixed(2)}
            <Button
              variant="ghost" size="sm" className="h-5 w-5 p-0 opacity-40 hover:opacity-100"
              onClick={() => { setEditingCost(true); setCostValue(displayCost.toFixed(2)); }}
              title="Alterar custo por mensagem"
            >
              <Pencil className="h-3 w-3" />
            </Button>
            {currentCost != null && currentCost !== categoryDefault && (
              <Badge variant="outline" className="text-[9px] px-1 py-0">personalizado</Badge>
            )}
          </span>
        )}
      </div>
      <div><strong>Público:</strong> {getAudienceLabel(dispatch.audience_source, dispatch.audience_filters)}</div>
      <div><strong>Reenvio forçado:</strong> {dispatch.force_resend ? 'Sim' : 'Não'}</div>
    </Card>
  );
}

export function DispatchHistoryList({ onDuplicate }: DispatchHistoryListProps = {}) {
  const [dispatches, setDispatches] = useState<DispatchRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedDispatch, setSelectedDispatch] = useState<DispatchRecord | null>(null);
  const [recipients, setRecipients] = useState<RecipientRow[]>([]);
  const [recipientStats, setRecipientStats] = useState<Record<string, string>>({});
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [externalDialog, setExternalDialog] = useState<{ dispatchId: string; fields: { key: string; label: string }[] } | null>(null);
  const [externalValues, setExternalValues] = useState<Record<string, string>>({});
  const [externalSaving, setExternalSaving] = useState(false);
  // Test-send: send a single message to a test phone using this dispatch's saved
  // config (template + variables + external field values), without dispatching.
  const [testDialog, setTestDialog] = useState<{ dispatchId: string; templateName: string; fields: { key: string; label: string }[] } | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testExternalValues, setTestExternalValues] = useState<Record<string, string>>({});
  const [testSending, setTestSending] = useState(false);

  const loadHistory = useCallback(async () => {
    setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from('dispatch_history')
        .select('*')
        .order('started_at', { ascending: false })
        .limit(200);

      if (error) throw error;
      if (!data || data.length === 0) {
        setDispatches([]);
        return;
      }

      const numberIds = [...new Set((data as any[]).map((d) => d.whatsapp_number_id).filter(Boolean))];
      const numberMap = new Map<string, { label: string | null; phone_display: string | null }>();

      if (numberIds.length > 0) {
        const { data: numbers } = await supabase
          .from('whatsapp_numbers_safe')
          .select('id, label, phone_display')
          .in('id', numberIds);

        numbers?.forEach((n: any) => {
          numberMap.set(n.id, { label: n.label || null, phone_display: n.phone_display || null });
        });
      }

      const enriched = data.map((d: any) => {
        const dispatched = d.sent_count || 0;
        const failed = d.failed_count || 0;
        return {
          ...d,
          whatsapp_instance_label: numberMap.get(d.whatsapp_number_id)?.label || null,
          whatsapp_phone_display: numberMap.get(d.whatsapp_number_id)?.phone_display || null,
          stats: {
            delivered: 0,
            read: 0,
            sent: Math.max(0, dispatched - failed),
            failed,
            total: d.total_recipients || dispatched + failed,
            dispatched,
            interactions: 0,
          },
        };
      });

      setDispatches(enriched);
    } catch (err) {
      console.error('Error loading dispatch history:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Realtime subscription: update sent_count/status live as dispatch_history rows change
  useEffect(() => {
    const channel = supabase
      .channel('dispatch-history-live')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'dispatch_history' },
        (payload: any) => {
          const updated = payload.new;
          if (!updated?.id) return;
          setDispatches(prev => prev.map(d =>
            d.id === updated.id
              ? {
                  ...d,
                  sent_count: updated.sent_count ?? d.sent_count,
                  failed_count: updated.failed_count ?? d.failed_count,
                  status: updated.status ?? d.status,
                  completed_at: updated.completed_at ?? d.completed_at,
                  stats: d.stats
                    ? { ...d.stats, dispatched: updated.sent_count ?? d.stats.dispatched }
                    : d.stats,
                }
              : d
          ));
          setSelectedDispatch(prev =>
            prev && prev.id === updated.id
              ? {
                  ...prev,
                  sent_count: updated.sent_count ?? prev.sent_count,
                  failed_count: updated.failed_count ?? prev.failed_count,
                  status: updated.status ?? prev.status,
                  completed_at: updated.completed_at ?? prev.completed_at,
                }
              : prev
          );
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);

  const openDetail = async (dispatch: DispatchRecord) => {
    setSelectedDispatch(dispatch);
    setIsLoadingDetail(true);
    setRecipientStats({});
    try {
      // Fetch ALL recipients (up to 50k): parte atual + parte arquivada do disparo.
      const allRecipients: RecipientRow[] = (await fetchAllDispatchRecipients(dispatch.id, { max: 50000 }))
        .map(r => ({ phone: r.phone, recipient_name: r.recipient_name, status: r.status as string, message_wamid: r.message_wamid }));

      setRecipients(allRecipients);

      const statusRank: Record<string, number> = { failed: 0, sent: 1, delivered: 2, read: 3 };

      // Aggregate the summary cards (Lidas / Não lidas / Entrega / Leitura) from a
      // status map, using dispatch_recipients.status as the fast, live source.
      const aggregateAndSet = (statusMap: Record<string, string>) => {
        const agg = { read: 0, delivered: 0, sent: 0, failed: 0, pending: 0 };
        for (const r of allRecipients) {
          let p = r.phone.replace(/\D/g, '');
          if (!p.startsWith('55')) p = '55' + p;
          const live = statusMap[p] || r.status || 'pending';
          if (live === 'read') agg.read++;
          else if (live === 'delivered') agg.delivered++;
          else if (live === 'failed') agg.failed++;
          else if (live === 'sent') agg.sent++;
          else agg.pending++; // pending/leased — ainda NÃO disparado
        }
        // "Disparados" = apenas o que saiu de fato. Nunca contar fila pendente.
        const reallyDispatched = agg.read + agg.delivered + agg.sent + agg.failed;
        setSelectedDispatch(prev =>
          prev && prev.id === dispatch.id
            ? {
                ...prev,
                stats: {
                  ...(prev.stats || ({} as any)),
                  read: agg.read,
                  delivered: agg.delivered,
                  sent: agg.sent,
                  failed: agg.failed || prev.stats?.failed || 0,
                  dispatched: prev.sent_count || reallyDispatched,
                  interactions: prev.stats?.interactions || 0,
                  // "Lista" = pessoas REALMENTE enfileiradas após o motor de cota
                  // (linhas em dispatch_recipients), não a seleção bruta da tela.
                  total: allRecipients.length || prev.total_recipients || 0,
                },
              }
            : prev
        );
      };


      // STEP 1 — show numbers INSTANTLY from dispatch_recipients.status. The Meta
      // webhook already updates this column per recipient (via message_wamid), so
      // it is the live source of truth. No extra query needed to display the cards.
      aggregateAndSet({});
      setIsLoadingDetail(false);

      // STEP 2 — background enrichment. Only for recipients that are NOT already at
      // the terminal "read" status, in case a status update landed in
      // whatsapp_messages but the dispatch_recipients row wasn't linked. Runs in
      // PARALLEL (not a sequential loop) so it never blocks the UI for minutes.
      if (allRecipients.length > 0) {
        const pending = allRecipients.filter(r => (r.status || 'sent') !== 'read');
        if (pending.length === 0) return;

        const phones = Array.from(new Set(pending.map((r: any) => {
          let p = r.phone.replace(/\D/g, '');
          if (!p.startsWith('55')) p = '55' + p;
          return p;
        })));

        const startTime = new Date(dispatch.created_at);
        startTime.setMinutes(startTime.getMinutes() - 2);
        const endTime = dispatch.completed_at
          ? new Date(new Date(dispatch.completed_at).getTime() + 24 * 60 * 60 * 1000)
          : new Date();

        const chunks: string[][] = [];
        for (let i = 0; i < phones.length; i += 200) chunks.push(phones.slice(i, i + 200));

        const results = await Promise.all(
          chunks.map(batch =>
            supabase
              .from('whatsapp_messages')
              .select('phone, status')
              .eq('direction', 'outgoing')
              .in('phone', batch)
              .gte('created_at', startTime.toISOString())
              .lte('created_at', endTime.toISOString())
              .then(res => res.data || [])
          )
        );

        // Seed the map with the live dispatch_recipients status so enrichment can
        // only UPGRADE (never downgrade) a recipient's status.
        const statusMap: Record<string, string> = {};
        for (const r of allRecipients) {
          let p = r.phone.replace(/\D/g, '');
          if (!p.startsWith('55')) p = '55' + p;
          const s = r.status || '';
          if (s && (!statusMap[p] || (statusRank[s] || 0) > (statusRank[statusMap[p]] || 0))) {
            statusMap[p] = s;
          }
        }
        let changed = false;
        for (const rows of results) {
          for (const msg of rows) {
            const current = statusMap[msg.phone];
            if (!current || (statusRank[msg.status] || 0) > (statusRank[current] || 0)) {
              statusMap[msg.phone] = msg.status;
              changed = true;
            }
          }
        }

        if (changed) {
          setRecipientStats(statusMap);
          aggregateAndSet(statusMap);
        }
      }
    } catch (err) {
      console.error('Error loading recipients:', err);
    } finally {
      setIsLoadingDetail(false);
    }
  };


  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'read': return <Badge className="bg-blue-500/20 text-blue-700 dark:text-blue-300 text-xs">Lida</Badge>;
      case 'delivered': return <Badge className="bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs">Entregue</Badge>;
      case 'sent': return <Badge className="bg-amber-500/20 text-amber-700 dark:text-amber-300 text-xs">Enviada</Badge>;
      case 'failed': return <Badge variant="destructive" className="text-xs">Falhou</Badge>;
      default: return <Badge variant="outline" className="text-xs">Pendente</Badge>;
    }
  };

  const getDispatchStatusBadge = (d: DispatchRecord) => {
    if (d.status === 'sending') return <Badge className="bg-amber-500/20 text-amber-700 animate-pulse text-xs"><Clock className="h-3 w-3 mr-1" />Enviando</Badge>;
    if (d.status === 'completed') return <Badge className="bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs"><CheckCircle className="h-3 w-3 mr-1" />Concluído</Badge>;
    if (d.status === 'cancelled') return <Badge variant="outline" className="text-xs"><XCircle className="h-3 w-3 mr-1" />Cancelado</Badge>;
    if (d.status === 'scheduled') return <Badge className="bg-blue-500/20 text-blue-700 dark:text-blue-300 text-xs"><CalendarClock className="h-3 w-3 mr-1" />Agendado</Badge>;
    if (d.status === 'scheduled_paused') return <Badge className="bg-muted text-muted-foreground text-xs"><Pause className="h-3 w-3 mr-1" />Pausado</Badge>;
    return <Badge variant="outline" className="text-xs">{d.status}</Badge>;
  };

  // Actually flips the dispatch to 'sending' and kicks off the workers.
  // `externalValues` (opcional) mapeia a chave da variável → valor colado no
  // popup de campos externos (ex.: link da live) e é gravado em variables_config
  // antes do envio.
  const runTrigger = async (dispatchId: string, externalValues?: Record<string, string>) => {
    try {
      if (externalValues && Object.keys(externalValues).length > 0) {
        const dispatch = dispatches.find(d => d.id === dispatchId);
        const cfg = { ...(dispatch?.variables_config || {}) };
        for (const [key, value] of Object.entries(externalValues)) {
          if (cfg[key]) cfg[key] = { ...cfg[key], externalValue: value };
        }
        await supabase
          .from('dispatch_history')
          .update({ variables_config: cfg } as any)
          .eq('id', dispatchId);
      }

      await supabase
        .from('dispatch_history')
        .update({ status: 'sending', started_at: new Date().toISOString(), completed_at: null, pause_reason: null } as any)
        .eq('id', dispatchId);

      const { data, error } = await supabase.functions.invoke('vps-dispatch-proxy', {
        body: { dispatchId },
      });

      if (error || data?.error) {
        await supabase
          .from('dispatch_history')
          .update({ status: 'scheduled_paused', processing_batch: false, started_at: null } as any)
          .eq('id', dispatchId);
        throw new Error(data?.error || error?.message || 'Falha ao iniciar disparo');
      }

      toast.success("🚀 Disparo iniciado!");
      loadHistory();
    } catch (error) {
      console.error('Error triggering dispatch:', error);
      toast.error("Erro ao iniciar disparo");
      loadHistory();
    }
  };

  // "Disparar" primeiro confere a categoria do modelo na Meta (resumo com pessoas e custo); só depois segue.
  const [gateDispatch, setGateDispatch] = useState<DispatchRecord | null>(null);
  const handleTriggerNow = (dispatchId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setGateDispatch(dispatches.find(d => d.id === dispatchId) || null);
  };

  const continueTrigger = async (dispatchId: string) => {
    // Detecta variáveis do tipo "Campo externo" — se houver, pede os valores
    // antes de disparar (ex.: link da live gerado só quando a live começa).
    const dispatch = dispatches.find(d => d.id === dispatchId);
    const cfg = (dispatch?.variables_config || {}) as Record<string, any>;
    const externalFields = Object.entries(cfg)
      .filter(([, vc]) => vc && vc.mode === '__external__')
      .map(([key, vc]) => ({ key, label: (vc.staticValue || 'Campo externo') as string }));

    if (externalFields.length > 0) {
      setExternalDialog({ dispatchId, fields: externalFields });
      setExternalValues(Object.fromEntries(externalFields.map(f => [f.key, ''])));
      return;
    }

    await runTrigger(dispatchId);
  };

  const confirmExternalTrigger = async () => {
    if (!externalDialog) return;
    if (externalDialog.fields.some(f => !(externalValues[f.key] || '').trim())) {
      toast.error("Preencha todos os campos externos");
      return;
    }
    setExternalSaving(true);
    try {
      await runTrigger(externalDialog.dispatchId, externalValues);
      setExternalDialog(null);
      setExternalValues({});
    } finally {
      setExternalSaving(false);
    }
  };

  // Open the test dialog for a saved dispatch. Pre-fills external fields with the
  // value already stored (if any), so the user can confirm/adjust the live link.
  const handleOpenTest = (dispatchId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const dispatch = dispatches.find(d => d.id === dispatchId);
    const cfg = (dispatch?.variables_config || {}) as Record<string, any>;
    const fields = Object.entries(cfg)
      .filter(([, vc]) => vc && vc.mode === '__external__')
      .map(([key, vc]) => ({ key, label: (vc.staticValue || 'Campo externo') as string }));
    setTestDialog({ dispatchId, templateName: dispatch?.template_name || '', fields });
    setTestExternalValues(Object.fromEntries(
      fields.map(f => [f.key, (cfg[f.key]?.externalValue || '') as string])
    ));
    setTestPhone("");
  };

  // Fire a single test message via the dispatch-worker test path.
  const runTest = async () => {
    if (!testDialog) return;
    if (testPhone.replace(/\D/g, '').length < 8) {
      toast.error("Informe um número de teste válido");
      return;
    }
    setTestSending(true);
    try {
      const { data, error } = await supabase.functions.invoke('dispatch-worker', {
        body: {
          dispatchId: testDialog.dispatchId,
          testPhone: testPhone.replace(/\D/g, ''),
          externalOverrides: testExternalValues,
        },
      });
      if (error || data?.success === false) {
        throw new Error(data?.error || error?.message || 'Falha no envio de teste');
      }
      toast.success("✅ Teste enviado! Confira no WhatsApp de teste.");
      setTestDialog(null);
      setTestExternalValues({});
      setTestPhone("");
    } catch (err) {
      console.error('Test send error:', err);
      toast.error("Erro ao enviar teste: " + (err as Error).message);
    } finally {
      setTestSending(false);
    }
  };



  const handleCancelScheduled = async (dispatchId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await supabase.from('dispatch_history').update({ status: 'cancelled' }).eq('id', dispatchId);
    toast.info("Disparo cancelado");
    loadHistory();
  };

  // Um disparo só pode ser apagado se NUNCA enviou nada.
  const canDeleteDispatch = (d: DispatchRecord) => {
    const dispatched = d.stats?.dispatched || d.sent_count || 0;
    return d.status !== 'sending' && dispatched === 0 && (d.failed_count || 0) === 0;
  };

  const handleDeleteDispatch = async (dispatch: DispatchRecord, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`Apagar definitivamente "${dispatch.campaign_name || dispatch.template_name}"? Essa campanha não teve nenhum envio.`)) return;
    try {
      const { data, error } = await supabase.rpc('delete_unsent_dispatch' as any, { p_dispatch_id: dispatch.id });
      const res = data as { ok?: boolean; error?: string } | null;
      if (error || res?.ok === false) throw new Error(res?.error || error?.message || 'Falha ao apagar');
      setDispatches(prev => prev.filter(x => x.id !== dispatch.id));
      toast.success('Campanha apagada');
    } catch (err) {
      toast.error('Erro ao apagar: ' + (err as Error).message);
    }
  };

  const fetchDispatchRecipients = async (dispatchId: string) => {
    const recs = await fetchAllDispatchRecipients(dispatchId);
    return recs.map(r => ({ phone: r.phone, recipient_name: r.recipient_name }));
  };

  const handleDuplicate = async (dispatch: DispatchRecord, e: React.MouseEvent, editMode = false) => {
    e.stopPropagation();
    if (!onDuplicate) return;
    try {
      // Editing keeps the stored recipient list (and tracking codes) untouched:
      // only count it, never download/re-enqueue it.
      let existingCount: number | null = null;
      let recs: { phone: string; recipient_name: string | null }[] = [];
      if (editMode) {
        existingCount = await countDispatchRecipients(dispatch.id);
      }
      if (!existingCount) recs = await fetchDispatchRecipients(dispatch.id);

      const d = dispatch as any;
      onDuplicate({
        template_name: d.template_name,
        template_language: d.template_language || null,
        whatsapp_number_id: d.whatsapp_number_id || null,
        audience_source: d.audience_source || null,
        audience_filters: d.audience_filters || {},
        variables_config: d.variables_config || {},
        force_resend: d.force_resend || false,
        header_media_url: d.header_media_url || null,
        template_components: d.template_components || null,
        has_dynamic_vars: d.has_dynamic_vars || false,
        recipients: (recs || []).map((r: any) => ({ phone: r.phone, name: r.recipient_name })),
        edit_dispatch_id: editMode ? dispatch.id : null,
        campaign_name: d.campaign_name || null,
        existing_recipients_count: existingCount,
        scheduled_at: d.scheduled_at || null,
        tipo_comunicacao: d.tipo_comunicacao || null,
        track_clicks: d.track_clicks ?? null,
      });
      toast.success(editMode
        ? "Disparo carregado para edição — altere e salve novamente"
        : "Disparo duplicado — edite as configurações e dispare quando quiser");
    } catch {
      toast.error(editMode ? "Erro ao carregar disparo para edição" : "Erro ao duplicar disparo");
    }
  };

  const calcRate = (value: number, total: number) => {
    if (total === 0) return '0%';
    return `${((value / total) * 100).toFixed(1)}%`;
  };

  const getAudienceLabel = (source: string, filters: any) => {
    const parts: string[] = [];
    if (source === 'crm') parts.push('CRM');
    else if (source === 'leads') parts.push('Leads');
    else if (source === 'both') parts.push('CRM + Leads');

    if (filters?.rfm && filters.rfm !== 'all') parts.push(`RFM: ${filters.rfm}`);
    if (filters?.state && filters.state !== 'all') parts.push(`UF: ${filters.state}`);
    if (filters?.city && filters.city !== 'all') parts.push(`Cidade: ${filters.city}`);
    if (filters?.ddd && filters.ddd !== 'all') parts.push(`DDD: ${filters.ddd}`);
    if (filters?.region && filters.region !== 'all') parts.push(`Região: ${filters.region}`);
    if (filters?.campaign && filters.campaign !== 'all') parts.push(`Campanha: ${filters.campaign}`);

    return parts.length > 0 ? parts.join(' • ') : source || 'N/A';
  };

  const handleSaveRename = async (dispatchId: string) => {
    try {
      await supabase.from('dispatch_history').update({ campaign_name: editName.trim() || null } as any).eq('id', dispatchId);
      setDispatches(prev => prev.map(d => d.id === dispatchId ? { ...d, campaign_name: editName.trim() || null } : d));
      setEditingId(null);
      toast.success("Campanha renomeada!");
    } catch {
      toast.error("Erro ao renomear");
    }
  };

  const exportRecipients = (format: 'csv' | 'xls') => {
    if (recipients.length === 0) return;
    const header = ['Telefone', 'Nome', 'Status'];
    const rows = recipients.map((r) => {
      let formattedPhone = r.phone.replace(/\D/g, '');
      if (!formattedPhone.startsWith('55')) formattedPhone = '55' + formattedPhone;
      const liveStatus = recipientStats[formattedPhone] || r.status || 'pending';
      return [r.phone, r.recipient_name || '', liveStatus];
    });

    if (format === 'csv') {
      const csvContent = [header, ...rows].map(row => row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `destinatarios_${selectedDispatch?.template_name || 'disparo'}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`CSV exportado com ${recipients.length} destinatários`);
    } else {
      // XLS (tab-separated, opens in Excel)
      const xlsContent = [header, ...rows].map(row => row.join('\t')).join('\n');
      const blob = new Blob(['\uFEFF' + xlsContent], { type: 'application/vnd.ms-excel;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `destinatarios_${selectedDispatch?.template_name || 'disparo'}.xls`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`XLS exportado com ${recipients.length} destinatários`);
    }
  };

  const filteredDispatches = dispatches.filter((dispatch) => {
    const createdAt = new Date(dispatch.created_at).getTime();
    const fromTime = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toTime = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    if (fromTime && createdAt < fromTime) return false;
    if (toTime && createdAt > toTime) return false;
    return true;
  });

  return (
    <Card className="mt-6">
      <CardHeader className="pb-2 cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <CardTitle className="text-sm flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <History className="h-4 w-4" />
            Histórico de Disparos ({filteredDispatches.length}/{dispatches.length})
          </span>
          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="h-8 w-[150px] text-xs" />
            <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="h-8 w-[150px] text-xs" />
            <Button variant="ghost" size="sm" onClick={() => { setDateFrom(""); setDateTo(""); }} className="h-7 px-2 text-xs">
              Limpar
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => loadHistory()}
              disabled={isLoading}
              className="h-7 px-2"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </Button>
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </CardTitle>
      </CardHeader>

      {expanded && (
        <CardContent className="pt-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
              <RefreshCw className="h-4 w-4 animate-spin mr-2" /> Carregando histórico...
            </div>
          ) : (
            <ScrollArea className="h-[620px] pr-3">
              <div className="space-y-2">
                {filteredDispatches.length === 0 ? (
                  <div className="py-8 text-center text-sm text-muted-foreground">Nenhum disparo encontrado no período.</div>
                ) : filteredDispatches.map((d) => {
                  const s = d.stats || { delivered: 0, read: 0, sent: 0, failed: 0, total: 0, dispatched: 0, interactions: 0 };
                  const dispatched = s.dispatched || d.sent_count || 0;
                  const deliveryRate = calcRate(s.delivered + s.read, dispatched);
                  const readRate = calcRate(s.read, dispatched);

                  return (
                    <div
                      key={d.id}
                      className="border rounded-lg p-3 hover:bg-muted/30 cursor-pointer transition-colors"
                      onClick={() => openDetail(d)}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {editingId === d.id ? (
                              <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                                <Input
                                  className="h-6 text-xs w-[200px]"
                                  value={editName}
                                  onChange={e => setEditName(e.target.value)}
                                  placeholder="Nome da campanha"
                                  autoFocus
                                  onKeyDown={e => { if (e.key === 'Enter') handleSaveRename(d.id); if (e.key === 'Escape') setEditingId(null); }}
                                />
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => handleSaveRename(d.id)}>
                                  <Check className="h-3 w-3 text-emerald-500" />
                                </Button>
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditingId(null)}>
                                  <X className="h-3 w-3" />
                                </Button>
                              </div>
                            ) : (
                              <>
                                {d.campaign_name && (
                                  <span className="text-sm font-medium">{d.campaign_name}</span>
                                )}
                                <span className={`font-mono text-sm ${d.campaign_name ? 'text-muted-foreground text-xs' : 'font-medium'}`}>{d.template_name}</span>
                                <Button
                                  variant="ghost" size="sm" className="h-5 w-5 p-0 opacity-40 hover:opacity-100"
                                  onClick={e => { e.stopPropagation(); setEditingId(d.id); setEditName(d.campaign_name || ''); }}
                                  title="Renomear campanha"
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                              </>
                            )}
                            {getDispatchStatusBadge(d)}
                            {(d.status === 'scheduled' || d.status === 'scheduled_paused') && (d as any).template_category && (
                              <span title="Categoria salva quando o disparo foi criado. A atual é conferida na Meta ao disparar.">
                                <TemplateCategoryBadge category={(d as any).template_category} />
                              </span>
                            )}
                            {d.force_resend && (
                              <Badge variant="outline" className="text-xs border-amber-500 text-amber-600">Reenvio</Badge>
                            )}
                          </div>
                          {d.status === 'scheduled_paused' && (d as any).pause_reason && (
                            <p role="alert" className="mt-1 text-xs text-destructive">{(d as any).pause_reason}</p>
                          )}
                          <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {format(new Date(d.created_at), "dd/MM HH:mm", { locale: ptBR })}
                            </span>
                            {(d as any).scheduled_at && (d.status === 'scheduled' || d.status === 'scheduled_paused') && (
                              <span className="flex items-center gap-1 text-blue-600">
                                <CalendarClock className="h-3 w-3" />
                                {format(new Date((d as any).scheduled_at), "dd/MM HH:mm", { locale: ptBR })}
                              </span>
                            )}
                            <span className="flex items-center gap-1">
                              <Users className="h-3 w-3" />
                              {dispatched}/{d.total_recipients} disp.
                            </span>
                            <span className="truncate max-w-[200px]">
                              {getAudienceLabel(d.audience_source, d.audience_filters)}
                            </span>
                          </div>
                          {d.status === 'sending' && (() => {
                            const total = d.total_recipients || dispatched;
                            const pct = total > 0 ? Math.min(100, Math.round((dispatched / total) * 100)) : 0;
                            const remaining = Math.max(0, total - dispatched);
                            return (
                              <div className="mt-2">
                                <div className="flex items-center justify-between text-[11px] mb-1">
                                  <span className="font-medium text-amber-600">{pct}% enviado</span>
                                  <span className="text-muted-foreground">
                                    {dispatched} feitos · {remaining} restantes
                                  </span>
                                </div>
                                <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-amber-500 transition-all duration-500"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })()}
                        </div>

                        <div className="flex items-center gap-2 text-xs shrink-0">
                          {onDuplicate && (d.status === 'scheduled' || d.status === 'scheduled_paused') && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 gap-1 text-xs"
                              onClick={(e) => handleDuplicate(d, e, true)}
                              title="Editar disparo (template, variáveis, audiência)"
                            >
                              <Pencil className="h-3 w-3" />Editar
                            </Button>
                          )}
                          {onDuplicate && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 gap-1 text-xs"
                              onClick={(e) => handleDuplicate(d, e, false)}
                              title="Duplicar disparo"
                            >
                              <Copy className="h-3 w-3" />Duplicar
                            </Button>
                          )}
                          {(d.status === 'scheduled' || d.status === 'scheduled_paused') ? (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 gap-1 text-xs"
                                onClick={(e) => handleOpenTest(d.id, e)}
                                title="Enviar teste com o template, variáveis e campo externo já configurados"
                              >
                                <TestTube className="h-3 w-3" />Testar
                              </Button>
                              <Button
                                variant="default"
                                size="sm"
                                className="h-7 px-2.5 gap-1 text-xs"
                                onClick={(e) => handleTriggerNow(d.id, e)}
                              >
                                <Play className="h-3 w-3" />Disparar
                              </Button>

                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-destructive"
                                onClick={(e) => handleCancelScheduled(d.id, e)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          ) : (
                            <>
                              <div className="text-center">
                                <div className="font-bold text-emerald-600">{deliveryRate}</div>
                                <div className="text-muted-foreground">Entrega</div>
                              </div>
                              <div className="text-center">
                                <div className="font-bold text-blue-600">{readRate}</div>
                                <div className="text-muted-foreground">Leitura</div>
                              </div>
                              <div className="flex gap-1">
                                <div className="w-2 h-8 rounded-full bg-muted overflow-hidden flex flex-col-reverse">
                                  <div className="bg-blue-500 transition-all" style={{ height: `${dispatched ? (s.read / dispatched) * 100 : 0}%` }} />
                                  <div className="bg-emerald-500 transition-all" style={{ height: `${dispatched ? (s.delivered / dispatched) * 100 : 0}%` }} />
                                  <div className="bg-amber-500 transition-all" style={{ height: `${dispatched ? (s.sent / dispatched) * 100 : 0}%` }} />
                                </div>
                              </div>
                              <Button variant="ghost" size="sm" className="h-7 px-2">
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                              {canDeleteDispatch(d) && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-destructive"
                                  title="Apagar campanha (nenhum envio realizado)"
                                  onClick={(e) => handleDeleteDispatch(d, e)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </ScrollArea>
          )}
        </CardContent>
      )}

      {/* Detail Dialog */}
      <Dialog open={!!selectedDispatch} onOpenChange={(o) => !o && setSelectedDispatch(null)}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
          {selectedDispatch && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5" />
                  Relatório: {selectedDispatch.campaign_name || selectedDispatch.template_name}
                </DialogTitle>
                {selectedDispatch.campaign_name && (
                  <div className="text-xs text-muted-foreground font-mono mt-0.5">
                    Template: {selectedDispatch.template_name}
                  </div>
                )}
              </DialogHeader>

              <div className="space-y-4">
                {/* Summary Cards */}
                {(() => {
                  const s = selectedDispatch.stats;
                  const dispatched = s?.dispatched || selectedDispatch.sent_count || 0;
                  const webhookConfirmed = (s?.sent || 0) + (s?.delivered || 0) + (s?.read || 0);
                  const readCount = s?.read || 0;
                  const notRead = dispatched - readCount;
                  const interactions = s?.interactions || 0;
                  const failedCount = s?.failed || selectedDispatch.failed_count || 0;

                  return (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <Card className="p-3 text-center">
                          <div className="text-2xl font-bold">{selectedDispatch.total_recipients}</div>
                          <div className="text-xs text-muted-foreground">Lista</div>
                        </Card>
                        <Card className="p-3 text-center">
                          <div className="text-2xl font-bold text-emerald-600">{dispatched}</div>
                          <div className="text-xs text-muted-foreground">Disparados</div>
                        </Card>
                        <Card className="p-3 text-center">
                          <div className="text-2xl font-bold text-blue-600">{readCount}</div>
                          <div className="text-xs text-muted-foreground">Lidas</div>
                        </Card>
                        <Card className="p-3 text-center">
                          <div className="text-2xl font-bold text-amber-600">{notRead > 0 ? notRead : 0}</div>
                          <div className="text-xs text-muted-foreground">Não lidas</div>
                        </Card>
                      </div>

                      <div className="grid grid-cols-4 gap-2">
                        <Card className="p-3 text-center bg-emerald-50 dark:bg-emerald-950/30">
                          <div className="text-lg font-bold text-emerald-600">
                            {calcRate((s?.delivered || 0) + readCount, dispatched)}
                          </div>
                          <div className="text-xs text-muted-foreground">Taxa de Entrega</div>
                        </Card>
                        <Card className="p-3 text-center bg-blue-50 dark:bg-blue-950/30">
                          <div className="text-lg font-bold text-blue-600">
                            {calcRate(readCount, dispatched)}
                          </div>
                          <div className="text-xs text-muted-foreground">Taxa de Leitura</div>
                        </Card>
                        <Card className="p-3 text-center bg-purple-50 dark:bg-purple-950/30">
                          <div className="text-lg font-bold text-purple-600">{interactions}</div>
                          <div className="text-xs text-muted-foreground">Interações</div>
                        </Card>
                        <Card className="p-3 text-center bg-destructive/10">
                          <div className="text-lg font-bold text-destructive">{failedCount}</div>
                          <div className="text-xs text-muted-foreground">Falhas</div>
                        </Card>
                      </div>
                    </>
                  );
                })()}

                <DispatchTrackingFunnel dispatchId={selectedDispatch.id} />

                {/* Metadata */}
                <DispatchMetadataCard
                  dispatch={selectedDispatch}
                  getAudienceLabel={getAudienceLabel}
                  onCostUpdate={(newCost) => {
                    setSelectedDispatch(prev => prev ? { ...prev, cost_per_message: newCost } as any : null);
                    setDispatches(prev => prev.map(d => d.id === selectedDispatch.id ? { ...d, cost_per_message: newCost } as any : d));
                  }}
                />

                {/* Message Preview */}
                {selectedDispatch.rendered_message && (
                  <Card className="p-3">
                    <div className="text-xs font-medium text-muted-foreground mb-1">Mensagem enviada:</div>
                    <div className="bg-[hsl(var(--muted))] rounded-lg p-3 text-sm whitespace-pre-wrap">
                      {selectedDispatch.rendered_message}
                    </div>
                  </Card>
                )}

                {/* Attribution Panel */}
                <DispatchAttributionPanel
                  dispatchId={selectedDispatch.id}
                  sentCount={selectedDispatch.sent_count || selectedDispatch.stats?.dispatched || 0}
                />

                {/* Recipients Table */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-sm font-medium">Destinatários ({recipients.length})</div>
                    {recipients.length > 0 && (
                      <div className="flex items-center gap-1">
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs gap-1" onClick={() => exportRecipients('csv')}>
                          <Download className="h-3 w-3" />CSV
                        </Button>
                        <Button variant="outline" size="sm" className="h-7 px-2 text-xs gap-1" onClick={() => exportRecipients('xls')}>
                          <FileSpreadsheet className="h-3 w-3" />XLS
                        </Button>
                      </div>
                    )}
                  </div>
                  {isLoadingDetail ? (
                    <div className="text-center py-4 text-muted-foreground text-sm">
                      <RefreshCw className="h-4 w-4 animate-spin inline mr-2" />Carregando...
                    </div>
                  ) : (
                    <ScrollArea className="h-[400px]">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Telefone</TableHead>
                            <TableHead className="text-xs">Nome</TableHead>
                            <TableHead className="text-xs">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {recipients.map((r, i) => {
                            let formattedPhone = r.phone.replace(/\D/g, '');
                            if (!formattedPhone.startsWith('55')) formattedPhone = '55' + formattedPhone;
                            const liveStatus = recipientStats[formattedPhone] || r.status;
                            return (
                              <TableRow key={i}>
                                <TableCell className="text-xs font-mono">{r.phone}</TableCell>
                                <TableCell className="text-xs">{r.recipient_name || '—'}</TableCell>
                                <TableCell>{getStatusBadge(liveStatus)}</TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </ScrollArea>
                  )}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Campos externos — preenchidos no momento do disparo (ex.: link da live) */}
      <TemplateGateConfirmDialog
        open={!!gateDispatch}
        onOpenChange={(o) => { if (!o) setGateDispatch(null); }}
        whatsappNumberId={gateDispatch?.whatsapp_number_id}
        templateName={gateDispatch?.template_name || ""}
        language={(gateDispatch as any)?.template_language}
        recipients={gateDispatch?.total_recipients || 0}
        origin={gateDispatch ? { kind: 'dispatch', id: gateDispatch.id } : null}
        confirmLabel="Disparar"
        onConfirm={async () => { if (gateDispatch) await continueTrigger(gateDispatch.id); }}
      />

      <Dialog open={!!externalDialog} onOpenChange={(o) => { if (!o && !externalSaving) { setExternalDialog(null); setExternalValues({}); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              🔗 Preencher campos do disparo
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-sm text-muted-foreground">
              Informe os valores abaixo. Eles serão inseridos na mensagem antes do envio.
            </p>
            {externalDialog?.fields.map(f => (
              <div key={f.key} className="space-y-1">
                <label className="text-xs font-medium">{f.label}</label>
                <Input
                  value={externalValues[f.key] || ''}
                  onChange={e => setExternalValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                  placeholder={f.label}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() => { setExternalDialog(null); setExternalValues({}); }}
              disabled={externalSaving}
            >
              Cancelar
            </Button>
            <Button onClick={confirmExternalTrigger} disabled={externalSaving} className="gap-1">
              {externalSaving ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              Disparar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Teste de envio — usa o template, variáveis e campo externo já salvos */}
      <Dialog open={!!testDialog} onOpenChange={(o) => { if (!o && !testSending) { setTestDialog(null); setTestExternalValues({}); setTestPhone(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TestTube className="h-5 w-5 text-primary" /> Testar disparo
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-sm text-muted-foreground">
              Envia uma mensagem de teste usando o template <span className="font-mono">{testDialog?.templateName}</span> exatamente como será disparado, incluindo os valores abaixo.
            </p>
            <div className="space-y-1">
              <label className="text-xs font-medium">Número de teste (WhatsApp)</label>
              <Input
                value={testPhone}
                onChange={e => setTestPhone(e.target.value)}
                placeholder="Ex: 33999998888"
              />
            </div>
            {testDialog?.fields.map(f => (
              <div key={f.key} className="space-y-1">
                <label className="text-xs font-medium">🔗 {f.label}</label>
                <Input
                  value={testExternalValues[f.key] || ''}
                  onChange={e => setTestExternalValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                  placeholder={f.label}
                />
              </div>
            ))}
            {testDialog && testDialog.fields.length === 0 && (
              <p className="text-xs text-muted-foreground">Este template não tem campo externo — o teste usará as variáveis já configuradas.</p>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() => { setTestDialog(null); setTestExternalValues({}); setTestPhone(""); }}
              disabled={testSending}
            >
              Cancelar
            </Button>
            <Button onClick={runTest} disabled={testSending} className="gap-1">
              {testSending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <TestTube className="h-4 w-4" />}
              Enviar teste
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>

  );
}
