// Estorno Pagar.me com a API mockada — nada real é chamado.
// Rodar: deno test --allow-env supabase/functions/_shared/refund-gateways/pagarme.test.ts
import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pagarmeCheckPayment, pagarmeExecuteRefund, pagarmeCheckRefund } from "./pagarme.ts";

Deno.env.set("PAGARME_SECRET_KEY", "sk_test_mock");
const ORDER = "or_TEST123";

type Charge = { status: string; paid: number; canceled: number; method?: string; tx?: string };
function stub(charge: Charge, del: { status: number; body?: any } | ((cents: number) => { status: number; body: any })) {
  const calls: { url: string; method: string; body?: any; headers?: any }[] = [];
  const real = globalThis.fetch;
  const chargeJson = () => ({ id: "ch_1", status: charge.status, amount: charge.paid, paid_amount: charge.paid, canceled_amount: charge.canceled,
    payment_method: charge.method || "credit_card", paid_at: "2026-11-20T12:00:00Z",
    last_transaction: { id: "tran_1", status: charge.tx || "captured", installments: 3, card: { brand: "Visa", last_four_digits: "4242" } } });
  globalThis.fetch = ((input: any, init?: any) => {
    const url = String(input); const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body, headers: init?.headers });
    const res = (s: number, b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: s }));
    if (method === "GET") return res(200, { id: ORDER, status: "paid", charges: [chargeJson()] });
    const d = typeof del === "function" ? del(body.amount) : del;
    return res(d.status, d.body ?? chargeJson());
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

Deno.test("estorno total no cartão conclui e manda o valor em centavos", async () => {
  const f = stub({ status: "paid", paid: 35999, canceled: 0 }, (c) => ({ status: 200, body: { id: "ch_1", status: "canceled", paid_amount: 35999, canceled_amount: c, payment_method: "credit_card", last_transaction: { id: "tran_r", status: "refunded" } } }));
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 359.99, idempotency_key: "k1" });
  f.restore();
  assertEquals(r.kind, "done");
  const del = f.calls.find((c) => c.method === "DELETE")!;
  assertStringIncludes(del.url, "/core/v5/charges/ch_1");
  assertEquals(del.body.amount, 35999);
  assertEquals(del.headers["Idempotency-Key"], "k1");
});

Deno.test("estorno parcial conclui quando o valor cancelado sobe", async () => {
  const f = stub({ status: "paid", paid: 35999, canceled: 0 }, (c) => ({ status: 200, body: { id: "ch_1", status: "paid", paid_amount: 35999, canceled_amount: c, payment_method: "credit_card", last_transaction: { id: "tran_p", status: "partial_refunded" } } }));
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 100, idempotency_key: "k2" });
  f.restore();
  assertEquals(r.kind, "done");
  assertEquals(f.calls.find((c) => c.method === "DELETE")!.body.amount, 10000);
});

Deno.test("Pix em devolução fica processando com o status real da API", async () => {
  const f = stub({ status: "paid", paid: 20000, canceled: 0, method: "pix" }, { status: 200, body: { id: "ch_1", status: "paid", paid_amount: 20000, canceled_amount: 0, payment_method: "pix", last_transaction: { id: "tran_x", status: "pending_refund" } } });
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 200 });
  f.restore();
  assertEquals(r.kind, "processing");
  if (r.kind === "processing") assertEquals(r.apiStatus, "pending_refund");
});

Deno.test("saldo insuficiente vira erro claro em português", async () => {
  const f = stub({ status: "paid", paid: 35999, canceled: 0 }, { status: 422, body: { message: "Insufficient balance to refund" } });
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 359.99 });
  f.restore();
  assertEquals(r.kind, "failed");
  if (r.kind === "failed") assertEquals(r.error, "Saldo insuficiente na conta Pagar.me para fazer o estorno.");
});

Deno.test("instabilidade 5xx vira verificação, nunca falha nem repetição", async () => {
  const f = stub({ status: "paid", paid: 35999, canceled: 0 }, { status: 503, body: {} });
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 359.99 });
  f.restore();
  assertEquals(r.kind, "verificar");
  assertEquals(f.calls.filter((c) => c.method === "DELETE").length, 1);
});

Deno.test("charge já estornada não chama o estorno", async () => {
  const f = stub({ status: "canceled", paid: 35999, canceled: 35999 }, { status: 200 });
  const check = await pagarmeCheckPayment(ORDER, null);
  const r = await pagarmeExecuteRefund({ payment_id: ORDER, amount: 359.99 });
  f.restore();
  assertEquals(check.ok, false);
  assertStringIncludes(String(check.error), "totalmente estornado");
  assertEquals(r.kind, "failed");
  assertEquals(f.calls.some((c) => c.method === "DELETE"), false);
});

Deno.test("parcial acima do restante é bloqueado", async () => {
  const f = stub({ status: "paid", paid: 35999, canceled: 30000 }, { status: 200 });
  const check = await pagarmeCheckPayment(ORDER, 100);
  f.restore();
  assertEquals(check.ok, false);
  assertEquals(check.remaining, 59.99);
});

Deno.test("conferência conclui só quando atingiu o alvo gravado", async () => {
  let f = stub({ status: "paid", paid: 35999, canceled: 10000 }, { status: 200 });
  assertEquals(await pagarmeCheckRefund({ payment_id: ORDER, amount: 100, mp_response: { before_canceled_cents: 0, target_canceled_cents: 10000 } }), "done");
  f.restore();
  f = stub({ status: "paid", paid: 35999, canceled: 0, tx: "pending_refund" }, { status: 200 });
  assertEquals(await pagarmeCheckRefund({ payment_id: ORDER, amount: 100, mp_response: { before_canceled_cents: 0, target_canceled_cents: 10000 } }), "pending");
  f.restore();
});
