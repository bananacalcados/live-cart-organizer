import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  checkoutCustomerFromSale,
  checkoutCustomerSalePatch,
  loadPosSaleProgression,
  persistPosCheckoutCustomer,
  posSaleTotalWithShipping,
} from "./pos-checkout-customer.ts";

Deno.test("gravação progressiva consulta o desconto real da venda", async () => {
  let columns = "";
  const supabase = {
    from: (table: string) => {
      assertEquals(table, "pos_sales");
      return {
        select: (value: string) => {
          columns = value;
          return { eq: () => ({ maybeSingle: async () => ({ data: { discount: 10 }, error: null }) }) };
        },
      };
    },
  };
  await loadPosSaleProgression(supabase, "sale-1");
  assertEquals(columns, "status, subtotal, discount, payment_details");
  assert(!columns.includes("discount_amount"));
});

Deno.test("frete recalcula com discount, sem depender do campo inexistente", () => {
  assertEquals(posSaleTotalWithShipping({ discount: 10 }, [{ unit_price: 100, quantity: 1 }], 20), 110);
});

Deno.test("dados válidos do checkout viram colunas da venda e endereço", () => {
  const customer = checkoutCustomerFromSale({
    customer_name: "Nome antigo",
    payment_details: {
      customer_name: "Maria da Silva", customer_phone: "5519996100819", customer_cpf: "529.982.247-25",
      customer_email: "maria@example.com", customer_cep: "13416-250", customer_address: "Rua A",
      customer_address_number: "123", customer_neighborhood: "Centro", customer_city: "Piracicaba", customer_state: "sp",
    },
  });
  const patch = checkoutCustomerSalePatch(customer);
  assertEquals(patch.customer_cpf, "52998224725");
  assertEquals(patch.customer_email, "maria@example.com");
  assertEquals(patch.customer_cep, "13416250");
  assertEquals(patch.customer_state, "SP");
  assertEquals(patch.shipping_address, { cep: "13416250", address: "Rua A", number: "123", neighborhood: "Centro", city: "Piracicaba", state: "SP" });
});

Deno.test("CPF ou e-mail inválido não é promovido à ficha nem à venda", () => {
  const customer = checkoutCustomerFromSale({ payment_details: { customer_cpf: "111.111.111-11", customer_email: "errado", customer_name: "Maria" } });
  const patch = checkoutCustomerSalePatch(customer);
  assertEquals(customer.cpf, "");
  assertEquals(customer.email, "");
  assert(!("customer_cpf" in patch));
  assert(!("customer_email" in patch));
});

function fakeDb(existing: any) {
  const calls: any[] = [];
  const from = (table: string) => {
    const call: any = { table };
    calls.push(call);
    const builder: any = {
      select: (columns: string) => { call.columns = columns; return builder; },
      eq: (column: string, value: unknown) => { call.eq = [column, value]; return builder; },
      limit: () => builder,
      maybeSingle: async () => ({ data: existing, error: null }),
      single: async () => ({ data: { id: "new-customer" }, error: null }),
      update: (payload: unknown) => { call.action = "update"; call.payload = payload; return builder; },
      insert: (payload: unknown) => { call.action = "insert"; call.payload = payload; return builder; },
      then: (resolve: (value: { error: null }) => void) => resolve({ error: null }),
    };
    return builder;
  };
  return { from, calls };
}

Deno.test("pagamento confirmado atualiza a ficha já ligada e a própria venda", async () => {
  const db = fakeDb({ id: "customer-1", cpf: null });
  const result = await persistPosCheckoutCustomer(db, {
    id: "sale-1", customer_id: "customer-1",
    payment_details: {
      customer_name: "Maria da Silva", customer_phone: "5519996100819", customer_cpf: "52998224725",
      customer_email: "maria@example.com", customer_cep: "13416250", customer_address: "Rua A",
      customer_address_number: "123", customer_neighborhood: "Centro", customer_city: "Piracicaba", customer_state: "SP",
    },
  });
  assertEquals(result, { customerId: "customer-1", saved: true });
  const customerUpdate = db.calls.find((c) => c.table === "pos_customers" && c.action === "update");
  const saleUpdate = db.calls.find((c) => c.table === "pos_sales" && c.action === "update");
  assertEquals(customerUpdate.payload.cpf, "52998224725");
  assertEquals(customerUpdate.payload.city, "Piracicaba");
  assertEquals(saleUpdate.payload.customer_id, "customer-1");
  assertEquals(saleUpdate.payload.customer_email, "maria@example.com");
  assert(!db.calls.some((c) => c.action === "insert"));
});

Deno.test("CPF divergente na ficha não é sobrescrito", async () => {
  const db = fakeDb({ id: "customer-1", cpf: "39053344705" });
  const result = await persistPosCheckoutCustomer(db, {
    id: "sale-1", customer_id: "customer-1",
    payment_details: { customer_name: "Maria", customer_cpf: "52998224725", customer_phone: "5519996100819" },
  });
  assertEquals(result, { customerId: "customer-1", saved: false, reason: "cpf_conflict" });
  assert(!db.calls.some((c) => c.action === "update" || c.action === "insert"));
});

Deno.test("venda sem dado pessoal novo não regrava a ficha", async () => {
  const db = fakeDb({ id: "customer-1", cpf: null });
  const result = await persistPosCheckoutCustomer(db, {
    id: "sale-1", customer_id: "customer-1", customer_name: "Cliente", customer_phone: "5519996100819", payment_details: {},
  });
  assertEquals(result, { customerId: "customer-1", saved: false, reason: "no_customer_data" });
  assert(!db.calls.some((c) => c.action === "update" || c.action === "insert"));
});
