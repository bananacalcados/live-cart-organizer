// Fase 7 — Busca/consulta de trocas e devoluções
// Tela de listagem/pesquisa com filtros: código de devolução, cliente,
// nº do pedido, loja, status, motivo e código de postagem reversa.
import { useState, useEffect, useCallback } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Loader2, Search, RefreshCw, X, Package, Truck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { cn } from "@/lib/utils";
import type { Database } from "@/integrations/supabase/types";
import { ExchangeNfeActions } from "./ExchangeNfeActions";
import { ExchangeDispatchDialog } from "./ExchangeDispatchDialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { markExchangesDispatched } from "@/lib/pos/markExchangeDispatched";
import {
  EXCHANGE_LIST_PAGE_SIZE, FINALIZE_SEARCH_CAP, buildClientLookup, buildOrderLookup, buildDirectPattern, buildIdsOr,
} from "@/lib/pos/finalizeExchangeSearch";

type TdEvent = Database["public"]["Tables"]["trocas_devolucoes"]["Row"];
type TdStatus = Database["public"]["Enums"]["td_status"];
type TdMotivo = Database["public"]["Enums"]["td_motivo"];

const STORE_NAMES: Record<string, string> = {
  "4ade7b44-5043-4ab1-a124-7a6ab5468e29": "Loja Centro",
  "1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2": "Loja Perola",
  "2bd2c08d-321c-47ee-98a9-e27e936818ab": "Site (Online)",
};

const STATUS_LABELS: Record<TdStatus, string> = {
  iniciada: "Iniciada",
  aguardando_retorno: "Aguardando Retorno",
  recebido_conferencia: "Recebido / Conferência",
  aguardando_envio: "Aguardando Envio",
  concluida: "Concluída",
  cancelada: "Cancelada",
};

const STATUS_COLORS: Record<TdStatus, string> = {
  iniciada: "bg-yellow-500/15 text-yellow-300 border-yellow-500/40",
  aguardando_retorno: "bg-blue-500/15 text-blue-300 border-blue-500/40",
  recebido_conferencia: "bg-purple-500/15 text-purple-300 border-purple-500/40",
  aguardando_envio: "bg-cyan-500/15 text-cyan-300 border-cyan-500/40",
  concluida: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  cancelada: "bg-red-500/15 text-red-300 border-red-500/40",
};

const MOTIVO_LABELS: Record<TdMotivo, string> = {
  defeito_avaria: "Defeito / Avaria",
  tamanho: "Tamanho",
  arrependimento: "Arrependimento",
  erro_expedicao: "Erro de Expedição",
  outro: "Outro",
};

interface EventRow extends TdEvent {
  customer_name?: string | null;
  order_label?: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ExchangeSearchList({ open, onClose }: Props) {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(false);

  // filtros
  const [codigo, setCodigo] = useState("");
  const [cliente, setCliente] = useState("");
  const [pedido, setPedido] = useState("");
  const [postagem, setPostagem] = useState("");
  const [loja, setLoja] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [motivo, setMotivo] = useState<string>("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [dispatchEv, setDispatchEv] = useState<EventRow | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);

  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  // termos digitados com atraso (~300 ms) para não consultar a cada tecla
  const [dq, setDq] = useState({ codigo: "", cliente: "", pedido: "", postagem: "" });
  useEffect(() => {
    const t = setTimeout(() => setDq({ codigo, cliente, pedido, postagem }), 300);
    return () => clearTimeout(t);
  }, [codigo, cliente, pedido, postagem]);

  /** Busca no servidor entre TODAS as trocas (sem corte por "mais recentes"). */
  const fetchPage = useCallback(async (offset: number): Promise<{ rows: EventRow[]; count: number }> => {
    let query = supabase
      .from("trocas_devolucoes")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(offset, offset + EXCHANGE_LIST_PAGE_SIZE - 1);

    if (loja !== "all") query = query.eq("loja_origem_id", loja);
    if (status !== "all") query = query.eq("status", status as TdStatus);
    if (motivo !== "all") query = query.eq("motivo", motivo as TdMotivo);
    const codP = buildDirectPattern(dq.codigo);
    if (codP) query = query.ilike("codigo_devolucao", codP);
    const postP = buildDirectPattern(dq.postagem);
    if (postP) query = query.ilike("codigo_postagem_reversa", postP);

    const client = buildClientLookup(dq.cliente);
    if (client) {
      const [sales, custs] = await Promise.all([
        supabase.from("pos_sales").select("id").or(client.saleOr).limit(FINALIZE_SEARCH_CAP),
        supabase.from("pos_customers").select("id").or(client.customerOr).limit(FINALIZE_SEARCH_CAP),
      ]);
      if (sales.error) throw sales.error;
      if (custs.error) throw custs.error;
      const idsOr = buildIdsOr((sales.data || []).map((r: any) => r.id), (custs.data || []).map((r: any) => r.id));
      if (!idsOr) return { rows: [], count: 0 };
      query = query.or(idsOr);
    }
    const orderOr = buildOrderLookup(dq.pedido);
    if (orderOr) {
      const { data: os, error: oe } = await supabase.from("pos_sales").select("id").or(orderOr).limit(FINALIZE_SEARCH_CAP);
      if (oe) throw oe;
      const ids = (os || []).map((r: any) => r.id);
      if (!ids.length) return { rows: [], count: 0 };
      query = query.in("pedido_original_id", ids);
    }

    const { data, error, count } = await query;
    if (error) throw error;
    const rows = (data || []) as EventRow[];

    // enriquece com nome do cliente / nº do pedido (só a página carregada)
    const saleIds = [...new Set(rows.map((r) => r.pedido_original_id).filter(Boolean))] as string[];
    if (saleIds.length > 0) {
      const { data: sales } = await supabase
        .from("pos_sales")
        .select("id, customer_name, external_order_id, notes")
        .in("id", saleIds);
      const map = new Map<string, { name: string | null; label: string | null }>();
      for (const s of sales || []) {
        const m = ((s as any).notes || "").match(/#\s*(\d+)/);
        const label = m ? `#${m[1]}` : (s as any).external_order_id ? `#${(s as any).external_order_id}` : null;
        map.set((s as any).id, { name: (s as any).customer_name || null, label });
      }
      for (const r of rows) {
        const info = r.pedido_original_id ? map.get(r.pedido_original_id) : undefined;
        r.customer_name = info?.name || null;
        r.order_label = info?.label || null;
      }
    }
    return { rows, count: count ?? rows.length };
  }, [loja, status, motivo, dq]);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    try {
      const { rows, count } = await fetchPage(0);
      setEvents(rows);
      setTotal(count);
      setSelectedIds(new Set());
    } catch (e) {
      console.error("[ExchangeSearchList] loadEvents", e);
      toast.error("Erro ao carregar trocas/devoluções");
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const { rows, count } = await fetchPage(events.length);
      setEvents((prev) => [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))]);
      setTotal(count);
    } catch (e) {
      console.error("[ExchangeSearchList] loadMore", e);
      toast.error("Erro ao carregar mais trocas/devoluções");
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (open) {
      setCodigo(""); setCliente(""); setPedido(""); setPostagem("");
      setLoja("all"); setStatus("all"); setMotivo("all");
    }
  }, [open]);

  useEffect(() => {
    if (open) loadEvents();
  }, [open, loadEvents]);

  const filtered = events;

  const pendingVisible = filtered.filter((e) => e.status === "aguardando_envio");
  const toggleSel = (id: string) => setSelectedIds((prev) => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });
  const runBulk = async () => {
    setBulkSaving(true);
    try {
      const n = await markExchangesDispatched([...selectedIds]);
      toast.success(`${n} troca(s) marcada(s) como despachada(s).`);
      setBulkConfirm(false);
      await loadEvents();
    } catch (e: any) {
      toast.error(e?.message || "Falha ao marcar em lote");
    } finally { setBulkSaving(false); }
  };

  const hasActiveFilters =
    codigo || cliente || pedido || postagem ||
    loja !== "all" || status !== "all" || motivo !== "all";

  const clearFilters = () => {
    setCodigo(""); setCliente(""); setPedido(""); setPostagem("");
    setLoja("all"); setStatus("all"); setMotivo("all");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="bg-pos-black border-purple-500/40 max-w-5xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-pos-white text-xl flex items-center gap-2">
            <Search className="h-5 w-5" /> Consultar Trocas / Devoluções
          </DialogTitle>
        </DialogHeader>

        {/* Filtros */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <Input
            placeholder="Código (TD-...)"
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadEvents()}
            className="bg-pos-black border-pos-white/20 text-pos-white text-sm"
          />
          <Input
            placeholder="Cliente ou telefone"
            value={cliente}
            onChange={(e) => setCliente(e.target.value)}
            className="bg-pos-black border-pos-white/20 text-pos-white text-sm"
          />
          <Input
            placeholder="Nº do pedido"
            value={pedido}
            onChange={(e) => setPedido(e.target.value)}
            className="bg-pos-black border-pos-white/20 text-pos-white text-sm"
          />
          <Input
            placeholder="Postagem reversa"
            value={postagem}
            onChange={(e) => setPostagem(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadEvents()}
            className="bg-pos-black border-pos-white/20 text-pos-white text-sm"
          />

          <Select value={loja} onValueChange={setLoja}>
            <SelectTrigger className="bg-pos-black border-pos-white/20 text-pos-white text-sm">
              <SelectValue placeholder="Loja" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as lojas</SelectItem>
              {Object.entries(STORE_NAMES).map(([id, name]) => (
                <SelectItem key={id} value={id}>{name}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="bg-pos-black border-pos-white/20 text-pos-white text-sm">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os status</SelectItem>
              {(Object.keys(STATUS_LABELS) as TdStatus[]).map((s) => (
                <SelectItem key={s} value={s}>{STATUS_LABELS[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={motivo} onValueChange={setMotivo}>
            <SelectTrigger className="bg-pos-black border-pos-white/20 text-pos-white text-sm">
              <SelectValue placeholder="Motivo" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os motivos</SelectItem>
              {(Object.keys(MOTIVO_LABELS) as TdMotivo[]).map((m) => (
                <SelectItem key={m} value={m}>{MOTIVO_LABELS[m]}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="flex gap-2">
            <Button
              onClick={loadEvents}
              className="flex-1 bg-purple-600 hover:bg-purple-700 text-white"
              disabled={loading}
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
            {hasActiveFilters && (
              <Button variant="outline" onClick={clearFilters} className="border-pos-white/20 text-pos-white">
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-pos-white/50">
          <span>Mostrando {events.length} de {total}</span>
          {pendingVisible.length > 0 && (
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 cursor-pointer">
                <Checkbox
                  checked={pendingVisible.every((e) => selectedIds.has(e.id))}
                  onCheckedChange={(c) => setSelectedIds(c ? new Set(pendingVisible.map((e) => e.id)) : new Set())}
                />
                Selecionar "Aguardando Envio"
              </label>
              <Button size="sm" disabled={selectedIds.size === 0} onClick={() => setBulkConfirm(true)}
                className="h-7 bg-cyan-600 hover:bg-cyan-700 text-white text-xs">
                <Truck className="h-3 w-3 mr-1" /> Marcar selecionadas como despachadas ({selectedIds.size})
              </Button>
            </div>
          )}
        </div>

        {/* Lista */}
        <ScrollArea className="flex-1 -mx-2 px-2">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-pos-white/60">
              <Loader2 className="h-6 w-6 animate-spin mr-2" /> Carregando...
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-16 text-pos-white/50">
              Nenhuma troca/devolução encontrada.
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((e) => (
                <div
                  key={e.id}
                  className="rounded-xl border border-pos-white/10 bg-pos-white/5 p-3 flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      {e.status === "aguardando_envio" && (
                        <Checkbox checked={selectedIds.has(e.id)} onCheckedChange={() => toggleSel(e.id)} />
                      )}
                      <span className="font-mono font-bold text-pos-white text-sm">
                        {e.codigo_devolucao || "—"}
                      </span>
                      <Badge variant="outline" className="text-[10px] border-pos-white/20 text-pos-white/80">
                        {e.tipo === "troca" ? "Troca" : "Devolução"}
                      </Badge>
                      <Badge className={cn("text-[10px] border", STATUS_COLORS[e.status])}>
                        {STATUS_LABELS[e.status]}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] border-pos-white/20 text-pos-white/70">
                        {MOTIVO_LABELS[e.motivo]}
                      </Badge>
                    </div>
                    <span className="text-[11px] text-pos-white/50 whitespace-nowrap">
                      {format(new Date(e.created_at), "dd/MM/yyyy HH:mm", { locale: ptBR })}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs text-pos-white/70">
                    <div>
                      <span className="text-pos-white/40">Cliente:</span>{" "}
                      {e.customer_name || "—"}
                    </div>
                    <div>
                      <span className="text-pos-white/40">Pedido:</span>{" "}
                      {e.order_label || "—"}
                    </div>
                    <div>
                      <span className="text-pos-white/40">Loja:</span>{" "}
                      {e.loja_origem_id ? (STORE_NAMES[e.loja_origem_id] || "—") : "—"}
                    </div>
                    <div className="flex items-center gap-1">
                      <Truck className="h-3 w-3 text-pos-white/40" />
                      {e.codigo_postagem_reversa || "—"}
                    </div>
                  </div>

                  {(e.diferenca !== 0 || e.origem_canal === "site") && (
                    <div className="flex items-center gap-3 text-[11px] text-pos-white/50 flex-wrap">
                      <span className="flex items-center gap-1">
                        <Package className="h-3 w-3" />
                        {e.origem_canal === "site" ? "Canal: Site" : "Canal: Física"}
                      </span>
                      {e.diferenca !== 0 && (
                        <span>
                          Diferença:{" "}
                          <span className={e.diferenca > 0 ? "text-emerald-400" : "text-orange-400"}>
                            {new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(e.diferenca)}
                          </span>
                        </span>
                      )}
                    </div>
                  )}
                  {e.status === "aguardando_envio" && (
                    <div>
                      <Button size="sm" variant="outline" onClick={() => setDispatchEv(e)}
                        className="h-7 text-xs border-cyan-500/40 text-cyan-300">
                        <Truck className="h-3 w-3 mr-1" /> Marcar como despachada
                      </Button>
                    </div>
                  )}
                  <ExchangeNfeActions ev={e} />
                </div>
              ))}
            </div>
          )}
          {!loading && events.length < total && (
            <div className="flex justify-center py-3">
              <Button variant="outline" onClick={loadMore} disabled={loadingMore}
                className="border-pos-white/20 text-pos-white">
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Carregar mais
              </Button>
            </div>
          )}
        </ScrollArea>
        <ExchangeDispatchDialog ev={dispatchEv} onClose={() => setDispatchEv(null)}
          onDone={() => { setDispatchEv(null); loadEvents(); }} />
        <AlertDialog open={bulkConfirm} onOpenChange={setBulkConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Marcar {selectedIds.size} troca(s) como despachada(s)?</AlertDialogTitle>
              <AlertDialogDescription>
                Elas passam para "Concluída", sem rastreio e sem aviso à cliente. Não gera nota nem mexe no estoque.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={bulkSaving}>Cancelar</AlertDialogCancel>
              <AlertDialogAction disabled={bulkSaving} onClick={(ev) => { ev.preventDefault(); runBulk(); }}>
                {bulkSaving ? "Marcando..." : `Confirmar (${selectedIds.size})`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
