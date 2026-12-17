import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useStockExceptionPrompt } from "@/lib/liveNoRestock";

/** Exceção explícita para produto "sem reposição" sem par no sistema. Montado uma vez no app. */
export function StockExceptionDialog() {
  const pending = useStockExceptionPrompt((s) => s.pending);
  const answer = useStockExceptionPrompt((s) => s.answer);
  const [checked, setChecked] = useState(false);
  useEffect(() => { setChecked(false); }, [pending]);
  const editing = !!pending?.editing;

  return (
    <AlertDialog open={!!pending} onOpenChange={(open) => { if (!open) answer(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" /> Sem par no estoque
          </AlertDialogTitle>
          <AlertDialogDescription>
            Este produto está marcado como <strong>sem reposição</strong> e o sistema não mostra par disponível. Só {editing ? "salve" : "crie o carrinho"} se você conferiu que o par existe na loja.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          {(pending?.blocked || []).map((b) => (
            <li key={b.key} className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">{b.title} {b.variant}</span>
              <span className="tabular-nums text-muted-foreground">pedido: {b.wanted} · no sistema: {b.available}</span>
            </li>
          ))}
        </ul>
        <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
          <Checkbox checked={checked} onCheckedChange={(v) => setChecked(!!v)} className="mt-0.5" />
          Conferi e confirmo que existe par deste produto na loja. Meu nome e o horário ficam registrados no carrinho.
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => answer(false)}>{editing ? "Não salvar" : "Não criar"}</AlertDialogCancel>
          <AlertDialogAction disabled={!checked} onClick={() => answer(true)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
            {editing ? "Salvar mesmo assim (exceção)" : "Criar mesmo assim (exceção)"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
