import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, DoorClosed, Loader2, Radio, Sparkles, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  addDays, cellKind, escalaApi, fmtDia, fmtHoras, iso, isoDow, lojaFechada, mondayOf, parseIso, TIPO_LABEL,
  type CellKind, type EscalaFuncionario, type EscalaTurno,
} from "@/lib/escala";
import { EscalaCellDialog } from "./EscalaCellDialog";
import { EscalaViolacoes } from "./EscalaViolacoes";
import { EscalaEquipeDialog } from "./EscalaEquipeDialog";
import { EscalaDiaEspecialDialog } from "./EscalaDiaEspecialDialog";

const CELL: Record<CellKind, string> = {
  trabalho: "bg-emerald-600/25 text-emerald-100 border-emerald-600/40",
  folga: "bg-zinc-800/60 text-zinc-500 border-zinc-700",
  live: "bg-fuchsia-600/30 text-fuchsia-100 border-fuchsia-500/50",
  cobertura: "bg-sky-600/30 text-sky-100 border-sky-500/50",
  ferias: "bg-amber-500/30 text-amber-100 border-amber-500/50",
  atestado: "bg-orange-600/30 text-orange-100 border-orange-500/50",
  hora_extra: "bg-rose-600/35 text-rose-100 border-rose-500/60",
  falta: "bg-red-700/40 text-red-100 border-red-600/60",
  evento: "bg-violet-600/30 text-violet-100 border-violet-500/50",
};
const LEGENDA: [CellKind, string][] = [["trabalho", "Trabalho"], ["folga", "Folga"], ["live", "Live"], ["cobertura", "Cobertura em outra loja"],
  ["hora_extra", "Hora extra"], ["ferias", "Férias"], ["atestado", "Atestado"], ["falta", "Falta"], ["evento", "Evento especial"]];

export function EscalaTab() {
  const qc = useQueryClient();
  const hoje = iso(new Date());
  const [modo, setModo] = useState<"semana" | "mes">("semana");
  const [ref, setRef] = useState(() => (hoje < "2026-12-07" ? "2026-12-07" : mondayOf(hoje)));
  const [loja, setLoja] = useState("all");
  const [cell, setCell] = useState<{ f: EscalaFuncionario; data: string; turno?: EscalaTurno } | null>(null);
  const [equipe, setEquipe] = useState(false);
  const [novoEspecial, setNovoEspecial] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [inicio, fim] = useMemo(() => {
    if (modo === "semana") return [mondayOf(ref), addDays(mondayOf(ref), 6)];
    const d = parseIso(ref); const a = iso(new Date(d.getFullYear(), d.getMonth(), 1)); const b = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
    return [a, b];
  }, [modo, ref]);
  const dias = useMemo(() => {
    const out: string[] = [];
    for (let d = inicio; d <= fim; d = addDays(d, 1)) out.push(d);
    return out;
  }, [inicio, fim]);

  const lojaParam = loja === "all" ? null : loja;
  const mes = useQuery({ queryKey: ["escala-mes", inicio, fim, lojaParam], queryFn: () => escalaApi.mes(inicio, fim, lojaParam), staleTime: 60_000, retry: false });
  const podeEditar = !!mes.data?.permissoes.pode_editar;
  const validar = useQuery({ queryKey: ["escala-validar", inicio], queryFn: () => escalaApi.validar(inicio), enabled: modo === "semana" && podeEditar, staleTime: 60_000, retry: false });

  const recarregar = () => { qc.invalidateQueries({ queryKey: ["escala-mes"] }); qc.invalidateQueries({ queryKey: ["escala-validar"] }); };
  const d = mes.data;
  const turnoMap = useMemo(() => { const m = new Map<string, EscalaTurno>(); d?.turnos.forEach((t) => m.set(`${t.funcionario_id}|${t.data}`, t)); return m; }, [d]);
  const liveDias = useMemo(() => new Set((d?.lives || []).map((l) => l.dia_semana)), [d]);
  const lojaNome = (id: string | null) => d?.lojas.find((l) => l.id === id)?.nome?.replace(/^Loja /, "") || "";
  const lojasRodape = d ? (loja === "all" ? d.lojas : d.lojas.filter((l) => l.id === loja)) : [];
  const especiais = (dia: string) => (d?.dias_especiais || []).filter((x) => x.data === dia && (!x.loja_id || loja === "all" || x.loja_id === loja));

  function mover(n: number) {
    if (modo === "semana") setRef(addDays(mondayOf(ref), 7 * n));
    else { const x = parseIso(ref); setRef(iso(new Date(x.getFullYear(), x.getMonth() + n, 1))); }
  }
  function horasPessoa(f: EscalaFuncionario) {
    const porSemana = new Map<string, number>();
    d?.turnos.filter((t) => t.funcionario_id === f.id).forEach((t) => porSemana.set(mondayOf(t.data), (porSemana.get(mondayOf(t.data)) || 0) + t.liquido_min));
    return Math.max(0, ...porSemana.values());
  }
  const alvoEspecial = lojaParam ?? (d?.permissoes.admin ? null : d?.permissoes.lojas_gerente[0] ?? null);
  async function marcarEspecial(dia: string) {
    const atual = especiais(dia)[0];
    try {
      if (atual) { if (!window.confirm(`Desmarcar "${atual.titulo}"?`)) return; await escalaApi.diaEspecial(dia, atual.titulo, atual.loja_id, true); }
      else { setNovoEspecial(dia); return; }
      recarregar();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível marcar."); }
  }
  async function decidir(id: string, aprovar: boolean) {
    setBusyId(id);
    try {
      const r = await escalaApi.aprovar(id, aprovar);
      if (!r.ok) toast.error("Não aprovado: a hora extra cria bloqueio na semana."); else toast.success(aprovar ? "Hora extra aprovada." : "Hora extra recusada.");
      recarregar();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível decidir."); }
    finally { setBusyId(null); }
  }

  if (mes.isLoading) return <div className="p-6 text-zinc-400 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando escala…</div>;
  if (mes.error) return <div className="p-6 text-zinc-300">{(mes.error as Error).message.includes("acesso") ? "Você não tem acesso à escala." : (mes.error as Error).message}</div>;
  if (!d) return null;

  const titulo = modo === "semana" ? `Semana de ${fmtDia(inicio)} a ${fmtDia(addDays(inicio, 6))}` : parseIso(inicio).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

  return (
    <div className="p-3 sm:p-4 space-y-3 text-zinc-200">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={loja} onValueChange={setLoja}>
          <SelectTrigger className="w-40 h-8 bg-zinc-800 border-zinc-700 text-zinc-200"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Ambas as lojas</SelectItem>{d.lojas.map((l) => <SelectItem key={l.id} value={l.id}>{l.nome}</SelectItem>)}</SelectContent>
        </Select>
        <div className="flex rounded-md border border-zinc-700 overflow-hidden">
          {(["semana", "mes"] as const).map((m) => (
            <button key={m} onClick={() => setModo(m)} className={`px-3 h-8 text-sm ${modo === m ? "bg-zinc-700 text-white" : "text-zinc-400"}`}>{m === "semana" ? "Semana" : "Mês"}</button>
          ))}
        </div>
        <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => mover(-1)} aria-label="Anterior"><ChevronLeft className="h-4 w-4" /></Button>
        <span className={`text-sm font-medium ${modo === "mes" ? "capitalize" : ""}`}>{titulo}</span>
        <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => mover(1)} aria-label="Próxima"><ChevronRight className="h-4 w-4" /></Button>
        {d.permissoes.admin && <Button size="sm" variant="outline" className="ml-auto h-8 gap-1 bg-zinc-800 border-zinc-700" onClick={() => setEquipe(true)}><Users className="h-3.5 w-3.5" /> Equipe</Button>}
      </div>

      {d.pendentes.length > 0 && (
        <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm space-y-1">
          <strong>Hora extra pendente de aprovação do admin</strong>
          {d.pendentes.map((p) => {
            const f = d.funcionarios.find((x) => x.id === p.funcionario_id);
            return (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <span>{f?.nome} · {fmtDia(p.data)} · {p.entrada}–{p.saida}{p.motivo ? ` · ${p.motivo}` : ""}</span>
                {d.permissoes.admin ? (
                  <>
                    <Button size="sm" className="h-7" disabled={busyId === p.id} onClick={() => decidir(p.id, true)}>Aprovar</Button>
                    <Button size="sm" variant="outline" className="h-7" disabled={busyId === p.id} onClick={() => decidir(p.id, false)}>Recusar</Button>
                  </>
                ) : <span className="text-xs text-amber-300">aguardando admin</span>}
              </div>
            );
          })}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-zinc-900">
              <th className="sticky left-0 z-10 bg-zinc-900 text-left p-2 min-w-[120px]">Pessoa</th>
              {dias.map((dia) => {
                const esp = especiais(dia);
                return (
                  <th key={dia} className="p-1 font-medium min-w-[74px] text-center align-top">
                    <button disabled={!podeEditar} onClick={() => marcarEspecial(dia)} className="w-full disabled:cursor-default" title={podeEditar ? "Marcar/desmarcar evento especial ou loja fechada" : undefined}>
                      <div>{fmtDia(dia)}</div>
                      {liveDias.has(isoDow(dia)) && <div className="text-fuchsia-300 flex items-center justify-center gap-0.5"><Radio className="h-3 w-3" />live</div>}
                      {esp.map((e) => (
                        <div key={e.titulo} className={`${e.loja_fechada ? "text-amber-300" : "text-violet-300"} flex items-center justify-center gap-0.5 truncate`}>
                          {e.loja_fechada ? <DoorClosed className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}{e.titulo}
                        </div>
                      ))}
                    </button>
                  </th>
                );
              })}
              <th className="p-2 min-w-[90px]">{modo === "semana" ? "Horas" : "Maior semana"}</th>
            </tr>
          </thead>
          <tbody>
            {d.funcionarios.map((f) => {
              const h = horasPessoa(f); const pct = Math.min(100, (h / (f.horas_semanais_max * 60)) * 100); const passou = h > f.horas_semanais_max * 60;
              return (
                <tr key={f.id} className="border-t border-zinc-800">
                  <td className="sticky left-0 z-10 bg-zinc-950 p-2">
                    <div className="font-medium">{f.nome}</div>
                    <div className="text-[10px] text-zinc-500">{lojaNome(f.loja_principal_id)}{f.disponibilidade_flexivel ? " · flexível" : ""}</div>
                  </td>
                  {dias.map((dia) => {
                    const t = turnoMap.get(`${f.id}|${dia}`); const k = cellKind(t, f, liveDias);
                    const label = t?.trabalha ? `${t.entrada}–${t.saida}` : TIPO_LABEL[t?.tipo || "folga"];
                    return (
                      <td key={dia} className="p-0.5">
                        <button disabled={!podeEditar} onClick={() => setCell({ f, data: dia, turno: t })}
                          className={`w-full rounded border px-1 py-1.5 leading-tight ${CELL[k]} ${podeEditar ? "hover:ring-1 hover:ring-zinc-400" : "cursor-default"}`}>
                          <div>{label}</div>
                          {t?.trabalha && t.loja_id !== f.loja_principal_id && <div className="text-[10px]">{lojaNome(t.loja_id)}</div>}
                          {t?.trabalha && t.tipo !== "base" && t.tipo !== "cobertura" && <div className="text-[10px] opacity-80">{TIPO_LABEL[t.tipo]}</div>}
                        </button>
                      </td>
                    );
                  })}
                  <td className="p-2">
                    <div className={passou ? "text-red-400 font-semibold" : ""}>{fmtHoras(h)}/{f.horas_semanais_max}h</div>
                    <div className="h-1.5 rounded bg-zinc-800 mt-1"><div className={`h-1.5 rounded ${passou ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} /></div>
                  </td>
                </tr>
              );
            })}
          </tbody>
          {podeEditar && (
            <tfoot>
              {lojasRodape.map((l) => (
                <tr key={l.id} className="border-t border-zinc-700 bg-zinc-900/70">
                  <td className="sticky left-0 z-10 bg-zinc-900 p-2 text-zinc-400">Presentes · {l.nome.replace(/^Loja /, "")}</td>
                  {dias.map((dia) => {
                    const presentes = new Set(d.turnos.filter((t) => t.data === dia && t.trabalha && t.loja_id === l.id).map((t) => t.funcionario_id)).size;
                    const mins = d.minimos.filter((m) => m.loja_id === l.id && m.dia_semana === isoDow(dia));
                    const min = mins.length ? Math.max(...mins.map((m) => m.minimo)) : 0;
                    if (lojaFechada(d.dias_especiais, dia, l.id)) return <td key={dia} className="p-1 text-center text-amber-300/80">fechada</td>;
                    return <td key={dia} className={`p-1 text-center ${presentes < min ? "text-red-400 font-semibold" : "text-zinc-300"}`}>{presentes}/{min}</td>;
                  })}
                  <td />
                </tr>
              ))}
            </tfoot>
          )}
        </table>
      </div>

      <div className="flex flex-wrap gap-2 text-[11px]">
        {LEGENDA.map(([k, t]) => <span key={k} className={`rounded border px-2 py-0.5 ${CELL[k]}`}>{t}</span>)}
      </div>

      {modo === "semana" && podeEditar && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">Conferência da semana</h4>
          {validar.isLoading ? <p className="text-xs text-zinc-500">Conferindo…</p>
            : validar.data ? <EscalaViolacoes validacoes={[validar.data]} /> : <p className="text-xs text-zinc-500">Não foi possível conferir.</p>}
          <p className="text-[11px] text-zinc-500">O rodapé conta todo mundo que trabalha na loja no dia. O mínimo do salão por horário é conferido acima.</p>
        </div>
      )}

      {cell && (
        <EscalaCellDialog open onClose={() => setCell(null)} onSaved={recarregar} funcionario={cell.f} data={cell.data} turno={cell.turno}
          lojas={d.lojas} admin={d.permissoes.admin} horaExtraExigeAdmin={d.permissoes.hora_extra_exige_admin} />
      )}
      {novoEspecial && (
        <EscalaDiaEspecialDialog data={novoEspecial} lojaNome={alvoEspecial ? d.lojas.find((l) => l.id === alvoEspecial)?.nome || "a loja" : null}
          onClose={() => setNovoEspecial(null)}
          onSave={async (titulo, fechada) => { await escalaApi.diaEspecial(novoEspecial, titulo, alvoEspecial, false, fechada); setNovoEspecial(null); recarregar(); }} />
      )}
      {equipe && <EscalaEquipeDialog open onClose={() => setEquipe(false)} funcionarios={d.funcionarios} lojas={d.lojas} onSaved={recarregar} />}
    </div>
  );
}
