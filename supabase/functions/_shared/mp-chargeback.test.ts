import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildRegisterPayload, isChargebackNotification, payerFromPayment, rawDataId, syncMpChargeback } from "./mp-chargeback.ts";

Deno.test("id do caso preserva todos os dígitos", () => {
  const raw = '{"actions":["changed_case_status"],"data":{"checkout":"PRO","id":233000061680860123,"payment_id":81968653106},"id":114411153595,"type":"topic_chargebacks_wh"}';
  assertEquals(rawDataId(raw), "233000061680860123");
  assertEquals(rawDataId('{"type":"payment","data":{"id":"195689934736"}}'), "195689934736");
  assertEquals(rawDataId(""), "");
});

Deno.test("reconhece notificação de chargeback e não confunde com pagamento", () => {
  assert(isChargebackNotification("topic_chargebacks_wh", {}));
  assert(isChargebackNotification("chargebacks", {}));
  assert(isChargebackNotification(undefined, { action: "chargeback.created" }));
  assert(isChargebackNotification("x", { actions: ["Chargeback.updated"] }));
  assert(!isChargebackNotification("payment", { action: "payment.updated" }));
  assert(!isChargebackNotification("merchant_order", {}));
  assert(!isChargebackNotification(undefined, {}));
});

Deno.test("dados do pagador e payload do registro", () => {
  const payment = {
    id: 9001, status: "charged_back", status_detail: "settled", external_reference: "split:abc", transaction_amount: 120.5,
    date_created: "2026-12-01T10:00:00.000-03:00",
    payer: { first_name: "Ana", last_name: "Silva", email: "a@example.com", identification: { number: "11122233344" }, phone: { area_code: "33", number: "99999-0001" } },
    additional_info: { payer: { address: { zip_code: "35000000", street_name: "Rua A", street_number: "10" } } },
  };
  assertEquals(payerFromPayment(payment), { name: "Ana Silva", email: "a@example.com", cpf: "11122233344", phone: "33999990001", cep: "35000000", street: "Rua A", number: "10" });
  const semCaso = buildRegisterPayload({ caseId: "", paymentId: "9001", accountId: null, cb: null, payment });
  assertEquals(semCaso.case_id, null);
  assertEquals(semCaso.mp_status, "settled");
  assert(!("coverage_applied" in semCaso) && !("documentation_deadline" in semCaso));
  const comCaso = buildRegisterPayload({
    caseId: "233000061680860123", paymentId: "9001", accountId: "acc",
    cb: { amount: 100, reason: "unauthorized", coverage_applied: null, coverage_eligible: true, documentation_status: "pending", date_documentation_deadline: "2026-12-20T00:00:00.000-03:00", date_created: "2026-12-10T10:00:00.000-03:00" },
    payment,
  });
  assertEquals([comCaso.amount, comCaso.mp_reason, comCaso.coverage_applied, comCaso.coverage_eligible, comCaso.documentation_status, comCaso.date],
    [100, "unauthorized", null, true, "pending", "2026-12-10T10:00:00.000-03:00"]);
});

function fakeDb(accounts: any[]) {
  const calls = { updates: [] as any[], rpc: [] as any[] };
  const db = {
    from: () => ({
      select: () => ({ order: () => Promise.resolve({ data: accounts, error: null }) }),
      update: (v: any) => ({ eq: (_c: string, id: string) => ({ is: () => { calls.updates.push({ id, ...v }); return Promise.resolve({ error: null }); } }) }),
    }),
    rpc: (name: string, args: any) => { calls.rpc.push({ name, args }); return Promise.resolve({ data: { id: "cb1", created: true, match_status: "matched", banned: true }, error: null }); },
  };
  return { db, calls };
}

Deno.test("caso: tenta as contas até uma responder, envia X-Caller-Id e grava o seller id uma vez", async () => {
  const { db, calls } = fakeDb([
    { id: "A", name: "Conta A", access_token: "tokA", mp_user_id: null, is_active: true },
    { id: "B", name: "Conta B", access_token: "tokB", mp_user_id: null, is_active: false },
  ]);
  const seen: Array<{ url: string; caller: string | null; auth: string | null }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = String(input);
    const h = new Headers(init?.headers);
    seen.push({ url, caller: h.get("X-Caller-Id"), auth: h.get("Authorization") });
    const tok = h.get("Authorization");
    if (url.endsWith("/users/me")) return Promise.resolve(new Response(JSON.stringify({ id: tok === "Bearer tokA" ? 111 : 222 })));
    if (url.includes("/v1/chargebacks/")) {
      return Promise.resolve(tok === "Bearer tokB"
        ? new Response('{"id":233000061680860123,"payments":[9001],"amount":50,"coverage_eligible":true,"coverage_applied":null,"documentation_status":"pending","date_documentation_deadline":null,"date_created":"2026-12-10T10:00:00.000-03:00"}')
        : new Response("{}", { status: 404 }));
    }
    if (url.includes("/v1/payments/9001")) return Promise.resolve(new Response(JSON.stringify({ id: 9001, status: "charged_back", status_detail: "in_process", external_reference: "ref" })));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;
  try {
    const out = await syncMpChargeback(db, { caseId: "233000061680860123" });
    assert(out.ok && out.created && out.banned);
    assertEquals(calls.updates, [{ id: "A", mp_user_id: "111" }, { id: "B", mp_user_id: "222" }]);
    assertEquals(seen.filter((s) => s.url.includes("/v1/chargebacks/")).map((s) => s.caller), ["111", "222"]);
    const p = calls.rpc[0].args.p;
    assertEquals([calls.rpc[0].name, p.case_id, p.payment_id, p.account_id, p.mp_status, p.external_reference, p.payload.chargeback.id],
      ["mp_chargeback_register", "233000061680860123", "9001", "B", "in_process", "ref", "233000061680860123"]);
  } finally { globalThis.fetch = original; }
});

Deno.test("pagamento que não está em chargeback e sem caso não grava nada", async () => {
  const { db, calls } = fakeDb([{ id: "A", name: "Conta A", access_token: "tokA", mp_user_id: "111", is_active: true }]);
  const out = await syncMpChargeback(db, { paymentId: "9002", payment: { id: 9002, status: "approved" } });
  assertEquals([out.ok, out.skipped, calls.rpc.length], [true, "pagamento_sem_chargeback", 0]);
});
