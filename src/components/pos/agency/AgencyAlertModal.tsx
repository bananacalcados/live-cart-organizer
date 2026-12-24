import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { agencyAlertName, agencyElapsedLabel, nextModalAlert, type AgencyAlert } from "@/lib/pos/agencyAlerts";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";

function beep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.28, 0.56].forEach((at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = "square"; osc.frequency.value = 940;
      gain.gain.setValueAtTime(0.14, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.2);
      osc.start(ctx.currentTime + at); osc.stop(ctx.currentTime + at + 0.2);
    });
    setTimeout(() => { void ctx.close(); }, 1200);
  } catch { /* som é opcional */ }
}

/**
 * Aviso na tela (com som) para qualquer pessoa da equipe com o PDV aberto: cliente na agência e o código
 * da reversa não foi aceito. Volta a cada 2 min enquanto ninguém assumir; some para todos quando alguém assume.
 */
export function AgencyAlertModal({ onAttend }: { onAttend: (alert: AgencyAlert) => void }) {
  const init = useAgencyAlertStore((s) => s.init);
  const alerts = useAgencyAlertStore((s) => s.alerts);
  const snoozedUntil = useAgencyAlertStore((s) => s.snoozedUntil);
  const muted = useAgencyAlertStore((s) => s.muted);
  const setMuted = useAgencyAlertStore((s) => s.setMuted);
  const snooze = useAgencyAlertStore((s) => s.snooze);
  const claim = useAgencyAlertStore((s) => s.claim);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => init(), [init]);

  const waiting = alerts.filter((a) => a.status === "aberto");
  // Relógio local (sem consulta): reavalia a pausa de 2 min e o "há X min".
  useEffect(() => {
    if (!waiting.length) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(id);
  }, [waiting.length]);

  const current = nextModalAlert(alerts, snoozedUntil, now);
  const shownKey = current ? `${current.id}:${snoozedUntil[current.id] ?? 0}` : null;
  useEffect(() => {
    if (shownKey && !muted) beep();
  }, [shownKey, muted]);

  if (!current) return null;

  const take = async (attend: boolean) => {
    if (busy) return;
    setBusy(true);
    const r = await claim(current.id);
    setBusy(false);
    if (r.error) { toast.error(`Não foi possível registrar: ${r.error}`); return; }
    if (!r.ok && r.by) toast.info(`${r.by} já assumiu este atendimento.`);
    if (attend) onAttend(current);
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) snooze(current.id); }}>
      <DialogContent className="max-w-md border-2 border-red-600">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-600">
            <AlertTriangle className="h-5 w-5" /> NA AGÊNCIA AGORA
          </DialogTitle>
          <DialogDescription>
            A cliente está nos Correios e o código da reversa não foi aceito. Atenda agora.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 rounded-md bg-red-50 p-3 text-sm dark:bg-red-950/40">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-base font-bold">{agencyAlertName(current)}</p>
              <p className="text-xs text-muted-foreground">
                {current.instance_label ? `Instância: ${current.instance_label}` : "Instância não identificada"}
              </p>
            </div>
            <span className="shrink-0 rounded bg-red-600 px-2 py-0.5 text-xs font-bold text-white">{agencyElapsedLabel(current.detected_at, now)}</span>
          </div>
          <p className="whitespace-pre-wrap break-words rounded bg-background p-2 text-sm">{current.last_message || current.excerpt}</p>
          {waiting.length > 1 && (
            <p className="text-xs font-semibold text-red-700 dark:text-red-300">
              + {waiting.length - 1} outra{waiting.length > 2 ? "s" : ""} cliente{waiting.length > 2 ? "s" : ""} esperando na linha de Suporte
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Button className="flex-1 bg-red-600 font-bold hover:bg-red-700" disabled={busy} onClick={() => take(true)}>Atender agora</Button>
          <Button variant="outline" className="flex-1 font-bold" disabled={busy} onClick={() => take(false)}>Assumi</Button>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} />
          Sem som neste computador (ex.: o da live)
        </label>
        <p className="text-[11px] text-muted-foreground">Fechar sem assumir: o aviso volta em 2 minutos, para toda a equipe.</p>
      </DialogContent>
    </Dialog>
  );
}
