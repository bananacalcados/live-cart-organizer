import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FileSignature, Loader2, Paperclip, Eye } from "lucide-react";
import type { ExpOrder } from "@/lib/pos/expedition";
import {
  attachSignedReceipt, deliveryReceiptFromOrder, deliveryReceiptKind, printDeliveryReceipt, signedReceiptUrl,
} from "@/lib/pos/deliveryReceipt";

/** Concluídos: reimprimir o comprovante de retirada/entrega e anexar a foto do documento assinado. */
export function ExpDeliveryReceiptActions({ order, storeName, onChanged, ownWindow }: { order: ExpOrder; storeName?: string; onChanged?: () => void; /** Celular: comprovante abre numa aba própria para imprimir. */ ownWindow?: boolean }) {
  const kind = deliveryReceiptKind(order);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [localPath, setLocalPath] = useState<string | null>(null);
  if (!kind) return null;
  const path = localPath || order.delivery_receipt_path || null;
  const saleIds = order.group_order_ids?.length ? order.group_order_ids : [order.id];

  const print = () => {
    try { printDeliveryReceipt(deliveryReceiptFromOrder(order, kind, { storeName }), { ownWindow }); }
    catch (e: any) { toast.error(e.message || "Erro ao imprimir o comprovante"); }
  };
  const upload = async (file?: File | null) => {
    if (!file || busy) return;
    setBusy(true);
    try {
      setLocalPath(await attachSignedReceipt(saleIds, file));
      toast.success("Comprovante assinado anexado");
      onChanged?.();
    } catch (e: any) {
      toast.error(e.message || "Erro ao anexar o comprovante");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  const view = async () => {
    if (!path) return;
    const tab = window.open("", "_blank");
    try {
      const url = await signedReceiptUrl(path);
      if (tab) tab.location.href = url; else window.location.href = url;
    } catch (e: any) {
      tab?.close();
      toast.error(e.message || "Erro ao abrir o comprovante");
    }
  };

  return (
    <span className="contents" onClick={(e) => e.stopPropagation()}>
      <Button size="lg" variant="outline" className="border-2 text-base font-black" onClick={print}
        title={kind === "retirada" ? "Imprimir o comprovante de retirada na loja (meia folha A4)" : "Imprimir o comprovante de entrega por mototaxista (meia folha A4)"}>
        <FileSignature className="h-5 w-5 mr-1" /> IMPRIMIR COMPROVANTE
      </Button>
      <input ref={input} type="file" accept="image/*,application/pdf" className="hidden" aria-label="Foto do comprovante assinado"
        onChange={(e) => void upload(e.target.files?.[0])} />
      {path && (
        <Button size="lg" variant="outline" className="border-2 border-exp-done text-exp-done text-base font-black" onClick={view}
          title="Abrir a foto do comprovante assinado">
          <Eye className="h-5 w-5 mr-1" /> VER ASSINADO
        </Button>
      )}
      <Button size="lg" variant="outline" className="border-2 text-base font-black" disabled={busy} onClick={() => input.current?.click()}
        title="Anexar a foto do comprovante assinado pela cliente">
        {busy ? <Loader2 className="h-5 w-5 mr-1 animate-spin" /> : <Paperclip className="h-5 w-5 mr-1" />}
        {path ? "TROCAR FOTO" : "ANEXAR ASSINADO"}
      </Button>
    </span>
  );
}
