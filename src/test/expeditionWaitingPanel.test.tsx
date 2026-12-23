import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), fetchOrders: vi.fn(), toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc } }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/hooks/useItemPhotos", () => ({ useItemPhotos: () => ({ enabled: false, get: () => undefined }) }));
vi.mock("@/components/pos/expedition/ExpGradeReport", () => ({ ExpGradeReport: () => null }));
vi.mock("@/lib/pos/expedition", async (orig) => ({ ...(await orig<typeof import("@/lib/pos/expedition")>()), fetchExpeditionOrders: h.fetchOrders }));

import { ExpWaitingPanel, waitingSinceText } from "@/components/pos/expedition/ExpWaitingPanel";

const item = (id: string, sale: string, qty: number, extra = {}) => ({ id, sale_id: sale, sku: "NB-37", barcode: null, product_name: "New Balance 9060", variant_name: "Branco", size: "37", quantity: qty, unit_price: 0, total_price: 0, expedition_waiting_qty: qty, ...extra });
const order = (id: string, name: string, created: string, items: unknown[], extra = {}) => ({ id, customer_name: name, created_at: created, expedition_stage: "aguardando", sale_type: "live", items, payment_details: {}, ...extra });
// A cliente de SEDEX (prioridade) é mais nova, mas fica na frente da fila.
const orders = [
  order("s-old", "Maria Antiga", "2026-12-20T12:00:00Z", [item("i-old", "s-old", 2, { expedition_waiting_since: "2026-12-21T19:40:00Z", expedition_waiting_by: "Kewinny" })]),
  order("s-sedex", "Ana Sedex", "2026-12-22T12:00:00Z", [item("i-sedex", "s-sedex", 1)], { shipping_type: "sedex" }),
];
const ok = (moved: number, remaining: number) => ({ data: { status: "ok", moved, remaining }, error: null });

describe("Aguardando: botão Chegou", () => {
  beforeEach(() => { h.rpc.mockReset(); h.fetchOrders.mockReset(); h.fetchOrders.mockResolvedValue(orders); h.toast.error.mockReset(); h.toast.success.mockReset(); });

  it("abre sem chamar o servidor de chegada, soma os pares e mostra desde quando falta", async () => {
    render(<ExpWaitingPanel storeId="st" onRefresh={vi.fn()} />);
    expect(await screen.findByText("FALTAM 3 PARES")).toBeVisible();
    expect(h.fetchOrders).toHaveBeenCalledTimes(1);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(screen.getByText(/Aguardando desde 21\/12, 16:40 .*falta informada por Kewinny/)).toBeVisible();
  });

  it("Chegou pergunta quantos pares e entrega na ordem da fila (prioridade antes do mais antigo)", async () => {
    const refresh = vi.fn(); h.rpc.mockResolvedValue(ok(2, 1));
    render(<ExpWaitingPanel storeId="st" onRefresh={refresh} />);
    fireEvent.click(await screen.findByRole("button", { name: "CHEGOU" }));
    expect(await screen.findByRole("heading", { name: "Quantos pares chegaram?" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Pares que chegaram"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar chegada" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc.mock.calls[0][0]).toBe("expedition_waiting_arrived");
    expect(h.rpc.mock.calls[0][1]).toMatchObject({ p_item_ids: ["i-sedex", "i-old"], p_qty: 2 });
    expect(h.toast.success.mock.calls[0][0]).toContain("Ainda falta 1 par");
  });

  it("não aceita mais pares do que faltam", async () => {
    render(<ExpWaitingPanel storeId="st" onRefresh={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "CHEGOU" }));
    fireEvent.change(await screen.findByLabelText("Pares que chegaram"), { target: { value: "4" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Informe de 1 a 3.");
    expect(screen.getByRole("button", { name: "Confirmar chegada" })).toBeDisabled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("falha não atualiza a lista e repetir a mesma chegada conserva a chave da tentativa", async () => {
    const refresh = vi.fn();
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: "falha simulada" } }).mockResolvedValueOnce(ok(1, 0));
    render(<ExpWaitingPanel storeId="st" onRefresh={refresh} />);
    const only = (await screen.findAllByRole("button", { name: "Chegou só para este pedido" }))[0];
    fireEvent.click(only);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("falha simulada"));
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(only);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(h.rpc.mock.calls[0][1].p_request_id).toBe(h.rpc.mock.calls[1][1].p_request_id);
    expect(h.rpc.mock.calls[1][1]).toMatchObject({ p_item_ids: ["i-sedex"], p_qty: 1 });
  });

  it("par já movido por outra pessoa avisa e recarrega", async () => {
    h.rpc.mockResolvedValue({ data: { status: "nothing", moved: 0, remaining: 0 }, error: null });
    render(<ExpWaitingPanel storeId="st" onRefresh={vi.fn()} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Chegou só para este pedido" }))[0]);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Esse produto já foi movido por outra pessoa. A lista foi atualizada."));
    expect(h.fetchOrders).toHaveBeenCalledTimes(2);
  });

  it("falta antiga, sem registro, não inventa data", () => {
    expect(waitingSinceText({ expedition_waiting_since: null, expedition_waiting_by: null })).toBeNull();
    expect(waitingSinceText({ expedition_waiting_since: "2026-12-20T15:00:00Z", expedition_waiting_by: null }, Date.parse("2026-12-23T15:00:00Z"))).toBe("desde 20/12, 12:00 (há 3 dias)");
  });
});
