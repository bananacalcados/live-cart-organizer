import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { canConfirmSend, checkTemplateNow, estimatedCost, setMarketingAuthorization, type GateCheck, type GateOrigin } from "@/lib/marketing/templateGate";
import { TemplateCategoryBadge } from "./TemplateCategoryBadge";

export interface TemplateGateConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  whatsappNumberId: string | null | undefined;
  templateName: string;
  language?: string | null;
  recipients: number;
  /** Disparo/fluxo já salvo. Sem origem (disparo novo), quem chama grava a autorização depois de criar. */
  origin?: GateOrigin | null;
  confirmLabel?: string;
  /** authorizeMarketing = administrador marcou a cobrança como marketing e a origem ainda não existia. */
  onConfirm: (result: { category: string | null; authorizeMarketing: boolean }) => void | Promise<void>;
}

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Resumo antes de enviar: confere de novo na Meta e mostra categoria, pessoas e custo estimado. */
export function TemplateGateConfirmDialog(p: TemplateGateConfirmProps) {
  const { isAdmin } = useIsAdmin(p.open);
  const [check, setCheck] = useState<GateCheck | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(async () => {
    setCheck(null); setError("");
    if (!p.whatsappNumberId || !p.templateName) {
      setCheck({ ok: false, allowed: false, category: null, status: null, failed: true, authorized: false, unitCostBrl: null,
        message: "Este disparo não tem instância ou modelo definido." });
      return;
    }
    setCheck(await checkTemplateNow({ whatsappNumberId: p.whatsappNumberId, templateName: p.templateName, language: p.language, origin: p.origin }));
  }, [p.whatsappNumberId, p.templateName, p.language, p.origin?.kind, p.origin?.id]);

  useEffect(() => { if (p.open) { setAck(false); void run(); } }, [p.open, run]);

  const verdict = canConfirmSend({ check, acknowledged: ack, isAdmin });
  const isMarketing = String(check?.category || "").toUpperCase() === "MARKETING" && check?.status === "APPROVED";
  const cost = check ? estimatedCost(p.recipients, check.unitCostBrl) : null;

  const confirm = async () => {
    if (!verdict.ok || !check) return;
    setBusy(true); setError("");
    try {
      let authorizeLater = false;
      if (verdict.needsAuthorization) {
        if (p.origin) {
          const err = await setMarketingAuthorization(p.origin, p.templateName, true);
          if (err) { setError(err); return; }
        } else authorizeLater = true;
      }
      await p.onConfirm({ category: check.category, authorizeMarketing: authorizeLater });
      p.onOpenChange(false);
    } finally { setBusy(false); }
  };

  return (
    <Dialog open={p.open} onOpenChange={(o) => { if (!busy) p.onOpenChange(o); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" />Conferência do modelo na Meta</DialogTitle>
          <DialogDescription>A categoria abaixo foi lida agora na Meta; é por ela que o envio será cobrado.</DialogDescription>
        </DialogHeader>

        {!check ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Conferindo a categoria na Meta…</div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="rounded-md border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Modelo</span>
                <span className="font-medium truncate">{p.templateName}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Categoria atual</span>
                {check.failed ? <span className="text-destructive">não conferida</span> : <TemplateCategoryBadge category={check.category} />}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Pessoas</span>
                <span className="font-medium">{p.recipients.toLocaleString("pt-BR")}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Custo estimado</span>
                <span className="font-medium">{cost == null ? "—" : `${brl(cost)}${check.unitCostBrl != null ? ` (${brl(check.unitCostBrl)} por mensagem)` : ""}`}</span>
              </div>
            </div>

            {(check.failed || (!isMarketing && !verdict.ok)) && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{verdict.reason}</span>
              </div>
            )}

            {isMarketing && (
              <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3">
                <p className="text-destructive font-medium">Este modelo é MARKETING na Meta. O envio será cobrado como marketing.</p>
                {!check.authorized && !isAdmin ? (
                  <p role="alert" className="text-destructive">Só um administrador pode autorizar o envio como marketing.</p>
                ) : (
                  <label className="flex items-start gap-2 cursor-pointer">
                    <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} aria-label="Entendo que será cobrado como marketing" />
                    <span>Entendo que será cobrado como marketing{check.authorized ? "" : " e autorizo este envio"}.</span>
                  </label>
                )}
              </div>
            )}
            {error && <p role="alert" className="text-destructive">{error}</p>}
          </div>
        )}

        <DialogFooter className="gap-2">
          {check?.failed && <Button variant="outline" onClick={() => void run()} disabled={busy}><RefreshCw className="h-3.5 w-3.5 mr-1" />Conferir de novo</Button>}
          <Button variant="outline" onClick={() => p.onOpenChange(false)} disabled={busy}>Cancelar</Button>
          <Button onClick={() => void confirm()} disabled={!verdict.ok || busy}>
            {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}{p.confirmLabel || "Confirmar envio"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
