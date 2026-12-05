import { useState } from "react";
import { AlertTriangle, ExternalLink, MessageCircle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { reuseLiveRegistration, type LiveRegistrationGate } from "@/lib/liveRegistrationGate";
import { toast } from "sonner";

interface Props {
  gate: LiveRegistrationGate | null;
  whatsapp?: string | null;
  onOpenChange: (open: boolean) => void;
  onOverride: () => Promise<void>;
  onReused?: () => Promise<void>;
  onOpenPendingOrder: (orderId: string) => void;
}

export function RegistrationGateDialog({ gate, whatsapp, onOpenChange, onOverride, onReused, onOpenPendingOrder }: Props) {
  const [busy, setBusy] = useState(false);
  const digits = (whatsapp || "").replace(/\D/g, "");
  const fullPhone = digits && (digits.length <= 11 ? `55${digits}` : digits);

  const override = async () => {
    if (busy) return;
    setBusy(true);
    try { await onOverride(); } finally { setBusy(false); }
  };

  const reuse = async () => {
    const orderId = gate?.reusable_registration?.order_id;
    if (busy || !orderId || !onReused) return;
    setBusy(true);
    try { await reuseLiveRegistration(orderId); await onReused(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Confira com a cliente: não foi possível usar o cadastro."); }
    finally { setBusy(false); }
  };

  return (
    <AlertDialog open={!!gate} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-xl border-2 border-destructive">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-xl text-destructive">
            <AlertTriangle className="h-7 w-7 shrink-0" /> CADASTRO PENDENTE — NÃO MONTE O CARRINHO
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-3 text-base text-foreground">
            <strong className="block rounded-md bg-destructive px-3 py-3 text-center text-lg font-black uppercase leading-snug text-destructive-foreground">
              Avise na live: o carrinho só sai depois do cadastro
            </strong>
            {!!gate?.past_count && (
              <span className="block">
                Essa cliente tem <strong>{gate.past_count}</strong> pedido{gate.past_count === 1 ? "" : "s"} de outras lives com cadastro incompleto. Isso vale inclusive para pedidos cancelados e vencidos.
              </span>
            )}
            {gate?.current_incomplete && (
              <span className="block font-semibold text-destructive">O cadastro deste carrinho também está incompleto: não adicione mais itens.</span>
            )}
            {gate?.reusable_registration?.available && <span className="block font-semibold text-primary">Ela já confirmou um cadastro completo, nesta live ou em uma anterior. Você pode usar esse cadastro neste pedido. Confira o endereço de entrega com ela.</span>}
            {gate?.reusable_registration?.conflict && <span className="block font-semibold text-destructive">Há informações diferentes nos cadastros: confira com a cliente antes de continuar.</span>}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {!!gate?.pending_orders?.length && (
          <div className="max-h-48 space-y-2 overflow-y-auto rounded-md border bg-muted/30 p-3">
            {gate.pending_orders.slice(0, 5).map((order) => (
              <div key={order.order_id} className="flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold">{order.event_name} · #{order.order_id.slice(-6)}</p>
                  <p className="text-xs text-muted-foreground">{order.reason} · {new Date(order.created_at).toLocaleDateString("pt-BR")} · {order.stage}</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => onOpenPendingOrder(order.order_id)}>
                  Abrir <ExternalLink className="ml-1 h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        {fullPhone && (
          <Button type="button" variant="outline" asChild className="w-full">
            <a href={`https://wa.me/${fullPhone}`} target="_blank" rel="noreferrer">
              <MessageCircle className="mr-2 h-4 w-4" /> Abrir WhatsApp da cliente
            </a>
          </Button>
        )}

        <AlertDialogFooter className="gap-2">
          {gate?.reusable_registration?.available && onReused && <Button disabled={busy} className="h-auto whitespace-normal" onClick={() => void reuse()}>{busy ? "Usando cadastro…" : "Usar o cadastro que ela já fez"}</Button>}
          <AlertDialogCancel disabled={busy}>Voltar e completar o cadastro</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={busy}
            onClick={(event) => { event.preventDefault(); void override(); }}
          >
            {busy ? "Liberando…" : "Liberar mesmo assim"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
