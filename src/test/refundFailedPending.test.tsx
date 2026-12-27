import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { RefundListRow } from "@/lib/refunds";
vi.mock("@/components/refunds/RefundReceiptButton", () => ({ RefundReceiptButton: () => null }));
vi.mock("@/components/refunds/SendRefundReceiptButton", () => ({ SendRefundReceiptButton: () => null }));
vi.mock("@/components/refunds/RefundWhatsAppButton", () => ({ RefundWhatsAppButton: () => null }));
const check = vi.hoisted(() => vi.fn());
vi.mock("@/components/refunds/FailedRefundActions", () => ({ FailedRefundActions: () => { check(); return <button>Verificar no gateway</button>; } }));
import { RefundRowCard } from "@/components/refunds/RefundRowCard";
import { RefundSourceBadges } from "@/components/refunds/RefundSourceBadges";
import type { RefundBadge } from "@/lib/refunds";
afterEach(() => { cleanup(); check.mockClear(); });
const row = { id: "test-refund", status: "falhou", amount: 320.39, source: "pos_sale", source_label: "Venda de teste", gateway: "pagarme", reason: "devolucao", error_message: "Pagar.me não concluiu o estorno (status failed)." } as RefundListRow;
it("mantém o erro e a orientação manual visíveis sem executar estorno", () => {
  render(<RefundRowCard r={row} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Estorno não realizado — pendente de resolução.");
  expect(screen.getByRole("alert")).toHaveTextContent(row.error_message!);
  expect(screen.getByRole("alert")).toHaveTextContent("registre o estorno manual");
  expect(screen.getByRole("button", { name: "Verificar no gateway" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Aprovar" })).toBeNull();
});
it("falha sem descrição nunca fica sem aviso", () => {
  render(<RefundRowCard r={{ ...row, error_message: null }} />);
  expect(screen.getByRole("alert")).toHaveTextContent("O gateway não confirmou o estorno");
});
it("estornos concluídos não recebem aviso nem ação de falha", () => {
  render(<RefundRowCard r={{ ...row, status: "concluido" }} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(check).not.toHaveBeenCalled();
});
it("pedido e venda mantêm selo de falha até uma tentativa posterior", () => {
  const failed = { ...row, source_id: "sale", created_at: "2026-12-26T12:00:00Z" } as unknown as RefundBadge;
  const { rerender } = render(<RefundSourceBadges badges={[failed]} canRefund={false} />);
  expect(screen.getByText("Estorno com erro — pendente de resolução")).toBeVisible();
  rerender(<RefundSourceBadges badges={[failed, { ...failed, id: "later", status: "concluido", created_at: "2026-12-27T12:00:00Z" }]} canRefund={false} />);
  expect(screen.queryByText("Estorno com erro — pendente de resolução")).toBeNull();
});