import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { type ShippingNote, type ShippingNoteEvent, alertNotes, isAlertText, loadShippingNoteEvents, saveShippingNote, shippingNoteEventLabel, withAlertMark } from "@/lib/pos/shippingAlert";

/** Observações do envio no cartão: aviso de atenção vira faixa vermelha com o texto inteiro; as demais, faixa amarela grande (não podem passar despercebidas). */
export function ShippingNotesBlock({ notes, compact = false }: { notes: ShippingNote[]; compact?: boolean }) {
  if (!notes.length) return null;
  const many = notes.length > 1 || notes.some((n) => n.grouped);
  const alerts = alertNotes(notes), plain = notes.filter((n) => !n.alert);
  return <div className="space-y-2">
    {alerts.map((n) => <div key={n.saleId} role="alert" aria-label="Aviso de atenção do envio" className={`rounded-xl border-4 border-destructive bg-destructive text-destructive-foreground ${compact ? "px-3 py-2" : "px-4 py-3"}`}>
      <p className={`flex items-center gap-2 font-black uppercase ${compact ? "text-xs" : "text-sm"}`}><AlertTriangle className="h-4 w-4 shrink-0" />Aviso de atenção{many ? ` — ${n.label}` : ""}</p>
      <p className={`mt-1 whitespace-pre-wrap break-words font-black leading-snug ${compact ? "text-sm" : "text-base"}`}>{n.text}</p>
    </div>)}
    {plain.length > 0 && <div aria-label="Observações do envio" className={`rounded-xl border-4 border-note-highlight-foreground bg-note-highlight text-note-highlight-foreground ${compact ? "px-3 py-2" : "px-4 py-3"}`}>
      <p className={`flex items-center gap-2 font-black uppercase ${compact ? "text-xs" : "text-sm"}`}><AlertTriangle className="h-4 w-4 shrink-0" />Observações do envio</p>
      {plain.map((n) => <p key={n.saleId} className={`mt-1 whitespace-pre-wrap break-words font-bold leading-snug ${compact ? "text-base" : "text-lg"}`}>{many && <span className="font-black">{n.label}: </span>}{n.text}</p>)}
    </div>}
  </div>;
}

/**
 * Confirmação antes de avançar um pedido com aviso de atenção: mostra o texto e exige marcar "Li o aviso e conferi a situação".
 * `ask` resolve na hora quando não há aviso. Renderize `dialog` uma vez na tela.
 */
export function useShippingAlertGate() {
  const [state, setState] = useState<{ notes: ShippingNote[]; action: string } | null>(null);
  const [read, setRead] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const close = useCallback((ok: boolean) => { resolver.current?.(ok); resolver.current = null; setState(null); setRead(false); }, []);
  const ask = useCallback((notes: ShippingNote[], action: string) => {
    const alerts = alertNotes(notes);
    if (!alerts.length) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => { resolver.current?.(false); resolver.current = resolve; setRead(false); setState({ notes: alerts, action }); });
  }, []);
  const dialog = <AlertDialog open={!!state} onOpenChange={(open) => { if (!open) close(false); }}>
    <AlertDialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto border-4 border-destructive">
      <AlertDialogHeader>
        <AlertDialogTitle className="flex items-center gap-2 text-xl font-black text-destructive"><AlertTriangle className="h-6 w-6 shrink-0" />{state && state.notes.length > 1 ? `${state.notes.length} pedidos têm aviso de atenção` : "Este pedido tem um aviso de atenção"}</AlertDialogTitle>
        <AlertDialogDescription className="text-base text-foreground">Leia antes de {state?.action}. Na dúvida, não continue e fale com o responsável.</AlertDialogDescription>
      </AlertDialogHeader>
      {state && <ShippingNotesBlock notes={state.notes} />}
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border-2 border-border p-3 text-base font-bold">
        <Checkbox className="h-6 w-6" checked={read} onCheckedChange={(v) => setRead(v === true)} aria-label="Li o aviso e conferi a situação" />
        Li o aviso e conferi a situação
      </label>
      <AlertDialogFooter>
        <Button variant="outline" onClick={() => close(false)}>Voltar</Button>
        <Button variant="destructive" disabled={!read} onClick={() => close(true)}>Continuar</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  return { ask, dialog };
}

export interface ShippingNoteTarget { saleId: string; label: string; text: string }
/** Só para administrador: escrever, editar e limpar a observação do envio de cada pedido do cartão. */
export function ShippingNoteEditDialog({ targets, open, onOpenChange, onSaved }: { targets: ShippingNoteTarget[]; open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<ShippingNoteEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const key = targets.map((t) => t.saleId).join(",");
  useEffect(() => {
    if (!open) return;
    setTexts(Object.fromEntries(targets.map((t) => [t.saleId, t.text])));
    let alive = true;
    loadShippingNoteEvents(targets.map((t) => t.saleId)).then((rows) => { if (alive) setHistory(rows); }).catch(() => { if (alive) setHistory([]); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);
  const changed = targets.filter((t) => (texts[t.saleId] ?? t.text).trim() !== t.text.trim());
  const save = async () => {
    if (busy || !changed.length) return;
    setBusy(true);
    try {
      for (const t of changed) await saveShippingNote(t.saleId, (texts[t.saleId] || "").trim());
      toast.success(changed.every((t) => !(texts[t.saleId] || "").trim()) ? "Aviso limpo" : "Aviso salvo");
      onSaved(); onOpenChange(false);
    } catch (e) { toast.error((e as { message?: string })?.message || "Não consegui salvar o aviso"); }
    finally { setBusy(false); }
  };
  return <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
    <DialogContent className="max-h-[92dvh] max-w-xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle className="text-xl font-black">Aviso do envio</DialogTitle>
        <DialogDescription>Aparece no cartão do pedido para toda a equipe. Com a marca de atenção (⚠️), vira faixa vermelha e pede confirmação antes de avançar.</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        {targets.map((t) => { const value = texts[t.saleId] ?? t.text; return <div key={t.saleId} className="space-y-2">
          <label htmlFor={`aviso-${t.saleId}`} className="text-sm font-bold">{t.label}</label>
          <Textarea id={`aviso-${t.saleId}`} rows={5} maxLength={2000} value={value} onChange={(e) => setTexts((cur) => ({ ...cur, [t.saleId]: e.target.value }))} placeholder="Escreva o aviso ou a observação do envio" />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!value.trim() || isAlertText(value)} onClick={() => setTexts((cur) => ({ ...cur, [t.saleId]: withAlertMark(value) }))}><AlertTriangle className="mr-1 h-4 w-4" />Marcar como aviso de atenção</Button>
            <Button type="button" size="sm" variant="outline" disabled={!value} onClick={() => setTexts((cur) => ({ ...cur, [t.saleId]: "" }))}>Limpar aviso</Button>
          </div>
        </div>; })}
        {history.length > 0 && <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
          <p className="text-xs font-bold uppercase text-muted-foreground">Histórico</p>
          <ul className="mt-1 space-y-1">{history.map((e, i) => <li key={i} className="break-words">{shippingNoteEventLabel(e)}{e.before ? <span className="text-muted-foreground"> — estava: “{e.before.length > 140 ? `${e.before.slice(0, 140)}…` : e.before}”</span> : null}</li>)}</ul>
        </div>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancelar</Button>
        <Button disabled={busy || !changed.length} onClick={() => void save()}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
