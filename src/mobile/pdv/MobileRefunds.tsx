import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RefundRowCard } from "@/components/refunds/RefundRowCard";
import { RefundRequestDialog } from "@/components/refunds/RefundRequestDialog";
import { RefundDecisionButtons } from "@/components/refunds/RefundDecisionButtons";
import { RefundFiscalPendingPanel } from "@/components/refunds/RefundFiscalPendingPanel";
import { refundApi, type RefundListParams } from "@/lib/refunds";
import { supabase } from "@/integrations/supabase/client";
import "./refunds.css";

const EMPTY_FILTERS = {};
function useRefundScope(scope: RefundListParams["scope"], filters: Omit<RefundListParams, "scope"> = EMPTY_FILTERS) {
  return useInfiniteQuery({
    queryKey: ["mobile-refunds", scope, filters], initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const { include_totals, ...filtersWithoutTotals } = filters;
      return refundApi.listScope({
        ...filtersWithoutTotals,
        scope,
        page: pageParam,
        limit: 50,
        ...(pageParam === 0 && include_totals ? { include_totals: true } : {}),
      });
    },
    getNextPageParam: (last, pages) => last.hasMore ? pages.length : undefined,
    retry: false,
  });
}
type ScopeQuery = ReturnType<typeof useRefundScope>;

function RefundSection({ title, query, storeId, onChanged, decisions = false }: {
  title: string; query: ScopeQuery; storeId: string; onChanged: () => void; decisions?: boolean;
}) {
  const rows = query.data?.pages.flatMap(page => page.rows) || [];
  const isAdmin = query.data?.pages[0]?.isAdmin === true;
  return <section className="space-y-3">
    <h2 className="text-lg font-bold">{title}</h2>
    {query.isPending && <Loader2 aria-label="Carregando estornos" className="h-6 w-6 animate-spin" />}
    {query.isError && <div role="alert" className="space-y-2 text-sm text-destructive"><p>{query.error instanceof Error ? query.error.message : "Não consegui carregar os estornos."}</p><Button variant="outline" className="h-12 w-full" onClick={() => void query.refetch()}>Tentar novamente</Button></div>}
    {!query.isPending && !query.isError && !rows.length && <p className="text-sm text-muted-foreground">Nenhum estorno encontrado.</p>}
    {rows.map(row => <RefundRowCard key={row.id} r={row} storeId={storeId} onChanged={onChanged}
      actions={decisions && isAdmin ? <RefundDecisionButtons mobile refundId={row.id} row={row} onDone={onChanged} /> : null} />)}
    {query.hasNextPage && <Button variant="outline" className="h-12 w-full" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Carregando…" : "Carregar mais"}</Button>}
  </section>;
}

export function MobileRefunds({ storeId }: { storeId: string }) {
  const client = useQueryClient();
  const [fiscalRefresh, setFiscalRefresh] = useState(0);
  const [period, setPeriod] = useState("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("all");
  const [channel, setChannel] = useState("all");
  const [showFailures, setShowFailures] = useState(true);
  const [input, setInput] = useState("");
  const searchEdited = useRef(false);
  const [search, setSearch] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSearch(input.trim()), 400); return () => clearTimeout(timer); }, [input]);
  const historyFilters = useMemo<Omit<RefundListParams, "scope">>(() => {
    const now = new Date();
    let start: string | undefined;
    let end: string | undefined;
    if (period === "hoje") { now.setHours(0, 0, 0, 0); start = now.toISOString(); }
    if (period === "7d" || period === "30d") start = new Date(now.getTime() - (period === "7d" ? 7 : 30) * 864e5).toISOString();
    if (period === "custom") {
      start = from ? new Date(`${from}T00:00:00`).toISOString() : undefined;
      end = to ? new Date(`${to}T23:59:59`).toISOString() : undefined;
    }
    return { include_totals: true, from: start, to: end, status: status === "all" ? undefined : status as RefundListParams["status"], channel: channel === "all" ? undefined : channel as RefundListParams["channel"], search: search || undefined, show_failures: showFailures };
  }, [period, from, to, status, channel, search, showFailures]);
  const pending = useRefundScope("pending");
  const active = useRefundScope("active");
  const failed = useRefundScope("failed");
  const history = useRefundScope("history", historyFilters);
  const totals = history.data?.pages[0]?.totals;
  const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const refresh = () => { void client.invalidateQueries({ queryKey: ["mobile-refunds"] }); setFiscalRefresh(value => value + 1); };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    let lastRefresh = 0;
    const schedule = () => {
      dirty = true;
      if (document.hidden || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (document.hidden) return;
        dirty = false; lastRefresh = Date.now();
        void client.invalidateQueries({ queryKey: ["mobile-refunds"] });
        setFiscalRefresh(value => value + 1);
      }, Math.max(1500, 30_000 - (Date.now() - lastRefresh)));
    };
    const visible = () => { if (!document.hidden && dirty) schedule(); };
    const connection = supabase.channel("mobile-expedition-refunds")
      .on("postgres_changes", { event: "*", schema: "public", table: "gateway_refunds" }, schedule).subscribe();
    document.addEventListener("visibilitychange", visible);
    return () => { if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", visible); void supabase.removeChannel(connection); };
  }, [client]);
  return <div className="mobile-refunds space-y-6">
    <div className="flex items-center gap-2"><div className="min-w-0 flex-1"><RefundRequestDialog mobile onDone={refresh} /></div><Button variant="outline" size="icon" className="h-12 w-12 shrink-0" aria-label="Atualizar estornos" onClick={refresh}><RefreshCw className="h-5 w-5" /></Button></div>
    <div className="grid gap-3" aria-label="Resumo dos estornos">
      <section aria-label="Total aguardando aprovação" className="rounded-xl border border-primary/40 bg-primary/10 p-4">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-sm font-bold">Aguardando aprovação</h2>
          {totals && !history.isPending && <span className="rounded-full bg-primary/15 px-2 py-1 text-xs font-bold text-primary">{totals.pending_count} estorno(s)</span>}
        </div>
        <p className="mt-2 text-3xl font-black">{history.isPending ? "Calculando…" : totals ? money(totals.pending_amount) : "Indisponível"}</p>
        <p className="mt-1 text-xs text-muted-foreground">Valor total dos pedidos que ainda precisam de aprovação.</p>
      </section>
      <section aria-label="Total de estornos realizados no período" className="rounded-xl border bg-card p-4">
        <h2 className="text-sm font-bold">Realizados no período</h2>
        <p className="mt-2 text-2xl font-black">{history.isPending ? "Calculando…" : totals ? money(totals.completed_amount) : "Indisponível"}</p>
        <p className="mt-1 text-xs text-muted-foreground">{totals && !history.isPending ? `${totals.completed_count} estorno(s). ` : ""}Segue o filtro de tempo do histórico.</p>
      </section>
    </div>
    <RefundSection title="Aguardando aprovação" query={pending} storeId={storeId} decisions onChanged={refresh} />
    <RefundFiscalPendingPanel refreshKey={fiscalRefresh} />
    <RefundSection title="Deu erro — refazer o estorno" query={failed} storeId={storeId} onChanged={refresh} />
    <RefundSection title="Em andamento" query={active} storeId={storeId} onChanged={refresh} />
    <section className="space-y-3" aria-label="Filtros do histórico">
      <h2 className="text-lg font-bold">Histórico</h2>
      <label className="flex min-h-12 items-center gap-3 text-sm"><Checkbox checked={showFailures} onCheckedChange={value => setShowFailures(value === true)} />Mostrar falhas</label>
      <Select value={period} onValueChange={setPeriod}><SelectTrigger aria-label="Período dos estornos" className="h-12"><SelectValue /></SelectTrigger><SelectContent>{[["hoje", "Hoje"], ["7d", "7 dias"], ["30d", "30 dias"], ["all", "Todo o período"], ["custom", "Personalizado"]].map(([v, label]) => <SelectItem key={v} value={v} className="min-h-11">{label}</SelectItem>)}</SelectContent></Select>
      {period === "custom" && <div className="grid grid-cols-2 gap-2"><label className="min-w-0 text-sm">De<Input className="h-12" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label className="min-w-0 text-sm">Até<Input className="h-12" type="date" value={to} onChange={e => setTo(e.target.value)} /></label></div>}
      <Select value={status} onValueChange={setStatus}><SelectTrigger aria-label="Status dos estornos" className="h-12"><SelectValue /></SelectTrigger><SelectContent>{[["all", "Todos os status"], ["concluido", "Concluído"], ["concluido_manual", "Manual"], ["recusado", "Recusado"], ["falhou", "Falhou"]].map(([v, label]) => <SelectItem key={v} value={v} className="min-h-11">{label}</SelectItem>)}</SelectContent></Select>
      <Select value={channel} onValueChange={setChannel}><SelectTrigger aria-label="Origem dos estornos" className="h-12"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all" className="min-h-11">Live e PDV</SelectItem><SelectItem value="live" className="min-h-11">Live</SelectItem><SelectItem value="pdv" className="min-h-11">PDV</SelectItem></SelectContent></Select>
      <div className="relative"><Search className="absolute left-3 top-4 h-4 w-4 text-muted-foreground" /><Input type="search" aria-label="Buscar estornos por nome, telefone ou CPF" autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="Nome, telefone ou CPF" className="h-12 pl-9 pr-12" value={input} onKeyDown={e => { searchEdited.current = e.key.length === 1 || ["Backspace", "Delete"].includes(e.key); }} onPaste={() => { searchEdited.current = true; }} onCompositionStart={() => { searchEdited.current = true; }} onChange={e => { if (searchEdited.current) setInput(e.target.value); else e.target.value = input; }} />{input && <Button variant="ghost" size="icon" className="absolute right-0 top-0 h-12 w-12" aria-label="Limpar busca de estornos" onClick={() => { searchEdited.current = false; setInput(""); setSearch(""); }}><X className="h-4 w-4" /></Button>}</div>
    </section>
    <RefundSection title="Resultados do histórico" query={history} storeId={storeId} onChanged={refresh} />
  </div>;
}