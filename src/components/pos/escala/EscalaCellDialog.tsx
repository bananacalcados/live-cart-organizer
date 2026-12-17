import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  addDays, escalaApi, fmtDia, fmtHoras, isoDow, mondayOf, primeiraData, SEM_TURNO, TIPO_LABEL, tipoTrabalho,
  type Alteracao, type EscalaFuncionario, type EscalaTurno, type TipoExcecao, type Validacao,
} from "@/lib/escala";
import { EscalaViolacoes } from "./EscalaViolacoes";

type Acao = TipoExcecao | "remover" | "base" | "trabalho";
const ACOES: Acao[] = ["trabalho", "troca_folga", "folga", "cobertura", "hora_extra", "atestado", "ferias", "falta", "evento_especial", "remover", "base"];
const ACAO_LABEL: Record<Acao, string> = { ...TIPO_LABEL, trabalho: "Trabalho", remover: "Voltar ao horário fixo", base: "Mudar horário fixo deste dia da semana" } as Record<Acao, string>;

interface Props {
  open: boolean; onClose: () => void; onSaved: () => void;
  funcionario: EscalaFuncionario; data: string; turno?: EscalaTurno;
  lojas: { id: string; nome: string }[]; admin: boolean; horaExtraExigeAdmin: boolean;
}

export function EscalaCellDialog({ open, onClose, onSaved, funcionario: f, data, turno, lojas, admin, horaExtraExigeAdmin }: Props) {
  const [acao, setAcao] = useState<Acao>(turno?.trabalha ? "folga" : "trabalho");
  const [loja, setLoja] = useState(turno?.loja_id || f.loja_principal_id);
  const [entrada, setEntrada] = useState(turno?.entrada || "09:00");
  const [saida, setSaida] = useState(turno?.saida || "18:00");
  const [almoco, setAlmoco] = useState(String(turno?.trabalha ? turno.almoco_min : 60));
  const [almocoInicio, setAlmocoInicio] = useState(turno?.almoco_inicio || "12:00");
  const [folgarEm, setFolgarEm] = useState("");
  const [semanal, setSemanal] = useState(false);
  const [aPartir, setAPartir] = useState(data);
  const [ate, setAte] = useState(data);
  const [motivo, setMotivo] = useState("");
  const [justificativa, setJustificativa] = useState("");
  const [validacoes, setValidacoes] = useState<Validacao[] | null>(null);
  const [busy, setBusy] = useState(false);

  const semTurno = acao === "remover" || SEM_TURNO.includes(acao as TipoExcecao);
  const fixo = acao === "trabalho" && semanal;
  const gravaBase = acao === "base" || fixo;
  const lojasDaPessoa = lojas.filter((l) => l.id === f.loja_principal_id || f.lojas_permitidas.includes(l.id));
  const semana = mondayOf(data);
  const diasSemana = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(semana, i)).filter((d) => d !== data), [semana, data]);

  const alteracoes = (): Alteracao[] => {
    if (acao === "remover") return [{ funcionario_id: f.id, data, remover: true }];
    if (acao === "ferias" || acao === "atestado") {
      const out: Alteracao[] = [];
      for (let d = data; d <= (ate < data ? data : ate) && out.length < 62; d = addDays(d, 1)) out.push({ funcionario_id: f.id, data: d, tipo: acao, motivo });
      return out;
    }
    if (semTurno) return [{ funcionario_id: f.id, data, tipo: acao as TipoExcecao, motivo }];
    // "Trabalho" toda semana: a prévia usa a primeira data em que o novo horário fixo passa a valer.
    if (fixo) return [{ funcionario_id: f.id, data: primeiraData(aPartir || data, isoDow(data)), tipo: tipoTrabalho(turno), loja_id: loja, entrada, saida,
      almoco_min: Number(almoco) || 0, almoco_inicio: Number(almoco) > 0 ? almocoInicio : null }];
    const tipo = acao === "trabalho" ? tipoTrabalho(turno) : (acao as TipoExcecao);
    const a: Alteracao[] = [{ funcionario_id: f.id, data, tipo, loja_id: loja, entrada, saida, almoco_min: Number(almoco) || 0, almoco_inicio: Number(almoco) > 0 ? almocoInicio : null, motivo }];
    if ((acao === "troca_folga" || acao === "trabalho") && folgarEm) a.push({ funcionario_id: f.id, data: folgarEm, tipo: "folga", motivo: motivo || `Troca com ${fmtDia(data)}` });
    return a;
  };

  const reset = () => setValidacoes(null);
  const temNovoBloqueio = !!validacoes?.some((v) => (v.novos_bloqueios ?? 0) > 0);
  const temNovoAviso = !!validacoes?.some((v) => (v.novos_avisos ?? 0) > 0);

  async function conferir() {
    setBusy(true);
    try {
      const alts = alteracoes();
      const semanas = [...new Set(alts.map((a) => mondayOf(a.data)))];
      setValidacoes(await Promise.all(semanas.map((s) => escalaApi.validar(s, alts))));
    } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível conferir."); }
    finally { setBusy(false); }
  }

  async function salvar() {
    setBusy(true);
    try {
      const r = gravaBase
        ? await escalaApi.base({ funcionario_id: f.id, dia_semana: isoDow(data), a_partir: fixo ? aPartir || data : data, folga: false, loja_id: loja, entrada, saida,
            almoco_min: Number(almoco) || 0, almoco_inicio: Number(almoco) > 0 ? almocoInicio : null, justificativa: justificativa || null })
        : await escalaApi.salvar(alteracoes(), justificativa || null);
      if (!r.ok) {
        setValidacoes(r.validacoes || []);
        toast.error(r.motivo === "justificativa" ? "Escreva a justificativa para gravar com aviso." : "Não gravado: há bloqueios novos.");
        return;
      }
      toast.success(r.pendentes_aprovacao ? "Enviado para aprovação do admin." : "Escala gravada.");
      onSaved(); onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível gravar."); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{f.nome} · {fmtDia(data)}</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          Hoje: {turno?.trabalha ? `${turno.entrada}–${turno.saida}${turno.almoco_min ? `, almoço ${turno.almoco_min} min` : ""}` : TIPO_LABEL[turno?.tipo || "folga"]}
          {turno?.fonte === "excecao" ? " (alteração já gravada)" : ""}
        </p>
        <div className="space-y-3">
          <div>
            <Label>O que mudar</Label>
            <Select value={acao} onValueChange={(v) => { setAcao(v as Acao); reset(); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{ACOES.map((a) => <SelectItem key={a} value={a}>{ACAO_LABEL[a]}</SelectItem>)}</SelectContent>
            </Select>
            {acao === "hora_extra" && horaExtraExigeAdmin && !admin && <p className="text-xs text-amber-600 mt-1">Hora extra vai para aprovação do admin antes de valer.</p>}
            {acao === "base" && <p className="text-xs text-muted-foreground mt-1">Vale para toda {fmtDia(data).slice(0, 3)} a partir de {fmtDia(data)}.</p>}
          </div>
          {!semTurno && (
            <>
              <div>
                <Label>Loja</Label>
                <Select value={loja} onValueChange={(v) => { setLoja(v); reset(); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{lojasDaPessoa.map((l) => <SelectItem key={l.id} value={l.id}>{l.nome}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="esc-ent">Entrada</Label><Input id="esc-ent" type="time" value={entrada} onChange={(e) => { setEntrada(e.target.value); reset(); }} /></div>
                <div><Label htmlFor="esc-sai">Saída</Label><Input id="esc-sai" type="time" value={saida} onChange={(e) => { setSaida(e.target.value); reset(); }} /></div>
                <div><Label htmlFor="esc-alm">Almoço (min)</Label><Input id="esc-alm" type="number" min={0} step={15} value={almoco} onChange={(e) => { setAlmoco(e.target.value); reset(); }} /></div>
                <div><Label htmlFor="esc-alm-ini">Início do almoço</Label><Input id="esc-alm-ini" type="time" value={almocoInicio} onChange={(e) => { setAlmocoInicio(e.target.value); reset(); }} /></div>
              </div>
            </>
          )}
          {acao === "trabalho" && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={semanal} onCheckedChange={(v) => { setSemanal(v === true); reset(); }} />
                Aplicar toda semana a partir de uma data
              </label>
              {semanal ? (
                <div>
                  <Label htmlFor="esc-apartir">A partir de</Label>
                  <Input id="esc-apartir" type="date" value={aPartir} onChange={(e) => { setAPartir(e.target.value); reset(); }} />
                  <p className="text-xs text-muted-foreground mt-1">
                    Vira o horário fixo de toda {fmtDia(data).slice(0, 3)}, começando em {fmtDia(primeiraData(aPartir || data, isoDow(data)))}.
                    {turno?.fonte === "excecao" ? " Este dia já tem uma alteração gravada, que continua valendo nele." : ""}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Vale só em {fmtDia(data)}: {tipoTrabalho(turno) === "troca_folga" ? "grava como trabalho em dia de folga (troca de folga)." : "grava como ajuste do horário deste dia."}
                </p>
              )}
            </div>
          )}
          {(acao === "troca_folga" || (acao === "trabalho" && !semanal)) && (
            <div>
              <Label>{acao === "trabalho" ? "Folgar em (compensação)" : "Folgar em (troca)"}</Label>
              <Select value={folgarEm || "__none__"} onValueChange={(v) => { setFolgarEm(v === "__none__" ? "" : v); reset(); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Sem folga em troca</SelectItem>
                  {diasSemana.map((d) => <SelectItem key={d} value={d}>{fmtDia(d)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {(acao === "ferias" || acao === "atestado") && (
            <div><Label htmlFor="esc-ate">Até</Label><Input id="esc-ate" type="date" value={ate} min={data} onChange={(e) => { setAte(e.target.value); reset(); }} /></div>
          )}
          {!gravaBase && acao !== "remover" && <div><Label htmlFor="esc-mot">Motivo</Label><Input id="esc-mot" value={motivo} onChange={(e) => setMotivo(e.target.value)} /></div>}
          {validacoes && validacoes.map((v) => {
            const p = v.pessoas.find((x) => x.funcionario_id === f.id);
            if (!p) return null;
            const passou = p.minutos - p.extra_minutos > p.horas_max * 60;
            return (
              <p key={v.semana} className="text-sm rounded-md border p-2">
                Semana de {fmtDia(v.semana)}: <strong className={passou ? "text-red-600" : ""}>{fmtHoras(p.minutos)} de {p.horas_max}h</strong>
                {" · "}{p.dias} dia(s) de trabalho{p.repousos != null ? ` · ${p.repousos} de repouso` : ""}
              </p>
            );
          })}
          {validacoes && <EscalaViolacoes validacoes={validacoes} somenteNovas />}
          {(temNovoAviso || gravaBase) && (
            <div><Label htmlFor="esc-just">Justificativa {temNovoAviso ? "(obrigatória para gravar com aviso)" : "(se houver aviso)"}</Label>
              <Textarea id="esc-just" rows={2} value={justificativa} onChange={(e) => setJustificativa(e.target.value)} /></div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          {acao !== "base" && <Button variant="secondary" onClick={conferir} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin mr-1" />}Conferir</Button>}
          <Button onClick={salvar} disabled={busy || (acao !== "base" && (!validacoes || temNovoBloqueio || (temNovoAviso && !justificativa.trim())))}>
            {gravaBase ? "Salvar horário fixo" : "Salvar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
