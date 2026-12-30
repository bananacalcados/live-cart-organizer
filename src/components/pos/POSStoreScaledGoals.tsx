import { useCallback, useEffect, useMemo, useState } from "react";
import { format, startOfDay, endOfDay, startOfMonth, endOfMonth } from "date-fns";
import { Loader2, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ScaledGoalTiers } from "./ScaledGoalTiers";
import { PayrollLiveEventsDialog, type LiveEventInfo } from "./PayrollLiveEventsDialog";
import { countBusinessDays, getBrazilianHolidays } from "@/lib/businessDays";
import { CHANNEL_KEYS, CHANNEL_LABELS, type ChannelKey } from "@/lib/pos/payroll";
import {
  GOALS_LOAD_ERROR, fetchRevenueLog, loadStorePayroll, personGoalView, personIdsOfStore, revenueLogImpact,
  type RevenueLogRow, type StorePayrollData,
} from "@/lib/pos/storePayroll";

const BRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type FilterMode = "day" | "month" | "period";
type LogState = { loading: boolean; error: boolean; rows: RevenueLogRow[] };

interface Props {
  storeId: string;
  periodStart: Date;
  periodEnd: Date;
  periodLabel: string;
}

/**
 * Espelho do painel de METAS ESCALONADAS da aba FOLHA, dentro do dashboard de
 * cada loja, mostrando apenas as vendedoras que pertencem àquela loja.
 * Reutiliza o mesmo cálculo (computePayroll via loadStorePayroll) — não cria lógica nova.
 *
 * Possui filtro próprio (Dia / Mês / Período) para não precisar mexer nas datas
 * de todo o dashboard. No modo DIA, a meta é a meta do mês dividida pelos dias
 * úteis (seg-sáb, sem feriados) do mês de referência.
 */
export function POSStoreScaledGoals({ storeId, periodStart, periodEnd, periodLabel }: Props) {
  const [mode, setMode] = useState<FilterMode>("period");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [data, setData] = useState<StorePayrollData | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [eventInfo, setEventInfo] = useState<Record<string, LiveEventInfo>>({});
  const [liveDialogPerson, setLiveDialogPerson] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, LogState>>({});

  // Faixa efetiva de acordo com o filtro interno do painel.
  const { effStart, effEnd, effLabel } = useMemo(() => {
    const now = new Date();
    if (mode === "day") {
      return { effStart: startOfDay(now), effEnd: endOfDay(now), effLabel: "Hoje" };
    }
    if (mode === "month") {
      return {
        effStart: startOfMonth(now),
        effEnd: endOfMonth(now),
        effLabel: format(now, "MM/yyyy"),
      };
    }
    return { effStart: periodStart, effEnd: periodEnd, effLabel: periodLabel };
  }, [mode, periodStart, periodEnd, periodLabel]);

  // Datas chegam recriadas a cada render do dashboard: o efeito depende só do instante.
  const startMs = effStart.getTime();
  const endMs = effEnd.getTime();

  // Dias úteis do mês de referência (para calcular a meta diária no modo DIA).
  const businessDaysInMonth = useMemo(() => {
    const ref = new Date(startMs);
    const first = startOfMonth(ref);
    const last = endOfMonth(ref);
    return countBusinessDays(first, last, getBrazilianHolidays(ref.getFullYear())) || 1;
  }, [startMs]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    setLogs({});
    try {
      const next = await loadStorePayroll(new Date(startMs), new Date(endMs));
      setData(next);
      const eventIds = Array.from(new Set(next.sales.map((r: any) => r.event_id).filter(Boolean)));
      if (eventIds.length > 0) {
        const { data: evs } = await supabase.from("events").select("id, name, start_date").in("id", eventIds as string[]);
        const map: Record<string, LiveEventInfo> = {};
        for (const ev of evs || []) map[(ev as any).id] = { name: (ev as any).name, date: (ev as any).start_date };
        setEventInfo(map);
      } else {
        setEventInfo({});
      }
    } catch (e) {
      // Falha de leitura nunca vira faturamento zerado: some com os números e pede nova tentativa.
      console.error("[POSStoreScaledGoals] load", e);
      setData(null);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [startMs, endMs]);

  useEffect(() => { load(); }, [load]);

  // Pessoas que possuem algum registro de vendedora nesta loja, já ajustadas ao
  // filtro interno: no modo DIA a meta (e degraus) usam a meta diária.
  const storePeople = useMemo(() => {
    if (!data) return [];
    const personIds = personIdsOfStore(data, storeId);
    return data.result.people
      .filter((p) => personIds.has(p.personId) && p.goal > 0)
      .map((p) => personGoalView(p, { daily: mode === "day", businessDaysInMonth, scale: data.scale, fixedTiers: data.fixedTiers }));
  }, [data, storeId, mode, businessDaysInMonth]);

  const sellerIdsOf = useCallback((personId: string) =>
    (data?.peopleSellers || []).filter((ps) => ps.person_id === personId).map((ps) => ps.seller_id), [data]);

  // "O que mudou no faturamento": uma leitura por vendedora, só quando ela é expandida.
  const loadLog = useCallback(async (personId: string) => {
    if (!data) return;
    setLogs((prev) => ({ ...prev, [personId]: { loading: true, error: false, rows: [] } }));
    try {
      const rows = await fetchRevenueLog({
        storeIds: data.stores.map((s) => s.id),
        sellerIds: sellerIdsOf(personId),
        startIso: new Date(startMs).toISOString(),
        endIso: new Date(endMs).toISOString(),
      });
      setLogs((prev) => ({ ...prev, [personId]: { loading: false, error: false, rows } }));
    } catch (e) {
      console.error("[POSStoreScaledGoals] log", e);
      setLogs((prev) => ({ ...prev, [personId]: { loading: false, error: true, rows: [] } }));
    }
  }, [data, sellerIdsOf, startMs, endMs]);

  const toggleExpanded = (id: string) => {
    if (!expanded.has(id) && !logs[id]) loadLog(id);
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const filterBtn = (m: FilterMode, label: string) => (
    <button
      key={m}
      onClick={() => setMode(m)}
      className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${
        mode === m ? "bg-orange-500 text-white" : "bg-black/[0.05] text-black/50 hover:bg-black/10"
      }`}
    >
      {label}
    </button>
  );

  const metaLabel = mode === "day" ? "Meta do dia" : "Meta 100%";

  return (
    <div className="space-y-2">
      {/* Filtro interno do painel */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          {filterBtn("day", "Dia")}
          {filterBtn("month", "Mês")}
          {filterBtn("period", "Período")}
        </div>
        <span className="text-[11px] text-black/40">
          {effLabel}
          {mode === "day" && ` · meta ÷ ${businessDaysInMonth} dias úteis`}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6 text-black/40 text-sm">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Carregando metas escalonadas...
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <p className="text-sm font-medium text-red-600">{GOALS_LOAD_ERROR}</p>
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-orange-500 text-white hover:bg-orange-600 transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Tentar de novo
          </button>
        </div>
      ) : storePeople.length === 0 ? (
        <p className="text-xs text-black/40 py-2">
          Nenhuma vendedora com meta definida para esta loja no período. Configure metas e vínculos na aba Folha do Dashboard Geral.
        </p>
      ) : (
        storePeople.map((p) => {
          const isOpen = expanded.has(p.personId);
          const t100 = p.tiers.find((t) => t.achievementPercent === 100);
          // Crédito de meta pode ser negativo: aparece sempre que for diferente de zero.
          const activeChannels = CHANNEL_KEYS.filter((k) => (k === "ajuste" ? p.channels[k] !== 0 : p.channels[k] > 0));
          return (
            <div key={p.personId} className="rounded-xl border border-black/10 bg-white/70 overflow-hidden">
              <button
                onClick={() => toggleExpanded(p.personId)}
                className="w-full flex items-center justify-between gap-3 p-3 text-left hover:bg-black/[0.03] transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  {isOpen ? <ChevronDown className="h-4 w-4 text-black/40" /> : <ChevronRight className="h-4 w-4 text-black/40" />}
                  <span className="font-medium text-sm text-black/80 truncate">{p.name}</span>
                </span>
                <span className="flex items-center gap-4 text-right shrink-0">
                  <span className="hidden sm:block">
                    <span className="block text-[9px] uppercase text-black/40">Faturamento</span>
                    <span className="text-sm font-bold text-emerald-600">{BRL(p.total)}</span>
                  </span>
                  <span className="hidden sm:block">
                    <span className="block text-[9px] uppercase text-black/40">{metaLabel}</span>
                    <span className="text-sm font-semibold text-black/70">{BRL(p.goal)}</span>
                  </span>
                  <span className="hidden md:block">
                    <span className="block text-[9px] uppercase text-black/40">Falta</span>
                    <span className={`text-sm font-semibold ${p.missing <= 0 ? "text-emerald-600" : "text-black/70"}`}>
                      {p.missing <= 0 ? "atingida" : BRL(p.missing)}
                    </span>
                  </span>
                  <span>
                    <span className="block text-[9px] uppercase text-black/40">% Meta</span>
                    <span className="text-sm font-bold text-black/80">{p.achievementPct.toFixed(0)}%</span>
                  </span>
                  <span>
                    <span className="block text-[9px] uppercase text-black/40">{p.fixedBonus ? "Bônus" : "Comissão"}</span>
                    <span className="text-sm font-bold text-orange-600">
                      {p.fixedBonus && mode === "day" ? "—" : BRL(p.commissionValue)}
                    </span>
                    <span className="block text-[9px] text-black/40">
                      {p.fixedBonus ? null : <>{p.commissionPct.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}% · 100%={(t100?.commissionPercent ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 1 })}%</>}
                    </span>
                  </span>
                </span>
              </button>
              {isOpen && (
                <div className="px-3 pb-3 pt-1 border-t border-black/5 space-y-3">
                  {/* Faturamento por canal */}
                  <div>
                    <p className="text-[10px] uppercase tracking-wide text-black/40 font-semibold mb-1.5">Faturamento por canal</p>
                    {activeChannels.length === 0 ? (
                      <p className="text-[11px] text-black/40">Sem vendas no período.</p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {activeChannels.map((k) => {
                          const clickable = (k === "live_perola" || k === "live_centro") && p.liveEvents.length > 0;
                          return (
                            <div
                              key={k}
                              onClick={clickable ? () => setLiveDialogPerson(p.personId) : undefined}
                              className={`rounded-lg bg-black/[0.03] px-2.5 py-1.5 ${clickable ? "cursor-pointer hover:bg-fuchsia-500/10" : ""}`}
                              title={clickable ? "Ver eventos que incidiram nesse valor" : undefined}
                            >
                              <span className="block text-[9px] uppercase text-black/40">{CHANNEL_LABELS[k as ChannelKey]}</span>
                              <span className={`text-xs font-semibold ${clickable ? "text-fuchsia-700 underline decoration-dotted" : "text-black/70"}`}>{BRL(p.channels[k])}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {/* Degraus da meta escalonada */}
                  <ScaledGoalTiers goal={p.goal} total={p.total} tiers={p.tiers} variant="light" />
                  {/* Histórico: vendas que saíram, voltaram ou mudaram */}
                  <div>
                    <p className="text-[10px] uppercase tracking-wide text-black/40 font-semibold mb-1.5">O que mudou no faturamento</p>
                    {(() => {
                      // Créditos de meta do período: já vieram na carga das metas, sem leitura extra.
                      const credits = (data?.adjustments || []).filter((a) => a.person_id === p.personId);
                      if (credits.length === 0) return null;
                      return (
                        <div className="space-y-1 mb-1">
                          {credits.map((a) => (
                            <div key={a.id} className="flex items-start justify-between gap-3 rounded-lg bg-emerald-500/[0.07] px-2.5 py-1.5">
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-black/75">Crédito de meta</p>
                                <p className="text-[11px] text-black/50">{a.reason}</p>
                                <p className="text-[10px] text-black/35">{format(new Date(`${a.ref_date}T12:00:00`), "dd/MM/yyyy")}</p>
                              </div>
                              <span className={`text-xs font-bold shrink-0 ${a.amount > 0 ? "text-emerald-600" : "text-red-600"}`}>
                                {a.amount > 0 ? "+" : "−"}{BRL(Math.abs(a.amount))}
                              </span>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                    {(() => {
                      const log = logs[p.personId];
                      const hasCredits = (data?.adjustments || []).some((a) => a.person_id === p.personId);
                      if (!log || log.loading) {
                        return <p className="text-[11px] text-black/40 flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Carregando...</p>;
                      }
                      if (log.error) {
                        return (
                          <p className="text-[11px] text-red-600">
                            Não foi possível carregar as mudanças.{" "}
                            <button className="underline font-semibold" onClick={() => loadLog(p.personId)}>Tentar de novo</button>
                          </p>
                        );
                      }
                      const ids = new Set(sellerIdsOf(p.personId));
                      const rows = log.rows.map((r) => ({ r, impact: revenueLogImpact(r, ids) }));
                      if (rows.length === 0) {
                        if (hasCredits) return null;
                        return <p className="text-[11px] text-black/40">Nenhuma venda saiu ou mudou neste período.</p>;
                      }
                      return (
                        <div className="space-y-1">
                          {rows.map(({ r, impact }) => (
                            <div key={r.id} className="flex items-start justify-between gap-3 rounded-lg bg-black/[0.03] px-2.5 py-1.5">
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-black/75 truncate">{r.customer_name || "Cliente não informado"}</p>
                                <p className="text-[11px] text-black/50">{r.reason}</p>
                                <p className="text-[10px] text-black/35">{format(new Date(r.changed_at), "dd/MM/yyyy HH:mm")}</p>
                              </div>
                              <span className={`text-xs font-bold shrink-0 ${impact > 0 ? "text-emerald-600" : impact < 0 ? "text-red-600" : "text-black/50"}`}>
                                {impact > 0 ? "+" : impact < 0 ? "−" : ""}{BRL(Math.abs(impact))}
                              </span>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}

      {liveDialogPerson && (() => {
        const person = data?.result.people.find((x) => x.personId === liveDialogPerson);
        if (!person) return null;
        return (
          <PayrollLiveEventsDialog
            open
            onOpenChange={(v) => !v && setLiveDialogPerson(null)}
            personId={person.personId}
            personName={person.name}
            events={person.liveEvents}
            eventInfo={eventInfo}
            onChanged={load}
          />
        );
      })()}
    </div>
  );
}
