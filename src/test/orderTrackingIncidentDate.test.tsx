import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrderTrackingLinkActions } from "@/components/pos/OrderTrackingLinkActions";
import { saveShipmentIncidents } from "@/lib/shipmentTracking";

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
      incidents: [
        { id: "a", type: "atraso_rota", at: "2026-12-03T16:58:25.837Z" },
        { id: "b", type: "greve_correios", at: "2026-12-02T10:00:00.000Z" },
      ],
      fulfillment: "carrier",
    }),
    saveShipmentIncidents: vi.fn().mockImplementation(async (_id: string, list: unknown) => list),
  };
});

describe("edição da data do aviso no pedido", () => {
  beforeEach(() => vi.mocked(saveShipmentIncidents).mockClear());

  it("abre pelo aviso atual e salva uma data passada", async () => {
    render(<OrderTrackingLinkActions saleId="sale-1" />);

    const trigger = await screen.findByRole("button", { name: /Atraso na rota/ });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(await screen.findByText("Alterar data do aviso"));

    const input = await screen.findByLabelText("Data e hora do problema");
    fireEvent.change(input, { target: { value: "2026-11-28T13:45" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar data" }));

    await waitFor(() => expect(saveShipmentIncidents).toHaveBeenCalledWith("sale-1", [
      { id: "a", type: "atraso_rota", at: new Date("2026-11-28T13:45").toISOString() },
      { id: "b", type: "greve_correios", at: "2026-12-02T10:00:00.000Z" },
    ]));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("mostra os dois avisos e permite adicionar um terceiro", async () => {
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    expect(await screen.findByRole("button", { name: /Greve dos Correios/ })).toBeInTheDocument();
    const addBtn = screen.getByRole("button", { name: "+ Aviso" });
    fireEvent.keyDown(addBtn, { key: "ArrowDown" });
    fireEvent.click(await screen.findByText("Extraviado"));
    await waitFor(() => expect(saveShipmentIncidents).toHaveBeenCalled());
    const list = vi.mocked(saveShipmentIncidents).mock.calls[0][1];
    expect(list.map((i) => i.type)).toEqual(["atraso_rota", "greve_correios", "extraviado"]);
  });
});
