import { useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { fmtDia } from "@/lib/escala";

interface Props { data: string; lojaNome: string | null; onClose: () => void; onSave: (titulo: string, lojaFechada: boolean) => Promise<void> }

// Marca um dia especial (lançamento) ou um feriado de loja fechada.
export function EscalaDiaEspecialDialog({ data, lojaNome, onClose, onSave }: Props) {
  const [titulo, setTitulo] = useState("");
  const [fechada, setFechada] = useState(false);
  const [busy, setBusy] = useState(false);

  async function salvar() {
    if (!titulo.trim()) { toast.error("Escreva o nome do dia."); return; }
    setBusy(true);
    try { await onSave(titulo.trim(), fechada); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Não foi possível marcar."); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Dia especial · {fmtDia(data)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="esp-titulo">Nome do evento, lançamento ou feriado</Label>
            <Input id="esp-titulo" value={titulo} onChange={(e) => setTitulo(e.target.value)} autoFocus />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={fechada} onCheckedChange={(v) => setFechada(v === true)} />
            <span>
              Loja fechada
              <span className="block text-xs text-muted-foreground">
                Não cobra mínimo de pessoas nem funções da live neste dia, e ele conta como repouso de quem está de folga.
              </span>
            </span>
          </label>
          <p className="text-xs text-muted-foreground">Vale para {lojaNome ? lojaNome : "todas as lojas"}.</p>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={salvar} disabled={busy}>Marcar dia</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
