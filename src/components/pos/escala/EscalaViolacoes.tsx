import { AlertTriangle, Ban, CheckCircle2 } from "lucide-react";
import type { Validacao } from "@/lib/escala";

export function EscalaViolacoes({ validacoes, somenteNovas = false }: { validacoes: Validacao[]; somenteNovas?: boolean }) {
  const todas = validacoes.flatMap((v) => v.violacoes);
  const lista = somenteNovas ? todas.filter((v) => v.nova) : todas;
  const antigas = somenteNovas ? todas.filter((v) => !v.nova).length : 0;
  if (!lista.length) return (
    <div className="rounded-md border border-emerald-600/40 bg-emerald-500/10 p-2 text-sm flex items-center gap-2">
      <CheckCircle2 className="h-4 w-4 text-emerald-500" /> Nenhum problema novo.{antigas ? ` (${antigas} já existiam na semana)` : ""}
    </div>
  );
  return (
    <ul className="space-y-1.5">
      {lista.map((v, i) => (
        <li key={i} className={`rounded-md border p-2 text-sm flex gap-2 ${v.gravidade === "bloqueio" ? "border-red-600/50 bg-red-500/10" : "border-amber-500/50 bg-amber-500/10"}`}>
          {v.gravidade === "bloqueio" ? <Ban className="h-4 w-4 text-red-500 shrink-0 mt-0.5" /> : <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />}
          <span><strong>{v.gravidade === "bloqueio" ? "Bloqueio" : "Aviso"}:</strong> {v.mensagem}</span>
        </li>
      ))}
      {antigas > 0 && <li className="text-xs text-muted-foreground">{antigas} problema(s) que já existiam na semana não impedem esta gravação.</li>}
    </ul>
  );
}
