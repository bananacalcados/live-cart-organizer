import { useState } from "react";
import { Check, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import {
  formatLivePhone, liveOtherPhoneLabel, liveOtherPhoneList, liveOtherPhones,
  removeLiveCustomerPhone, setLiveCustomerPhone, type LiveOtherPhone,
} from "@/lib/liveCustomerPhones";

interface Props {
  customerId: string;
  orderId?: string | null;
  /** Número em que a conversa acontece (customers.whatsapp). */
  principal?: string | null;
  otherPhones?: unknown;
  /** WhatsApp que está na ficha do pedido, quando diferente do da conversa. */
  fichaPhone?: string | null;
  /** Avisa a ficha para acompanhar o número novo. */
  onPrincipalChange?: (phone: string) => void;
}

/** Mantém os cartões e o chat da live no número novo sem esperar a próxima conferência. */
function patchStore(customerId: string, phone: string, others: LiveOtherPhone[]) {
  useDbOrderStore.setState((state) => ({
    orders: state.orders.map((o) => o.customer_id === customerId && o.customer
      ? { ...o, customer: { ...o.customer, whatsapp: phone, other_phones: others.length ? others : null } as typeof o.customer }
      : o),
  }));
}

/** Telefones da cliente na live: o da conversa (editável) e os outros guardados (usar ou excluir). */
export function LivePhonesBox({ customerId, orderId, principal, otherPhones, fichaPhone, onPrincipalChange }: Props) {
  const [current, setCurrent] = useState<{ phone: string; others: LiveOtherPhone[] } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const phone = current?.phone ?? (principal || "");
  const saved = current?.others ?? liveOtherPhones(otherPhones);
  const others = liveOtherPhoneList(phone, saved, fichaPhone);

  const change = async (next: string) => {
    setBusy(true);
    try {
      const result = await setLiveCustomerPhone(customerId, next, orderId);
      setCurrent({ phone: result.phone, others: result.other_phones });
      patchStore(customerId, result.phone, result.other_phones);
      onPrincipalChange?.(result.phone);
      setEditing(false);
      toast.success(`A conversa agora é com ${formatLivePhone(result.phone)}.${result.previous && result.previous !== result.phone ? " O número anterior ficou guardado." : ""}`);
      if (result.shared_with.length) toast.warning(`Esse número também está em ${result.shared_with.join(", ")}. Confira se é a mesma pessoa.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível trocar o número.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (target: string) => {
    setBusy(true);
    try {
      const list = await removeLiveCustomerPhone(customerId, target);
      setCurrent({ phone, others: list });
      patchStore(customerId, phone, list);
      toast.success("Número excluído.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível excluir o número.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-3 rounded-md border px-3 py-2 text-sm space-y-2">
      <p className="font-semibold">Telefones da cliente</p>
      {editing ? (
        <div className="flex items-center gap-2">
          <Input autoFocus value={draft} inputMode="numeric" maxLength={16} placeholder="(00) 00000-0000" aria-label="Novo número da conversa"
            onChange={(e) => setDraft(formatLivePhone(e.target.value) || e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => { if (e.key === "Enter" && !busy) change(draft); }} />
          <Button size="sm" disabled={busy || draft.replace(/\D/g, "").length < 10} onClick={() => change(draft)}><Check className="h-4 w-4" />Salvar</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)} aria-label="Cancelar"><X className="h-4 w-4" /></Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium">{phone ? formatLivePhone(phone) : "Sem número"}</p>
            <p className="text-xs text-muted-foreground">Número da conversa</p>
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDraft(formatLivePhone(phone)); setEditing(true); }}>
            <Pencil className="h-3.5 w-3.5" />{phone ? "Editar" : "Informar"}
          </Button>
        </div>
      )}
      {others.map((item) => (
        <div key={item.phone} className="flex items-center justify-between gap-2 border-t pt-2">
          <div className="min-w-0">
            <p className="font-medium">{formatLivePhone(item.phone)}</p>
            <p className="text-xs text-muted-foreground">{liveOtherPhoneLabel(item.source)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => change(item.phone)}>Usar na conversa</Button>
            {item.source !== "ficha" && (
              <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => remove(item.phone)} aria-label={`Excluir ${formatLivePhone(item.phone)}`}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
