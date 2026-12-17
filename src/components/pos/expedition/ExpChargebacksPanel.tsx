import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Search, ShieldAlert, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  brl, dateBr, deadlineInfo, FILTER_LABEL, listChargebacks, situationText,
  type CbFilter, type CbLinkFilter, type CbListRow, type DeadlineTone,
} from "@/lib/chargebacks";
import { ChargebackDetailDialog } from "./chargeback/ChargebackDetailDialog";

const FILTERS: CbFilter[] = ["acao", "enviada", "ganho", "perdido", "todos"];
const SITUATION_TONE: Record<string, string> = {
  acao: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40",
  enviada: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40",
  ganho: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40",
  perdido: "bg-destructive/10 text-destructive border-destructive/40",
  manual: "bg-muted text-muted-foreground border-border",
};
export const DEADLINE_TONE: Record<DeadlineTone, string> = {
  late: "text-destructive font-bold", urgent: "text-destructive font-bold", soon: "text-amber-600 dark:text-amber-400 font-bold", ok: "text-muted-foreground",
};

/** Expedição > CHARGEBACK: lista paginada no servidor (50 por página). Uma consulta ao abrir; sem polling. */
export function ExpChargebacksPanel({ storeId, onChanged }: { storeId?: string; onChanged?: () => void }) {
  const [filter, setFilter] = useState<CbFilter>("acao");
  const [link, setLink] = useState<CbLinkFilter>("todos");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<CbListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setSearch(searchInput.trim()), 400); return () => clearTimeout(t); }, [searchInput]);

  const reqId = useRef(0);
  const load = useCallback(async (silent = false) => {
    const id = ++reqId.current;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await listChargebacks({ filter, link, search, page: 0 });
      if (id !== reqId.current) return;
      setRows(res.rows); setTotal(res.total); setHasMore(res.hasMore); setPage(0);
    } catch (e: any) {
      if (id === reqId.current) setError(e?.message || "Erro ao carregar os chargebacks");
    } finally { if (id === reqId.current) setLoading(false); }
  }, [filter, link, search]);
  useEffect(() => { void load(); }, [load]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const res = await listChargebacks({ filter, link, search, page: page + 1 });
      setRows((prev) => [...prev, ...res.rows]); setHasMore(res.hasMore); setPage(page + 1);
    } catch (e: any) { setError(e?.message || "Erro ao carregar mais"); } finally { setLoadingMore(false); }
  };
  const changed = () => { void load(true); onChanged?.(); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Situação do chargeback">
          {FILTERS.map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}
              className={`rounded-full border px-3 py-1.5 text-sm font-bold transition-colors ${filter === f ? "border-transparent bg-rose-600 text-white" : "border-border bg-card text-foreground hover:bg-muted"}`}>
              {FILTER_LABEL[f]}
            </button>
          ))}
        </div>
        <Select value={link} onValueChange={(v) => setLink(v as CbLinkFilter)}>
          <SelectTrigger className="h-10 w-52" aria-label="Venda vinculada"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Com e sem venda</SelectItem>
            <SelectItem value="com">Com venda vinculada</SelectItem>
            <SelectItem value="sem">Sem venda vinculada</SelectItem>
          </SelectContent>
        </Select>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" autoComplete="off" spellCheck={false} name="chargeback-search" aria-label="Buscar chargeback por nome, telefone, CPF ou pedido"
            value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Nome, telefone, CPF ou pedido"
            className="h-10 w-72 pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden" />
          {searchInput && (
            <Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1 h-8 w-8" aria-label="Limpar busca" onClick={() => { setSearchInput(""); setSearch(""); }}>
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
        {!loading && <span className="pb-2 text-sm text-muted-foreground">{total} chargeback{total === 1 ? "" : "s"}</span>}
      </div>

      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

      {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum chargeback {filter === "todos" ? "encontrado" : `em "${FILTER_LABEL[filter]}"`}.</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const deadline = r.situation === "acao" ? deadlineInfo(r.documentation_deadline) : null;
            const linked = !!(r.pos_sale_id || r.order_id);
            return (
              <button key={r.id} type="button" onClick={() => setOpenId(r.id)}
                className="flex w-full flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <div className="min-w-0 space-y-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">
                    {r.customer_name}
                    {r.blocked && (
                      <span className="inline-flex items-center gap-1 rounded bg-destructive px-1.5 py-0.5 text-[10px] font-black uppercase text-destructive-foreground">
                        <ShieldAlert className="h-3 w-3" /> Bloqueado
                      </span>
                    )}
                  </p>
                  <p className="text-sm"><b>{brl(r.amount)}</b> · {dateBr(r.chargeback_date)} · {linked ? `Pedido ${r.source_order_name && !/^MP \d+$/.test(r.source_order_name) ? r.source_order_name : String(r.order_id || r.pos_sale_id).slice(0, 8).toUpperCase()}` : <span className="font-bold text-amber-600 dark:text-amber-400">Sem venda vinculada</span>}</p>
                  <p className="text-[11px] text-muted-foreground">
                    Caso {r.mp_case_id || "não informado"} · Pagamento {r.mp_payment_id || "—"}
                  </p>
                  {deadline && <p className={`text-xs ${DEADLINE_TONE[deadline.tone]}`}>Prazo dos documentos: {deadline.label}</p>}
                </div>
                <span className={`shrink-0 rounded-full border px-2.5 py-1 text-xs font-bold ${SITUATION_TONE[r.situation || "manual"]}`}>{situationText(r)}</span>
              </button>
            );
          })}
          {hasMore && (
            <Button variant="outline" onClick={() => void loadMore()} disabled={loadingMore} className="w-full font-bold">
              {loadingMore ? "Carregando..." : "Carregar mais"}
            </Button>
          )}
        </div>
      )}

      {openId && (
        <ChargebackDetailDialog id={openId} storeId={storeId} open onOpenChange={(o) => { if (!o) setOpenId(null); }}
          onChanged={changed} onReplaced={(newId) => setOpenId(newId)} />
      )}
    </div>
  );
}
