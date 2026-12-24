import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { AGENCY_RESOLUTIONS, agencyAlertName, type AgencyAlert } from "@/lib/pos/agencyAlerts";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";

/** "Resolvido": registra como o caso da agência terminou (fica no histórico para relatório). */
export function AgencyResolveDialog({ alert, onClose }: { alert: AgencyAlert; onClose: () => void }) {
  const resolve = useAgencyAlertStore((s) => s.resolve);
  const [how, setHow] = useState<string>("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!how || saving) return;
    setSaving(true);
    const r = await resolve(alert.id, how, note);
    setSaving(false);
    if (!r.ok) { toast.error(r.error ? `Não foi possível salvar: ${r.error}` : "Esse alerta já tinha sido resolvido."); if (!r.error) onClose(); return; }
    toast.success("Alerta resolvido.");
    onClose();
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Como foi resolvido?</DialogTitle>
          <DialogDescription>{agencyAlertName(alert)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5" role="radiogroup" aria-label="Como foi resolvido">
          {AGENCY_RESOLUTIONS.map((r) => (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={how === r.id}
              onClick={() => setHow(r.id)}
              className={`w-full rounded-md border px-3 py-2 text-left text-sm ${how === r.id ? "border-primary bg-primary/10 font-semibold" : "border-border hover:bg-muted"}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="space-y-1">
          <Label htmlFor="agency-resolve-note">Observação (opcional)</Label>
          <Textarea id="agency-resolve-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button onClick={save} disabled={!how || saving}>{saving ? "Salvando..." : "Marcar como resolvido"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
