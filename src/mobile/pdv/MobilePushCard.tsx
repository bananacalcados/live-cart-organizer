import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Bell, BellOff, Loader2, Share, SquarePlus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { activatePush, deactivatePush, deviceState, pushSupport, sendTestPush, setPushPaused } from "@/lib/push/posMobilePush";
import { toast } from "sonner";

/** "Ativar notificações" card used in WhatsApp and Mais. compact=true hides itself once the device is active. */
export function MobilePushCard({ storeId, sellerId, compact = false }: { storeId: string; sellerId: string | null; compact?: boolean }) {
  const support = pushSupport();
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["m-pdv-push-state"], enabled: support === "ok", staleTime: 5 * 60_000, queryFn: deviceState });
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["m-pdv-push-state"] }); if (ok) toast.success(ok); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  if (support === "unsupported") return compact ? null : <p className="rounded-lg border p-4 text-sm text-muted-foreground">Este navegador não recebe avisos. Use o Chrome no Android.</p>;
  if (support === "ios-install") return (
    <div className="space-y-2 rounded-lg border p-4 text-sm">
      <p className="flex items-center gap-2 font-semibold"><Bell className="h-5 w-5" />Avisos no iPhone</p>
      <p>No iPhone, os avisos só funcionam com o PDV na tela de início:</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>Abra esta página no <b>Safari</b>.</li>
        <li>Toque em <Share className="inline h-4 w-4" /> <b>Compartilhar</b>.</li>
        <li>Toque em <SquarePlus className="inline h-4 w-4" /> <b>Adicionar à Tela de Início</b>.</li>
        <li>Abra o ícone <b>Banana Gestor</b> na tela de início, entre no PDV e toque em <b>Ativar notificações</b>.</li>
      </ol>
    </div>
  );
  const s = state.data;
  if (state.isLoading) return compact ? null : <Loader2 className="mx-auto h-5 w-5 animate-spin" />;
  if (!s?.registered) {
    if (compact && Notification.permission === "denied") return null;
    return (
      <div className="space-y-2 rounded-lg border p-3">
        <Button className="h-12 w-full" disabled={busy || !sellerId} onClick={() => sellerId && run(() => activatePush(storeId, sellerId), "Avisos ativados neste aparelho")}>
          {busy ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <Bell className="mr-2 h-5 w-5" />}Ativar notificações
        </Button>
        {!sellerId && <p className="text-xs text-muted-foreground">Escolha a vendedora primeiro.</p>}
        {Notification.permission === "denied" && <p className="text-xs text-destructive">As notificações estão bloqueadas no navegador. Libere em Configurações do site → Notificações.</p>}
      </div>
    );
  }
  if (compact) return null;
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="flex items-center gap-2 font-semibold"><Bell className="h-5 w-5" />Avisos de mensagem nova</p>
      {s.store_id !== storeId && <p className="text-xs text-muted-foreground">Ativado para outra loja. Toque em "Ativar nesta loja" para trocar.</p>}
      {!s.store_has_hours && <p className="text-xs text-amber-700">Esta loja ainda não tem horário cadastrado: nenhum aviso será enviado até o admin cadastrar.</p>}
      {!s.switch_on && <p className="text-xs text-muted-foreground">Os avisos ainda estão desligados no sistema. Seu aparelho já fica pronto.</p>}
      <label className="flex min-h-12 items-center justify-between gap-3">
        <span className="flex items-center gap-2">{s.paused ? <BellOff className="h-5 w-5" /> : <Bell className="h-5 w-5" />}Pausar notificações</span>
        <Switch checked={!!s.paused} disabled={busy} onCheckedChange={(v) => run(() => setPushPaused(v), v ? "Avisos pausados" : "Avisos retomados")} />
      </label>
      {(s.store_id !== storeId || s.seller_id !== sellerId) && sellerId && <Button variant="outline" className="h-12 w-full" disabled={busy} onClick={() => run(() => activatePush(storeId, sellerId), "Aparelho atualizado")}>Ativar nesta loja/vendedora</Button>}
      <details className="rounded-md bg-muted p-2 text-xs"><summary className="cursor-pointer font-medium">Aviso não aparece em cima da tela? (Android)</summary><ol className="mt-1 list-decimal space-y-0.5 pl-4"><li>Abra Configurações do Android → Apps → Chrome → Notificações.</li><li>Em Sites, toque em checkout.bananacalcados.com.br.</li><li>Ligue "Aparecer na tela" (ou Prioridade alta/Urgente) e escolha um som.</li><li>Toque em "Enviar aviso de teste" para conferir.</li></ol><p className="mt-1">Se instalou o PDV na tela inicial, o ajuste fica em Configurações → Apps → Banana Gestor → Notificações. O site não consegue ligar isso sozinho.</p></details>
      <Button variant="outline" className="h-12 w-full" disabled={busy} onClick={() => run(sendTestPush, "Aviso de teste enviado para este aparelho")}>Enviar aviso de teste (só para mim)</Button>
      <Button variant="ghost" className="h-12 w-full text-destructive" disabled={busy} onClick={() => run(deactivatePush, "Aparelho desativado")}><Trash2 className="mr-2 h-4 w-4" />Desativar este aparelho</Button>
    </div>
  );
}
