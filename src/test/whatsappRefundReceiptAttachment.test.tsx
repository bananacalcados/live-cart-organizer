import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { WhatsAppMediaAttachment } from "@/components/chat/WhatsAppMediaAttachment";
import { openRefundReceipt } from "@/lib/refunds";

vi.mock("@/lib/refunds", () => ({ openRefundReceipt: vi.fn() }));

const ID = "6a02eecd-7de6-4153-ad75-27d0e07814de";
const EXPIRED_URL = `https://backend.example/storage/v1/object/sign/refund-receipts/${ID}/comprovante.pdf?token=expirado`;

describe("abertura de PDF no histórico compartilhado do desktop", () => {
  beforeEach(() => vi.mocked(openRefundReceipt).mockReset().mockResolvedValue());

  it("não carrega o endereço vencido no preview e renova o link ao clicar", () => {
    const { container, getByRole } = render(
      <WhatsAppMediaAttachment mediaUrl={EXPIRED_URL} mediaType="document" message="Comprovante de estorno" />,
    );
    expect(container.querySelector("iframe")).toBeNull();
    fireEvent.click(getByRole("link", { name: /Abrir/ }));
    expect(openRefundReceipt).toHaveBeenCalledWith(ID);
  });

  it("mantém o preview e a abertura direta de outros PDFs", () => {
    const url = "https://backend.example/storage/v1/object/public/whatsapp-media/documento.pdf";
    const { container } = render(<WhatsAppMediaAttachment mediaUrl={url} mediaType="document" message="Outro documento" />);
    expect(container.querySelector("iframe")).toHaveAttribute("src", url);
    expect(container.querySelector("a")).toHaveAttribute("href", url);
    expect(openRefundReceipt).not.toHaveBeenCalled();
  });
});
