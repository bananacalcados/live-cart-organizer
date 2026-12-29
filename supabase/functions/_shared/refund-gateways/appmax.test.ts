// O que a Appmax considera "pedido pago" para estorno.
// "autorizado" = análise em andamento (mesma regra do appmax-webhook): o
// pagamento ainda não foi capturado, então não pode ser estornado.
// Rodar com: deno test --allow-env supabase/functions/_shared/refund-gateways/
import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { appmaxCheckPayment, appmaxCheckRefund, appmaxExecuteRefund } from "./appmax.ts";

const ORDER = "900100";
const TOTAL = 199.99;

/** Credencial da Appmax + linhas de gateway_refunds (controle próprio) para o pedido. */
function fakeSupabase(refunds: { id: string; amount: number; status: string }[] = []) {
  const row = { merchant_client_id: "cid", merchant_client_secret: "secret" };
  return {
    from: (table: string) => {
      const q: any = {
        select: () => q, eq: () => q, in: () => q, limit: () => q,
        maybeSingle: async () => ({ data: row }),
        then: (ok: any) => ok({ data: table === "gateway_refunds" ? refunds : [], error: null }),
      };
      return q;
    },
  };
}

/** Responde como a Appmax: token, pedido com o status dado e o endpoint de estorno. */
function stubFetch(status: string, extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const bodies: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("refund-request")) bodies.push(JSON.parse(String(init?.body || "{}")));
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.includes("oauth2/token")) return Promise.resolve(json({ access_token: "tok" }));
    if (url.includes("refund-request")) return Promise.resolve(json({ data: { id: 1, status: "solicitado" } }));
    return Promise.resolve(json({ data: { order: { id: ORDER, status, total_paid: 19999, payment_type: "pix", ...extra } } }));
  }) as typeof fetch;
  return { calls, bodies, restore: () => { globalThis.fetch = real; } };
}

Deno.test("autorizado não é pago: a conferência bloqueia", async () => {
  const f = stubFetch("autorizado");
  const check = await appmaxCheckPayment(fakeSupabase(), ORDER, TOTAL, TOTAL);
  f.restore();
  assertEquals(check.ok, false);
  assertStringIncludes(String(check.error), "em análise");
});

Deno.test("autorizado não é pago: o estorno não é chamado", async () => {
  const f = stubFetch("authorized");
  const res = await appmaxExecuteRefund(fakeSupabase(), ORDER, TOTAL);
  f.restore();
  assertEquals(res.kind, "failed");
  assertEquals(f.calls.some((u) => u.includes("refund-request")), false);
});

Deno.test("aprovado continua elegível com o valor integral", async () => {
  const f = stubFetch("aprovado");
  const check = await appmaxCheckPayment(fakeSupabase(), ORDER, TOTAL, TOTAL);
  f.restore();
  assertEquals(check.ok, true);
  assertEquals(check.remaining, TOTAL);
});

// ── Estorno parcial com controle próprio (liberado pelo dono em 29/12) ──

Deno.test("parcial: valor menor que a cobrança é aceito e sobra o resto", async () => {
  const f = stubFetch("aprovado");
  const check = await appmaxCheckPayment(fakeSupabase(), ORDER, TOTAL, 80);
  f.restore();
  assertEquals(check.ok, true);
  assertEquals(check.remaining, TOTAL);
  assertEquals(check.refundedSoFar, 0);
});

Deno.test("parcial: o que o sistema já estornou sai do saldo e não se repete", async () => {
  const f = stubFetch("estornado_parcialmente");
  const sb = fakeSupabase([{ id: "a", amount: 80, status: "concluido" }]);
  const ok = await appmaxCheckPayment(sb, ORDER, TOTAL, 119.99);
  const over = await appmaxCheckPayment(sb, ORDER, TOTAL, 120);
  f.restore();
  assertEquals(ok.ok, true);
  assertEquals(ok.remaining, 119.99);
  assertEquals(ok.refundedSoFar, 80);
  assertEquals(over.ok, false);
  assertStringIncludes(String(over.error), "maior que o disponível");
});

Deno.test("parcial: estorno em processamento ou verificação também conta no saldo", async () => {
  const f = stubFetch("aprovado");
  const check = await appmaxCheckPayment(fakeSupabase([{ id: "a", amount: 150, status: "verificar" }]), ORDER, TOTAL, 60);
  f.restore();
  assertEquals(check.ok, false);
  assertEquals(check.remaining, 49.99);
});

Deno.test("parcial: a própria solicitação não é contada duas vezes", async () => {
  const f = stubFetch("aprovado");
  const check = await appmaxCheckPayment(fakeSupabase([{ id: "eu", amount: 80, status: "processando" }]), ORDER, TOTAL, 80, "eu");
  f.restore();
  assertEquals(check.ok, true);
  assertEquals(check.remaining, TOTAL);
});

Deno.test("parcial feito fora do sistema bloqueia até ser registrado", async () => {
  const f = stubFetch("estornado_parcialmente");
  const check = await appmaxCheckPayment(fakeSupabase(), ORDER, TOTAL, 50);
  f.restore();
  assertEquals(check.ok, false);
  assertStringIncludes(String(check.error), "fora do sistema");
});

Deno.test("Appmax mostra mais estorno do que o controle conhece: bloqueia", async () => {
  const f = stubFetch("aprovado", { refunded_amount: 9000 });
  const check = await appmaxCheckPayment(fakeSupabase([{ id: "a", amount: 50, status: "concluido" }]), ORDER, TOTAL, 20);
  f.restore();
  assertEquals(check.ok, false);
  assertStringIncludes(String(check.error), "fora do sistema");
});

Deno.test("tudo já estornado pelo controle: saldo zero", async () => {
  const f = stubFetch("estornado_parcialmente");
  const check = await appmaxCheckPayment(fakeSupabase([{ id: "a", amount: 100, status: "concluido" }, { id: "b", amount: 99.99, status: "concluido_manual" }]), ORDER, TOTAL, 10);
  f.restore();
  assertEquals(check.ok, false);
  assertEquals(check.remaining, 0);
});

Deno.test("parcial envia type partial com o valor em centavos; integral continua total", async () => {
  const f = stubFetch("aprovado");
  const part = await appmaxExecuteRefund(fakeSupabase(), ORDER, 80.5, { partial: true, localTotal: TOTAL });
  const full = await appmaxExecuteRefund(fakeSupabase(), ORDER, TOTAL);
  f.restore();
  assertEquals(part.kind, "processing");
  assertEquals(f.bodies[0], { order_id: Number(ORDER), type: "partial", value: 8050 });
  assertEquals(full.kind, "processing");
  assertEquals(f.bodies[1].type, "total");
});

Deno.test("parcial em pedido já todo estornado não chama a Appmax", async () => {
  const f = stubFetch("estornado");
  const res = await appmaxExecuteRefund(fakeSupabase(), ORDER, 50, { partial: true });
  f.restore();
  assertEquals(res.kind, "failed");
  assertEquals(f.calls.some((u) => u.includes("refund-request")), false);
});

Deno.test("conferência do parcial: só conclui com prova", async () => {
  const paid = stubFetch("aprovado");
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 80, { priorRefunded: 0 }), "not_refunded");
  paid.restore();
  const partial = stubFetch("estornado_parcialmente");
  // primeiro parcial do pedido: o status prova
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 80, { priorRefunded: 0 }), "done");
  // segundo parcial: status já era parcial, sem valor do aviso continua pendente
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 40, { priorRefunded: 80 }), "pending");
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 40, { priorRefunded: 80, webhookRefundValue: 99 }), "pending");
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 40, { priorRefunded: 80, webhookRefundValue: 40 }), "done");
  partial.restore();
  const field = stubFetch("estornado_parcialmente", { refunded_amount: 12000 });
  assertEquals(await appmaxCheckRefund(fakeSupabase(), ORDER, 40, { priorRefunded: 80 }), "done");
  field.restore();
});
