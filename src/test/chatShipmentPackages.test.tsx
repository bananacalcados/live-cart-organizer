import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: h.rpc } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/useSaleExchanges", () => ({ useSaleExchanges: () => ({ bySale: new Map() }) }));
vi.mock("@/hooks/useCanRefund", () => ({ useCanRefund: () => false }));
vi.mock("@/lib/refunds", () => ({ fetchRefundBadges: () => Promise.resolve([]) }));
vi.mock("@/components/refunds/RefundSourceBadges", () => ({ RefundSourceBadges: () => null }));
vi.mock("@/components/pos/POSVoucherPanel", () => ({ POSVoucherPanel: () => null }));
vi.mock("@/components/pos/POSCashbackPanel", () => ({ POSCashbackPanel: () => null }));

import { POSCustomerOrdersPanel } from "@/components/pos/POSCustomerOrdersPanel";
import { groupPackages, packagesForOrder, type PackageRow } from "@/lib/pos/salePackages";

const row = (sale: string, seq: number, code: string, items: unknown[]): PackageRow => ({ anchor_sale_id: "s1", sale_id: sale, seq, tracking_code: code, carrier: "Correios PAC", tracking_carrier: "Correios", tracking_url: null, items, shipped_at: `2026-12-1${5 + seq}T17:20:00Z`, shipped_by_name: "Rafaela" });
const data = (items: { id: string; name: string; size?: string; quantity?: number }[]) => ({ orders: [
  { id: "s1", kind: "pos_sale" as const, orderName: "Live #10", status: "paid", paymentState: "paid" as const, trackingCode: "BB222222222BR", items },
  { id: "s2", kind: "pos_sale" as const, orderName: "Live #11", status: "paid", paymentState: "paid" as const, trackingCode: "CC333333333BR", items: [{ id: "x1", name: "Rasteira" }] },
] });
const panel = (items: Parameters<typeof data>[0]) => <POSCustomerOrdersPanel phone="5533999990000" data={data(items)} statusLabels={{}} renderOrderActions={() => null} />;

describe("chat do PDV e da live: pacotes numerados com rastreio próprio", () => {
  beforeEach(() => h.rpc.mockReset());

  it("uma chamada para todas as vendas; cada pacote mostra o próprio código e os produtos", async () => {
    h.rpc.mockResolvedValue({ data: [row("s1", 1, "AA111111111BR", [{ id: "i1", name: "Tênis", size: "37", qty: 1 }]), row("s1", 2, "BB222222222BR", [{ id: "i2", name: "Bota", size: "36", qty: 1 }])], error: null });
    render(panel([{ id: "i1", name: "Tênis", size: "37" }, { id: "i2", name: "Bota", size: "36" }]));
    expect(await screen.findByText("Pedido em mais de um pacote — cada um com seu rastreio")).toBeVisible();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc.mock.calls[0][1]).toEqual({ p_sale_ids: ["s1", "s2"] });
    expect(screen.getByText("1º pacote")).toBeVisible();
    expect(screen.getByRole("button", { name: "AA111111111BR" })).toBeVisible();
    expect(screen.getByText("2º pacote")).toBeVisible();
    expect(screen.getByRole("button", { name: "BB222222222BR" })).toBeVisible();
    expect(screen.getByText("1x Tênis (37)")).toBeVisible();
    expect(screen.queryByText(/ainda não enviado/)).toBeNull();
    // Venda sem histórico de pacotes continua mostrando o código único.
    expect(screen.getByText("CC333333333BR")).toBeVisible();
  });

  it("pacote que ainda não saiu aparece como restante, sem código", async () => {
    h.rpc.mockResolvedValue({ data: [row("s1", 1, "AA111111111BR", [{ id: "i1", name: "Tênis", size: "37", qty: 1 }])], error: null });
    render(panel([{ id: "i1", name: "Tênis", size: "37" }, { id: "i2", name: "Bota", size: "36" }]));
    expect(await screen.findByText("2º pacote — restante")).toBeVisible();
    expect(screen.getByText("1x Bota (36)")).toBeVisible();
    expect(screen.getByText(/ainda não enviado, terá outro código/)).toBeVisible();
  });

  it("falha na leitura avisa e mantém o código conhecido, nunca esconde", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "falha simulada" } });
    render(panel([{ id: "i1", name: "Tênis" }]));
    expect((await screen.findAllByText(/Não deu para conferir se este pedido tem mais de um pacote/)).length).toBe(2);
    expect(screen.getByText("BB222222222BR")).toBeVisible();
  });

  it("pedido unificado mostra só os pacotes em que saiu produto dele", () => {
    const packages = groupPackages([row("s1", 1, "AA111111111BR", [{ id: "i1", name: "Tênis", qty: 1 }]), row("s2", 2, "BB222222222BR", [{ id: "x1", name: "Rasteira", qty: 1 }])]);
    expect(packagesForOrder(packages, ["x1"]).map((p) => [p.label, p.code])).toEqual([["2º pacote", "BB222222222BR"]]);
    expect(packagesForOrder(packages, []).length).toBe(2);
  });
});
