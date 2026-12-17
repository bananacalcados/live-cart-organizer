import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { escalaApi, FUNCAO_LABEL, type EscalaFuncionario, type Funcao } from "@/lib/escala";

const FUNCOES = Object.keys(FUNCAO_LABEL) as Funcao[];

function Linha({ f, lojas, onSaved }: { f: EscalaFuncionario; lojas: { id: string; nome: string }[]; onSaved: () => void }) {
  const [horas, setHoras] = useState(String(f.horas_semanais_max));
  const [dias, setDias] = useState(String(f.max_dias_semana));
  const [email, setEmail] = useState(f.login_email || "");
  const [funcoes, setFuncoes] = useState<Funcao[]>(f.funcoes);
  const [permitidas, setPermitidas] = useState<string[]>(f.lojas_permitidas);
  const [flex, setFlex] = useState(f.disponibilidade_flexivel);
  const [busy, setBusy] = useState(false);
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  async function salvar() {
    setBusy(true);
    try {
      await escalaApi.funcionario({ id: f.id, horas_semanais_max: Number(horas), max_dias_semana: Math.min(5, Math.max(1, Number(dias) || 5)), funcoes, lojas_permitidas: permitidas,
        disponibilidade_flexivel: flex, login_email: email.trim() });
      toast.success(`${f.nome} atualizada.`); onSaved();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível salvar."); }
    finally { setBusy(false); }
  }
  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <strong className="w-28">{f.nome}</strong>
        <label className="text-xs">Horas/semana<Input className="w-20 h-8" type="number" value={horas} onChange={(e) => setHoras(e.target.value)} /></label>
        <label className="text-xs">Dias máx.<Input className="w-16 h-8" type="number" min={1} max={5} value={dias} onChange={(e) => setDias(e.target.value)} /></label>
        <label className="text-xs flex-1 min-w-[180px]">Login (e-mail)<Input className="h-8" value={email} placeholder="sem login" onChange={(e) => setEmail(e.target.value)} /></label>
        <Button size="sm" onClick={salvar} disabled={busy}>Salvar</Button>
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        {FUNCOES.map((fn) => (
          <label key={fn} className="flex items-center gap-1"><Checkbox checked={funcoes.includes(fn)} onCheckedChange={() => setFuncoes(toggle(funcoes, fn))} />{FUNCAO_LABEL[fn]}</label>
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-xs">
        {lojas.map((l) => (
          <label key={l.id} className="flex items-center gap-1"><Checkbox checked={l.id === f.loja_principal_id || permitidas.includes(l.id)} disabled={l.id === f.loja_principal_id}
            onCheckedChange={() => setPermitidas(toggle(permitidas, l.id))} />Pode trabalhar em {l.nome}</label>
        ))}
        <label className="flex items-center gap-1"><Checkbox checked={flex} onCheckedChange={(v) => setFlex(!!v)} />Disponibilidade flexível</label>
      </div>
    </div>
  );
}

export function EscalaEquipeDialog({ open, onClose, funcionarios, lojas, onSaved }: {
  open: boolean; onClose: () => void; funcionarios: EscalaFuncionario[]; lojas: { id: string; nome: string }[]; onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Equipe da escala</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">Gerente com login ganha a liberação da escala da própria loja. Funcionária com login vê só a própria escala.</p>
        <div className="space-y-2">{funcionarios.map((f) => <Linha key={f.id} f={f} lojas={lojas} onSaved={onSaved} />)}</div>
      </DialogContent>
    </Dialog>
  );
}
