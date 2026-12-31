import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { POSWhatsAppCheckoutDialog } from "@/components/pos/POSWhatsAppCheckoutDialog";

const title = "BG50594 Bolsa Miu Miu Missy - Marrom m";
const barcode = "7891875270352";
const h = vi.hoisted(() => ({
  photo: { thumb: "https://fotos.test/thumb.jpg", medium: "https://fotos.test/medium.jpg", full: "https://fotos.test/full.jpg" },
  keys: [] as string[][],
}));

vi.mock("@/hooks/useItemPhotos", () => ({
  useItemPhotos: (keys: string[]) => {
    h.keys.push(keys);
    return { enabled: true, get: (key: string) => key === "7891875270352" ? h.photo : null };
  },
}));
vi.mock("@/hooks/usePurchaseBan", () => ({ usePurchaseBan: () => ({ ban: null, refetch: vi.fn() }) }));
vi.mock("@/lib/saleCashback", () => ({ listPhoneCashbacks: vi.fn(async () => []), setSaleCashback: vi.fn(), cashbackReachesMin: vi.fn() }));
vi.mock("@/lib/vouchers", () => ({ listAvailableVouchers: vi.fn(async () => []), setTargetVoucher: vi.fn() }));
vi.mock("@/components/checkout/SplitPaymentSetupButton", () => ({ SplitPaymentSetupButton: () => null }));
vi.mock("@/components/pos/LinkInstallmentRuleFields", () => ({ default: () => null }));
vi.mock("@/lib/installmentRules", () => ({ buildLinkInstallmentRule: () => ({}) }));
vi.mock("@/lib/pos/posWhatsappSend", () => ({ posSendText: vi.fn() }));
vi.mock("@/lib/posCustomerResolve", () => ({ materializePosCustomer: vi.fn(), loadKnownCustomerByPhone: vi.fn(), mergeKnownCustomer: vi.fn(() => ({})) }));
vi.mock("@/components/chat/PurchaseBanControls", () => ({ PurchaseBanBanner: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const query: any = {
    select: () => query,
    order: () => query,
    range: () => query,
    or: () => query,
    ilike: () => query,
    then: (resolve: any, reject: any) => Promise.resolve({
      data: [{ name: title, variant: "", size: "m", color: "Marrom", sku: `100925-MARROM-m`, barcode, price: "359.99", stock: 2, image_url: null, store_id: "store" }],
      error: null,
    }).then(resolve, reject),
  };
  return { supabase: { from: () => query } };
});

describe("miniaturas no checkout do WhatsApp do PDV", () => {
  it("mostra a foto por cor na busca e no carrinho", async () => {
    render(<POSWhatsAppCheckoutDialog embedded open onOpenChange={vi.fn()} storeId="store" phone="5511999999999" sendVia="uazapi" selectedNumberId="number" />);

    expect(await screen.findByText(title, { exact: true })).toBeInTheDocument();
    const listThumb = await screen.findByRole("button", { name: `Ampliar foto ${title}` });
    expect(listThumb.querySelector("img")).toHaveAttribute("src", h.photo.thumb);
    expect(h.keys.some((keys) => keys.includes(barcode))).toBe(true);

    fireEvent.click(screen.getByText(title, { exact: true }));
    expect(await screen.findAllByRole("button", { name: `Ampliar foto ${title}` })).toHaveLength(2);
  });
});
