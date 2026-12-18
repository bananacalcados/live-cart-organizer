import { arrivedTodo, ddmm, returnedLabel, stoppedLabel, type ArrivedRow } from "@/lib/pos/reverseArrival";
import { cn } from "@/lib/utils";

/**
 * Linhas da fila "Chegaram e não foram finalizadas" (reversa entregue, troca/devolução ainda aberta).
 * Só mostra: quem decide e finaliza é a equipe. Usada no computador e no celular.
 */
export function ArrivedReverseList({ rows, onOpen, dark = false, now }: { rows: ArrivedRow[]; onOpen?: (row: ArrivedRow) => void; dark?: boolean; now?: number }) {
  return (
    <ul className="space-y-2">
      {rows.map((r) => {
        const todo = arrivedTodo(r);
        const body = (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("rounded px-2 py-0.5 text-xs font-black uppercase", r.tipo === "devolucao" ? "bg-blue-600 text-white" : "bg-purple-600 text-white")}>{r.tipo === "devolucao" ? "Devolução" : "Troca"}</span>
              <span className="text-base font-bold">{r.customer_name || "Cliente não informada"}</span>
              <span className={cn("text-xs", dark ? "text-pos-white/50" : "text-muted-foreground")}>{r.codigo_devolucao || ""}</span>
              <span className="ml-auto rounded bg-emerald-400 px-2 py-0.5 text-xs font-black text-black">{stoppedLabel(r.delivered_at, now)}</span>
            </div>
            <p className="mt-1 text-sm"><strong>Voltou:</strong> {returnedLabel(r.returned)}</p>
            <p className={cn("text-xs", dark ? "text-pos-white/60" : "text-muted-foreground")}>
              Entregue na loja{r.delivered_at ? ` em ${ddmm(r.delivered_at)}` : ""}{r.reverse_code ? ` · reversa ${r.reverse_code}` : ""}
            </p>
            <p className="mt-1 text-sm"><strong>Falta:</strong> {todo.steps.join(" → ")}</p>
            {todo.alert && <p className="mt-1 inline-block rounded bg-destructive px-2 py-1 text-sm font-black text-destructive-foreground">⚠ {todo.alert}</p>}
          </>
        );
        const box = cn("block w-full rounded-xl border p-3 text-left", dark ? "border-emerald-400/30 bg-pos-white/5 text-pos-white" : "bg-card");
        return (
          <li key={r.td_id}>
            {onOpen
              ? <button type="button" className={cn(box, "transition-colors hover:border-emerald-400")} onClick={() => onOpen(r)} aria-label={`Abrir a finalização de ${r.customer_name || r.codigo_devolucao || "troca"}`}>{body}</button>
              : <div className={box}>{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}
