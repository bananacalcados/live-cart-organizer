import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrderTrackingLinkActions } from "@/components/pos/OrderTrackingLinkActions";
import { setShipmentIncident } from "@/lib/shipmentTracking";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useConversationInstance", () => ({
  useConversationInstance: () => ({ effectiveNumberId: null }),
}));
vi.mock("@/lib/shipmentTracking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/shipmentTracking")>();
  return {
    ...actual,
    getShipmentTracking: vi.fn().mockResolvedValue({
      trackingCode: "BCTESTE1",
      realTrackingCode: "AA123456789BR",
      incidentType: "atraso_rota",
      incidentAt: "2026-12-03T16:58:25.837Z",
      fulfillment: "carrier",
    }),
    setShipmentIncident: vi.fn().mockResolvedValue(undefined),
  };
});

describe("edição da data do aviso no pedido", () => {
  beforeEach(() => vi.mocked(setShipmentIncident).mockClear());

  it("abre pelo aviso atual e salva uma data passada", async () => {
    render(<OrderTrackingLinkActions saleId="sale-1" />);

    const trigger = await screen.findByRole("button", { name: "Atraso na rota" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByText("Alterar data do aviso"));

    const input = await screen.findByLabelText("Data e hora do problema");
    fireEvent.change(input, { target: { value: "2026-11-28T13:45" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar data" }));

    await waitFor(() => expect(setShipmentIncident).toHaveBeenCalledWith(
      "sale-1",
      "atraso_rota",
      new Date("2026-11-28T13:45").toISOString(),
    ));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
