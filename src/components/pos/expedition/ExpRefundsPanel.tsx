import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { refundApi, type RefundListParams, type RefundListRow, type RefundFinancialTotals } from "@/lib/refunds";
import { RefundRowCard } from "@/components/refunds/RefundRowCard";
import { RefundDecisionButtons } from "@/components/refunds/RefundDecisionButtons";
import { RefundRequestDialog } from "@/components/refunds/RefundRequestDialog";
import { RefundFiscalPendingPanel } from "@/components/refunds/RefundFiscalPendingPanel";

const PAGE = 50;

function periodRange(period: string, from: string, to: string): { from?: string; to?: string } {
  const now = new Date();
  if (period === "hoje") { const d = new Date(now); d.setHours(0, 0, 0, 0); return { from: d.toISOString() }; }
  if (period === "7d") return { from: new Date(now.getTime() - 7 * 864e5).toISOString() };
  if (period === "30d") return { from: new Date(now.getTime() - 30 * 864e5).toISOString() };
  if (period === "custom") {
    return {
      from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
      to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
    };
  }
  return {};
}

/** Expedição > ESTORNOS: aguardando aprovação, em andamento e histórico (tudo paginado no servidor). */
export function ExpRefundsPanel({ refreshKey = 0, storeId }: { refreshKey?: number; storeId?: string }) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [fiscalRefresh, setFiscalRefresh] = useState(0);
  const [pending, setPending] = useState<RefundListRow[]>([]);
  const [active, setActive] = useState<RefundListRow[]>([]);
  const [history, setHistory] = useState<RefundListRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totals, setTotals] = useState<RefundFinancialTotals | null>(null);
  const money = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  const [failed, setFailed] = useState<RefundListRow[]>([]);
  const [period, setPeriod] = useState("30d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("all");
  const [showFailures,setShowFailures]=useState(true);
  const [channel, setChannel] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const searchEdited = useRef(false);
  useEffect(() => { const t = setTimeout(() => setSearch(searchInput.trim()), 400); return () => clearTimeout(t); }, [searchInput]);

  const historyParams = useCallback((p: number): RefundListParams => ({
    scope: "history", page: p, limit: PAGE,
    show_failures:showFailures,
    status: status === "all" ? undefined : (status as any),
    channel: channel === "all" ? undefined : (channel as any),
    search: search || undefined,
    ...periodRange(period, from, to),
  }), [status, channel, search, period, from, to,showFailures]);

  const reqId = useRef(0);
  const loadedOnce = useRef(false);
  const lastKey = useRef("");
  const loadAll = useCallback(async (silent = false) => {
    const id = ++reqId.current;
    if (!silent || !loadedOnce.current) setLoading(true);
    setError(null);
    try {
      const [p, a, h, f] = await Promise.all([
        refundApi.listScope({ scope: "pending", limit: PAGE }),
        refundApi.listScope({ scope: "active", limit: PAGE }),
        refundApi.listScope({ ...historyParams(0), include_totals: true }),
        refundApi.listScope({ scope: "failed", limit: PAGE }),
      ]);
      if (id !== reqId.current) return;
      if (!h.totals) throw new Error("Não foi possível calcular os totais dos estornos. Tente novamente.");
      const key = JSON.stringify([p.isAdmin, p.rows, a.rows, f.rows, h.rows, h.hasMore, h.totals]);
      loadedOnce.current = true;
      if (silent && key === lastKey.current) return;
      lastKey.current = key;
      setIsAdmin(p.isAdmin);
      setTotals(h.totals);
      setPending(p.rows); setActive(a.rows); setFailed(f.rows); setHistory(h.rows); setHasMore(h.hasMore); setPage(0);
    } catch (e: any) {
      if (id === reqId.current) setError(e?.message || "Erro ao carregar estornos");
      if (id === reqId.current) setTotals(null);
    } finally { if (id === reqId.current) setLoading(false); }
  }, [historyParams]);

  useEffect(() => { void loadAll(); }, [loadAll]);
  // Atualizações em tempo real recarregam em silêncio (sem spinner/piscar).
  useEffect(() => { if (refreshKey > 0) void loadAll(true); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const h = await refundApi.listScope(historyParams(page + 1));
      setHistory((prev) => [...prev, ...h.rows]); setHasMore(h.hasMore); setPage(page + 1);
    } finally { setLoadingMore(false); }
  };

  const reload = () => { setFiscalRefresh(value => value + 1); void loadAll(); };

  return (
    <div className="space-y-6">
      <div className="flex justify-end"><RefundRequestDialog onDone={reload} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <section aria-label="Total de estornos em aberto" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <h3 className="text-sm font-bold text-pos-text">Total em aberto a realizar</h3>
          <p className="mt-1 text-2xl font-black text-destructive">{loading ? "Calculando…" : totals ? money(totals.open_amount) : "Indisponível"}</p>
          <p className="mt-1 text-xs text-muted-foreground">{totals && !loading ? `${totals.open_count} estorno(s). ` : ""}Todos os períodos e canais: aprovação, andamento e falhas ainda não refeitas. Recusados não entram.</p>
        </section>
        <section aria-label="Total de estornos realizados" className="rounded-lg border bg-card p-4">
          <h3 className="text-sm font-bold text-pos-text">Total realizado no período</h3>
          <p className="mt-1 text-2xl font-black text-pos-text">{loading ? "Calculando…" : totals ? money(totals.completed_amount) : "Indisponível"}</p>
          <p className="mt-1 text-xs text-muted-foreground">{totals && !loading ? `${totals.completed_count} estorno(s). ` : ""}Concluídos e manuais, pela data de realização. Segue o período e o canal do Histórico, sem limitar à página, busca ou status.</p>
        </section>
      </div>
      <section>
        <h3 className="mb-2 text-lg font-black uppercase text-pos-text">Aguardando aprovação ({pending.length})</h3>
        {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum estorno aguardando aprovação.</p>
        ) : (
          <div className="space-y-2">
            {pending.map((r) => (
              <RefundRowCard key={r.id} storeId={storeId} r={r} actions={isAdmin ? <RefundDecisionButtons refundId={r.id} row={r} onDone={reload} /> : null} />
            ))}
          </div>
        )}
      </section>

      <RefundFiscalPendingPanel refreshKey={refreshKey + fiscalRefresh} />
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}<Button variant="outline" className="ml-3" onClick={reload}>Tentar novamente</Button></div>}

      {failed.length > 0 && (
        <section>
          <h3 className="mb-2 text-lg font-black uppercase text-destructive">Deu erro — refazer o estorno ({failed.length})</h3>
          <div className="space-y-2">{failed.map((r) => <RefundRowCard key={r.id} storeId={storeId} r={r} />)}</div>
        </section>
      )}

      <section>
        <h3 className="mb-2 text-lg font-black uppercase text-pos-text">Em andamento ({active.length})</h3>
        {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : active.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum estorno em andamento.</p>
        ) : (
          <div className="space-y-2">{active.map((r) => <RefundRowCard key={r.id} storeId={storeId} r={r} />)}</div>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-lg font-black uppercase text-pos-text">Histórico</h3>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showFailures} onChange={e=>setShowFailures(e.target.checked)}/>Mostrar falhas</label>
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger aria-label="Período dos estornos" className="h-10 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="hoje">Hoje</SelectItem>
              <SelectItem value="7d">7 dias</SelectItem>
              <SelectItem value="30d">30 dias</SelectItem>
              <SelectItem value="all">Todo o período</SelectItem>
              <SelectItem value="custom">Personalizado</SelectItem>
            </SelectContent>
          </Select>
          {period === "custom" && (
            <>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 w-40" />
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 w-40" />
            </>
          )}
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-10 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os status</SelectItem>
              <SelectItem value="concluido">Concluído</SelectItem>
              <SelectItem value="concluido_manual">Manual</SelectItem>
              <SelectItem value="recusado">Recusado</SelectItem>
              <SelectItem value="falhou">Falhou</SelectItem>
            </SelectContent>
          </Select>
          <Select value={channel} onValueChange={setChannel}>
            <SelectTrigger className="h-10 w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Live e PDV</SelectItem>
              <SelectItem value="live">Live</SelectItem>
              <SelectItem value="pdv">PDV</SelectItem>
            </SelectContent>
          </Select>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search" autoComplete="off" autoCorrect="off" spellCheck={false}
              name="refund-history-search" id="refund-history-search"
              aria-label="Buscar estornos por nome, telefone ou CPF"
              value={searchInput}
              onKeyDown={(e) => { searchEdited.current = e.key.length === 1 || ["Backspace", "Delete"].includes(e.key); }}
              onPaste={() => { searchEdited.current = true; }}
              onCompositionStart={() => { searchEdited.current = true; }}
              onChange={(e) => {
                if (!searchEdited.current) { e.target.value = searchInput; return; }
                setSearchInput(e.target.value);
              }}
              placeholder="Nome, telefone ou CPF" className="h-10 w-64 pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
            />
            {searchInput && <Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1 h-8 w-8" aria-label="Limpar busca de estornos" onClick={() => { searchEdited.current = false; setSearchInput(""); setSearch(""); }}><X className="h-4 w-4" /></Button>}
          </div>
        </div>
        {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum estorno encontrado.</p>
        ) : (
          <div className="space-y-2">
            {history.map((r) => <RefundRowCard key={r.id} storeId={storeId} r={r} onChanged={reload} />)}
            {hasMore && (
              <Button variant="outline" onClick={() => void loadMore()} disabled={loadingMore} className="w-full font-bold">
                {loadingMore ? "Carregando..." : "Carregar mais"}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
