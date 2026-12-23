import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { buildDeliveryReceiptHtml, deliveryReceiptFromOrder, deliveryReceiptKind } from "@/lib/pos/deliveryReceipt";

const order = {
  id: "ab12cd34-0000-0000-0000-000000000000",
  customer_name: "Maria <Teste>", customer_cpf: "12345678909", customer_phone: "5533999990000",
  created_at: "2026-12-20T15:00:00Z", paid_at: "2026-12-20T15:10:00Z", expedition_finished_at: "2026-12-23T18:00:00Z",
  total: 219.98, shipping_cost: 10, payment_method: "pix", courier_name: "João Moto",
  shipping_address: { address: "Rua A", number: "10", neighborhood: "Centro", city: "Governador Valadares", state: "MG", cep: "35010000" },
  items: [{ product_name: "Tênis X", variant_name: "Preto", size: "37", sku: "789", quantity: 2, unit_price: 104.99, total_price: 209.98 }],
};

describe("comprovante de retirada/entrega da Expedição", () => {
  it("só retirada na loja e mototaxista geram comprovante", () => {
    expect(deliveryReceiptKind({ shipping_carrier: "Retirada na loja" })).toBe("retirada");
    expect(deliveryReceiptKind({ shipping_carrier: "Mototaxi" })).toBe("mototaxi");
    expect(deliveryReceiptKind({ shipping_carrier: "Correios SEDEX" })).toBeNull();
    expect(deliveryReceiptKind({ shipping_carrier: null, is_store_pickup: true })).toBe("retirada");
    // marcada como retirada mas despachada pelos Correios: sem comprovante
    expect(deliveryReceiptKind({ shipping_carrier: "PAC", is_store_pickup: true })).toBeNull();
    // a forma escolhida na conferência vale sobre a gravada
    expect(deliveryReceiptKind({ shipping_carrier: "PAC" }, "Mototaxi")).toBe("mototaxi");
  });

  it("retirada traz nome, CPF, pedido, data, valor e assinatura", () => {
    const html = buildDeliveryReceiptHtml(deliveryReceiptFromOrder(order, "retirada", { storeName: "Loja Pérola" }));
    expect(html).toContain("COMPROVANTE DE RETIRADA NA LOJA");
    expect(html).toContain("Maria &lt;Teste&gt;");
    expect(html).toContain("123.456.789-09");
    expect(html).toContain("Pedido nº AB12CD34");
    expect(html).toContain("23/12/2026");
    expect(html).toMatch(/R\$\s219,98/);
    expect(html).toContain("Assinatura de quem recebeu");
    expect(html).toContain("Loja Pérola");
    expect(html).not.toContain("Entregador");
    expect(html).toContain("<b>Endereço da cliente:</b> Rua A, 10 — Centro — Governador Valadares/MG — CEP 35010-000");
    // sem endereço no pedido fica a linha para preencher à mão
    const semEndereco = buildDeliveryReceiptHtml(deliveryReceiptFromOrder({ ...order, shipping_address: null }, "retirada"));
    expect(semEndereco).toContain('<b>Endereço da cliente:</b> <span class="blank wide">');
  });

  it("mototaxista traz endereço e entregador; sem CPF deixa linha para preencher", () => {
    const html = buildDeliveryReceiptHtml(deliveryReceiptFromOrder({ ...order, customer_cpf: null, payment_on_delivery: true }, "mototaxi"));
    expect(html).toContain("COMPROVANTE DE ENTREGA — MOTOTAXISTA");
    expect(html).toContain("<b>Endereço da entrega:</b> Rua A, 10 — Centro — Governador Valadares/MG — CEP 35010-000");
    expect(html).toContain("João Moto");
    expect(html).toContain("A receber na entrega");
    expect(html).toContain('<b>CPF:</b> <span class="blank">');
  });
});
