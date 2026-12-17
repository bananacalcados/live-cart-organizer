import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const row = {
  id: "c1", customer_name: "Cliente Teste", customer_phone: "5533999990000", customer_cpf: "12345678901", amount: 359.99,
  chargeback_date: "2026-12-10", situation: "acao", mp_status: "in_process", documentation_status: "pending",
  documentation_deadline: new Date(Date.now() + 2 * 86400000 + 3600000).toISOString(), coverage_applied: null, blocked: true,
  pos_sale_id: "s1", order_id: null, source_order_name: "1234", mp_case_id: "234000062890459000", mp_payment_id: "188585426679",
  match_status: "matched", source: "mercadopago", dispute_status: null, dispute_sent_at: null,
};
const detail = {
  ok: true, is_admin: false,
  chargeback: { ...row, customer_email: null, reason: null, contact_notes: null, mp_reason: "Não reconhece a compra", coverage_eligible: true, mp_last_synced_at: null, blocked_at: null, gateway: "mercadopago" },
  order: { number: "1234", date: "2026-11-14T18:00:00Z", origin: "Live", seller: "Jéssica", store: "Pérola", items: [{ name: "Tênis", variant: "37", sku: "1", quantity: 1, unit_price: 359.99, total: 359.99 }],
    subtotal: 359.99, discount: 0, shipping: 0, total: 359.99, payment: { method: "Cartão 4x", installments: 4, date_approved: null, card_last4: "1234" },
    customer: { name: "Cliente Teste", cpf: "12345678901", phone: "5533999990000", email: "" }, address_line: "Rua Um, 10", has_sale: true, sale_id: "s1" },
  invoices: [{ modelo: 55, numero: "3481", serie: "1", chave: "1", data: null }],
  shipment: { carrier: "Correios PAC", code: "AP1BR", service: "PAC", shipped_at: null, delivered_at: "2026-11-30T21:30:00Z", delivered_location: "Rio/RJ", pickup: false, correios_native: true, receiver: null, events: [] },
  account: { name: "Varejo", cnpj: "1" }, ban: { reason_category: "chargeback", reason: "Chargeback automático", active: true, banned_at: null, banned_by_name: "Sistema", origin: "chargeback_auto" },
  events: [{ id: "e1", action: "created", from_value: null, to_value: "open", note: "Mercado Pago", actor_name: null, created_at: "2026-12-10T12:00:00Z" }],
  dispute: { status: null, text: null, customer: null, sent_at: null, sent_by_name: null, sent_files: null,
    files: [{ name: "auto-pedido.pdf", path: "c1/auto-pedido.pdf", size: 3000, type: "application/pdf", kind: "auto", label: "Pedido do cliente" }],
    default_text: "A compra foi feita pela própria cliente e o produto foi entregue.", default_customer: { name: "Cliente Teste", cpf: "12345678901", phone: "5533999990000", email: "", address: "Rua Um, 10" },
    limits: { max_files: 10, max_bytes: 10485760 } },
};
const invoke = vi.fn();
const calls: string[] = [];
vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const b: any = { then: (ok: any) => Promise.resolve({ data: [row], error: null, count: 1 }).then(ok) };
    for (const m of ["select", "eq", "or", "is", "order", "range"]) b[m] = (...a: unknown[]) => { calls.push(`${m}:${a.join("|")}`); return b; };
    return b;
  };
  return { supabase: { from: () => builder(), functions: { invoke: (...a: unknown[]) => invoke(...a) }, storage: { from: () => ({}) } } };
});
vi.mock("@/components/pos/POSTaskWhatsAppDialog", () => ({ POSTaskWhatsAppDialog: () => <div>chat aberto</div> }));

import { ExpChargebacksPanel } from "@/components/pos/expedition/ExpChargebacksPanel";

describe("Aba Chargeback", () => {
  beforeEach(() => { invoke.mockReset(); calls.length = 0; });
  it("lista paginada no servidor, abre o detalhe e só libera o envio com tudo conferido", async () => {
    invoke.mockImplementation((_fn: string, { body }: any) => Promise.resolve({
      data: body.action === "detail" ? detail : body.action === "save" ? { ok: true, customer: { ...detail.dispute.default_customer, confirmed_at: "2026-12-17T12:00:00Z" } } : { ok: true },
      error: null,
    }));
    render(<ExpChargebacksPanel storeId="store" />);
    expect(await screen.findByText("Cliente Teste")).toBeInTheDocument();
    expect(calls).toContain("eq:situation|acao");
    expect(calls).toContain("range:0|49");
    expect(screen.getByText("Aguardando documentos")).toBeInTheDocument();
    expect(screen.getByText(/Faltam 2 dias/)).toBeInTheDocument();
    expect(screen.getByText("Bloqueado")).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Cliente Teste"));
    expect(await screen.findByText("Documentos para o Mercado Pago")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Nota fiscal nº 3481 (PDF)")).toBeInTheDocument();
    expect(screen.getByText("Comprovante de recebimento")).toBeInTheDocument();
    expect(screen.getByText(/Chargeback automático/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Nº do caso no Mercado Pago")).toBeNull();

    const send = screen.getByRole("button", { name: /Enviar contestação ao Mercado Pago/ });
    expect(send).toBeDisabled();
    expect(screen.getByText("Confirme os dados do cliente.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar dados" }));
    await waitFor(() => expect(screen.getByText("Dados confirmados")).toBeInTheDocument());
    expect(send).not.toBeDisabled();
    fireEvent.click(send);
    expect(await screen.findByText(/um único envio/)).toBeInTheDocument();
    expect(invoke.mock.calls.some(([, o]: any) => o.body.action === "send")).toBe(false);
  });
});
