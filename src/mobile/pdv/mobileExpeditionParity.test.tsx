import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn(), fetchOrders: vi.fn(), reverseStates: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/pos/expedition", async (original) => ({ ...(await original<typeof import("@/lib/pos/expedition")>()), fetchExpeditionOrders: h.fetchOrders }));
vi.mock("@/lib/pos/reverseArrival", async (original) => ({ ...(await original<typeof import("@/lib/pos/reverseArrival")>()), loadReverseStates: h.reverseStates }));
vi.mock("./MobilePdvCamera", () => ({ MobilePdvCamera: ({ onScan }: { onScan: (code: string) => void }) => <button onClick={() => onScan("7891234")}>ler pela câmera</button> }));
vi.mock("@/components/pos/expedition/ExpWaitingPanel", () => ({ ExpWaitingPanel: () => null }));

import { loadPickScope, MobilePickingScan, MobileReceiptDone } from "./MobileExpeditionStages";
import { printDeliveryReceipt } from "@/lib/pos/deliveryReceipt";

const order = (id: string, extra: Record<string, unknown> = {}) => ({ id, created_at: "2026-12-20T10:00:00Z", items: [], payment_details: {}, customer_name: id, ...extra });
const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => order(`${prefix}${i}`));
const wrap = (node: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>;
const receipt = { kind: "retirada" as const, orderCode: "ABCD1234", customerName: "Maria", items: [], total: 100 };

describe("Expedição no celular igual ao computador", () => {
  beforeEach(() => { h.rpc.mockReset(); h.fetchOrders.mockReset(); h.reverseStates.mockReset().mockResolvedValue([]); });

  it("fila da Separação para bipar é lida em páginas de 100 até acabar, sem a busca da tela", async () => {
    h.fetchOrders.mockResolvedValueOnce(many(100, "a")).mockResolvedValueOnce(many(30, "b"));
    const all = await loadPickScope("all", "moto", "live");
    expect(all).toHaveLength(130);
    expect(h.fetchOrders).toHaveBeenCalledTimes(2);
    expect(h.fetchOrders.mock.calls[1]).toEqual(["all", "separacao", undefined, "all", "", { limit: 100, offset: 100, shipping: "moto", origin: "live" }]);
  });

  it("página que já é a fila inteira não faz leitura extra; a câmera separa 1 par por leitura, com prioridade máxima na frente", async () => {
    h.rpc.mockResolvedValue({ data: { status: "ok", remaining: 0, moved: 1 }, error: null });
    const refresh = vi.fn();
    const page = [order("comum"), order("urgente", { created_at: "2026-12-22T10:00:00Z", payment_details: { expedition_priority: "maximum" } })] as never;
    render(wrap(<MobilePickingScan store="all" shipping="all" origin="all" page={page} pageIsWholeQueue ask={() => Promise.resolve(true)} onRefresh={refresh} />));
    fireEvent.click(screen.getByRole("button", { name: "Bipar com a câmera" }));
    fireEvent.click(screen.getByRole("button", { name: "ler pela câmera" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(h.fetchOrders).not.toHaveBeenCalled();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc.mock.calls[0][0]).toBe("expedition_pick_scan");
    expect(h.rpc.mock.calls[0][1]).toMatchObject({ p_code: "7891234", p_action: "scan", p_sale_ids: ["urgente", "comum"] });
  });

  it("fila maior que a página: o bipe leva os pedidos de todas as páginas", async () => {
    h.fetchOrders.mockResolvedValueOnce(many(100, "a")).mockResolvedValueOnce(many(5, "b"));
    h.rpc.mockResolvedValue({ data: { status: "ok", remaining: 0, moved: 1 }, error: null });
    render(wrap(<MobilePickingScan store="all" shipping="all" origin="all" page={many(50, "a") as never} pageIsWholeQueue={false} ask={() => Promise.resolve(true)} onRefresh={vi.fn()} />));
    fireEvent.click(await screen.findByRole("button", { name: "Bipar com a câmera" }));
    fireEvent.click(screen.getByRole("button", { name: "ler pela câmera" }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
    expect(h.rpc.mock.calls[0][1].p_sale_ids).toHaveLength(105);
  });

  it("falha ao carregar a fila mostra aviso com tentar de novo, e não deixa bipar numa fila incompleta", async () => {
    h.fetchOrders.mockRejectedValue(new Error("falha simulada"));
    render(wrap(<MobilePickingScan store="all" shipping="all" origin="all" page={many(50, "a") as never} pageIsWholeQueue={false} ask={() => Promise.resolve(true)} onRefresh={vi.fn()} />));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não consegui carregar a fila da Separação");
    expect(screen.queryByLabelText("Bipagem geral da Separação")).toBeNull();
  });

  it("pedido com aviso de atenção: recusar o aviso não separa o par", async () => {
    const ask = vi.fn().mockResolvedValue(false);
    render(wrap(<MobilePickingScan store="all" shipping="all" origin="all" page={[order("s1")] as never} pageIsWholeQueue ask={ask} onRefresh={vi.fn()} />));
    fireEvent.click(screen.getByRole("button", { name: "Bipar com a câmera" }));
    fireEvent.click(screen.getByRole("button", { name: "ler pela câmera" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("comprovante no celular abre em aba própria, nunca no quadro escondido; aba bloqueada vira aviso", () => {
    const tab = { document: { open: vi.fn(), write: vi.fn(), close: vi.fn() }, focus: vi.fn(), print: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValueOnce(tab as never).mockReturnValueOnce(null);
    printDeliveryReceipt(receipt, { ownWindow: true });
    expect(tab.document.write.mock.calls[0][0]).toContain("Maria");
    expect(document.querySelector("iframe")).toBeNull();
    expect(() => printDeliveryReceipt(receipt, { ownWindow: true })).toThrow(/bloqueou/);
    open.mockRestore();
  });

  it("depois de concluir retirada, a tela oferece imprimir o comprovante com um toque", () => {
    const tab = { document: { open: vi.fn(), write: vi.fn(), close: vi.fn() }, focus: vi.fn(), print: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
    const close = vi.fn();
    render(<MobileReceiptDone receipt={receipt} partial={false} onClose={close} />);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Imprimir comprovante" }));
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Voltar à fila" }));
    expect(close).toHaveBeenCalled();
    open.mockRestore();
  });
});
