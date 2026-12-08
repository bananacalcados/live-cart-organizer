import { beforeEach, describe, expect, it, vi } from "vitest";
import { openRefundReceipt } from "@/lib/refunds";
import { handleRefundReceiptDocumentClick, refundReceiptIdFromDocumentUrl } from "@/lib/chat/refundReceiptDocument";

vi.mock("@/lib/refunds", () => ({ openRefundReceipt: vi.fn() }));

const ID = "6a02eecd-7de6-4153-ad75-27d0e07814de";
const EXPIRED_URL = `https://backend.example/storage/v1/object/sign/refund-receipts/${ID}/comprovante.pdf?token=expirado`;

describe("comprovante de estorno no histórico do chat", () => {
  beforeEach(() => vi.mocked(openRefundReceipt).mockReset().mockResolvedValue());

  it("reconhece links assinados antigos e o caminho público legado", () => {
    expect(refundReceiptIdFromDocumentUrl(EXPIRED_URL)).toBe(ID);
    expect(refundReceiptIdFromDocumentUrl(`https://backend.example/storage/v1/object/public/refund-receipts/${ID}/comprovante.pdf`)).toBe(ID);
  });

  it("o clique num link antigo pede uma nova abertura autenticada", () => {
    const event = { preventDefault: vi.fn() };
    const onError = vi.fn();
    expect(handleRefundReceiptDocumentClick(event, EXPIRED_URL, onError)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(openRefundReceipt).toHaveBeenCalledWith(ID);
    expect(onError).not.toHaveBeenCalled();
  });

  it("não desvia documentos de outros espaços nem caminhos escondidos na query", () => {
    const other = `https://backend.example/storage/v1/object/sign/whatsapp-media/${ID}/documento.pdf?token=abc`;
    const hidden = `https://backend.example/arquivo.pdf?next=/storage/v1/object/sign/refund-receipts/${ID}/comprovante.pdf`;
    for (const url of [other, hidden]) {
      const event = { preventDefault: vi.fn() };
      expect(handleRefundReceiptDocumentClick(event, url, vi.fn())).toBe(false);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(openRefundReceipt).not.toHaveBeenCalled();
  });

  it("não aceita identificador inválido e informa falha da renovação", async () => {
    expect(refundReceiptIdFromDocumentUrl("https://backend.example/storage/v1/object/sign/refund-receipts/nao-e-uuid/comprovante.pdf")).toBeNull();
    vi.mocked(openRefundReceipt).mockRejectedValueOnce(new Error("falha"));
    const onError = vi.fn();
    handleRefundReceiptDocumentClick({ preventDefault: vi.fn() }, EXPIRED_URL, onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  });
});
