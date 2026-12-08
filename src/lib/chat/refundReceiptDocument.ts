import { openRefundReceipt } from "@/lib/refunds";

const REFUND_RECEIPT_PATH = /\/storage\/v1\/object\/(?:sign|public)\/refund-receipts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;

/** Reconhece o comprovante privado pelo caminho salvo, sem confiar em query string. */
export function refundReceiptIdFromDocumentUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname.match(REFUND_RECEIPT_PATH)?.[1] || null;
  } catch {
    return null;
  }
}

/**
 * Só intercepta comprovantes de estorno: o clique pede um link novo pelo caminho
 * autenticado já existente. Demais documentos seguem a navegação normal.
 */
export function handleRefundReceiptDocumentClick(
  event: { preventDefault: () => void },
  url: string | null | undefined,
  onError: () => void,
): boolean {
  const refundId = refundReceiptIdFromDocumentUrl(url);
  if (!refundId) return false;
  event.preventDefault();
  void openRefundReceipt(refundId).catch(onError);
  return true;
}
