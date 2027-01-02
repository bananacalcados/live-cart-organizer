import { assert, assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { normalizeShopifyGateway, parseShopifyPayment } from "../_shared/shopify-payment.ts";
import { applyShopifyLateAddress, buildShopifyLateAddressPlan, emptyShopifyFields } from "../_shared/shopify-late-address.ts";

const attrs = (...values: [string, string][]) => values.map(([name, value]) => ({ name, value }));

Deno.test("Shopify payment: Pix no Mercado Pago usa gateway e forma corretos", () => {
  const result = parseShopifyPayment({
    payment_gateway_names: ["Shopify Payments"],
    note_attributes: attrs(["Gateway", "Mercado Pago"], ["Transaction ID", "mp-123"], ["Payment Method", "pix"]),
  });
  assertEquals(result.payment_gateway, "mercadopago");
  assertEquals(result.payment_method, "PIX");
  assertEquals(result.payment_details, {
    gateway: "mercadopago", transaction_id: "mp-123", payment_method: "PIX", source: "site",
  });
  assertFalse("mercadopago_payment_id" in result.payment_details);
});

Deno.test("Shopify payment: cartão AppMax em 3x segue o formato das vendas por link", () => {
  const result = parseShopifyPayment({
    note_attributes: attrs(["Gateway", "AppMax"], ["Payment Method", "credit_card"], ["Installments", "3"], ["Transaction ID", "app-9"]),
  });
  assertEquals(result.payment_gateway, "appmax");
  assertEquals(result.payment_method, "Cartão de Crédito 3x");
  assertEquals(result.payment_details.installments, 3);
  assertEquals(result.payment_details.payment_method, "Cartão de Crédito 3x");
});

Deno.test("Shopify payment: sem atributos mantém o fallback antigo", () => {
  const result = parseShopifyPayment({ payment_gateway_names: ["Pagar.me"] });
  assertEquals(result.payment_gateway, "pagarme");
  assertEquals(result.payment_method, "Pagar.me");
  assertEquals(result.payment_details, { gateway: "pagarme", source: "site" });
  assertEquals(parseShopifyPayment({}).payment_gateway, "shopify");
  const noteOnly = parseShopifyPayment({ note_attributes: attrs(["Gateway", "Mercado Pago"]) });
  assertEquals(noteOnly.payment_gateway, "mercadopago");
  assertEquals(noteOnly.payment_method, "shopify");
});

Deno.test("Shopify payment: desconhecido e AustPay nunca viram gateway AustPay", () => {
  const unknown = parseShopifyPayment({ gateway: "Gateway Externo" });
  assertEquals(unknown.payment_gateway, "shopify");
  assertEquals(unknown.payment_method, "Gateway Externo");
  const austpay = parseShopifyPayment({ gateway: "AustPay" });
  assertEquals(austpay.payment_gateway, "shopify");
  assertEquals(normalizeShopifyGateway("Rinne"), "shopify");
  assertEquals(normalizeShopifyGateway("Mercado Pago"), "mercadopago");
});

const order = {
  shipping_address: {
    address1: "Rua das Flores, 123, Apto 4",
    address2: "Centro",
    city: "Governador Valadares",
    province_code: "MG",
    zip: "35010-000",
  },
};
const openSale = {
  id: "sale-1",
  customer_id: "customer-1",
  status: "completed",
  expedition_stage: "novo",
  expedition_status: "pending",
  customer_cep: null,
  customer_city: null,
  customer_state: null,
  shipping_address: {},
};

Deno.test("Endereço tardio: preenche somente campos vazios da venda e da ficha", () => {
  const plan = buildShopifyLateAddressPlan(openSale, order)!;
  assertEquals(plan.saleUpdates.customer_cep, "35010000");
  assertEquals(plan.saleUpdates.customer_city, "Governador Valadares");
  assertEquals(plan.saleUpdates.customer_state, "MG");
  assertEquals(plan.saleUpdates.shipping_address.address, "Rua das Flores");
  assertEquals(plan.saleUpdates.shipping_address.number, "123");
  assertEquals(plan.saleUpdates.shipping_address.neighborhood, "Centro");
  const customer = { address: "Rua já cadastrada", address_number: null, complement: "", neighborhood: "Centro", city: "Cidade antiga", state: null, cep: null };
  assertEquals(emptyShopifyFields(customer, plan.customerValues), {
    address_number: "123", complement: "Apto 4", state: "MG", cep: "35010000",
  });
});

Deno.test("Endereço tardio: não sobrescreve venda com rua ou CEP e não mexe em finalizadas", () => {
  assertEquals(buildShopifyLateAddressPlan({ ...openSale, customer_cep: "35010000" }, order), null);
  assertEquals(buildShopifyLateAddressPlan({ ...openSale, shipping_address: { address: "Rua atual" } }, order), null);
  assertEquals(buildShopifyLateAddressPlan({ ...openSale, shipped_at: "2027-01-01T00:00:00Z" }, order), null);
  assertEquals(buildShopifyLateAddressPlan({ ...openSale, expedition_finished_at: "2027-01-01T00:00:00Z" }, order), null);
  assertEquals(buildShopifyLateAddressPlan({ ...openSale, status: "cancelled" }, order), null);
});

Deno.test("Endereço tardio: preserva campos preenchidos dentro do endereço", () => {
  const plan = buildShopifyLateAddressPlan({
    ...openSale,
    customer_city: "Cidade manual",
    shipping_address: { complement: "Casa amarela", custom: "mantém" },
  }, order)!;
  assertEquals(plan.saleUpdates.customer_city, undefined);
  assertEquals(plan.saleUpdates.shipping_address.complement, "Casa amarela");
  assertEquals(plan.saleUpdates.shipping_address.custom, "mantém");
  assert(plan.saleUpdates.shipping_address.address);
});


Deno.test("Endereço tardio: não deixa o CEP da venda provocar reenvio à Meta", async () => {
  const writes: { table: string; body: any }[] = [];
  const update = (table: string) => (body: any) => {
    writes.push({ table, body });
    return { eq: async () => ({ error: null }) };
  };
  const supabase = {
    from(table: string) {
      if (table === "meta_capi_offline_log") {
        return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({
          data: { status: "sent", payload_summary: {} }, error: null,
        }) }) }) }) };
      }
      if (table === "pos_customers") {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({
            data: { id: "customer-1", address: null, address_number: null, complement: null, neighborhood: null, city: null, state: null, cep: null }, error: null,
          }) }) }),
          update: update(table),
        };
      }
      if (table === "pos_sales") return { update: update(table) };
      throw new Error(`tabela inesperada: ${table}`);
    },
  };
  const result = await applyShopifyLateAddress(supabase, openSale, order);
  assertEquals(result.cepDeferred, true);
  const saleWrite = writes.find((write) => write.table === "pos_sales")!.body;
  assertFalse("customer_cep" in saleWrite);
  assertEquals(saleWrite.shipping_address.cep, "35010000");
  const customerWrite = writes.find((write) => write.table === "pos_customers")!.body;
  assertEquals(customerWrite.cep, "35010000");
});
