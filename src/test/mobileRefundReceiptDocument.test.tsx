import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { MobileWhatsappMessages } from "@/mobile/pdv/whatsapp/MobileWhatsappMessages";
import { openRefundReceipt } from "@/lib/refunds";

vi.mock("@/lib/refunds", () => ({ openRefundReceipt: vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    getVirtualItems: () => [{ key: "message-1", index: 0, start: 0 }],
    getTotalSize: () => 100,
    measureElement: vi.fn(),
    scrollToIndex: vi.fn(),
  }),
}));
vi.mock("@/hooks/chat/useStatusQuotes", () => ({ useStatusQuotes: () => ({}) }));
vi.mock("@/mobile/pdv/whatsapp/MobileReplyGesture", () => ({
  MobileReplyGesture: ({ children }: { children: React.ReactNode }) => children,
}));

const ID = "6a02eecd-7de6-4153-ad75-27d0e07814de";
const message = {
  id: "message-1",
  phone: "5500000000000",
  message: "Comprovante de estorno",
  direction: "outgoing",
  created_at: "2026-12-08T00:54:17Z",
  media_type: "document",
  media_url: `https://backend.example/storage/v1/object/sign/refund-receipts/${ID}/comprovante.pdf?token=expirado`,
  status: "sent",
  is_group: false,
  whatsapp_number_id: "instance-1",
  sender_name: "Sistema",
  sender_phone: null,
  message_id: null,
  sender_user_id: null,
  quoted_message_id: null,
  template_payload: null,
};

describe("abertura do comprovante no WhatsApp mobile", () => {
  beforeEach(() => vi.mocked(openRefundReceipt).mockReset().mockResolvedValue());

  it("o toque no documento antigo usa a renovação autenticada", () => {
    const { getByRole } = render(
      <MobileWhatsappMessages
        messages={[message as any]}
        attempts={[]}
        older={false}
        loading={false}
        loadOlder={vi.fn()}
        quote={vi.fn()}
        retry={vi.fn()}
        readOriginal={vi.fn()}
      />,
    );
    fireEvent.click(getByRole("link", { name: "Abrir documento" }));
    expect(openRefundReceipt).toHaveBeenCalledWith(ID);
  });
});
