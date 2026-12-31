// Prova de cada porta: com a Meta simulada dizendo MARKETING (sem autorização), NENHUMA chamada a /messages sai.
// Nada aqui toca a Meta nem o banco reais: todo fetch é simulado.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.env.set("EDGE_TEST_NO_SERVE", "1");
Deno.env.set("SUPABASE_URL", "http://sb.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "svc-test");
Deno.env.set("SUPABASE_ANON_KEY", "anon-test");

const NUM = "11111111-1111-4111-8111-111111111111";
const DISPATCH = "22222222-2222-4222-8222-222222222222";
const FLOW = "33333333-3333-4333-8333-333333333333";

interface World { category: string; correct?: string; status?: string; metaDown?: boolean; authorized?: boolean }
const state = { world: { category: "MARKETING" } as World, messages: 0, writes: [] as { table: string; method: string; body: unknown }[] };

const rows: Record<string, (url: URL) => unknown[]> = {
  automation_dispatch_jobs: () => [],
  automation_dispatch_job_audience: () => [],
  whatsapp_numbers: () => [{ id: NUM, phone_number_id: "pn", access_token: "tok", business_account_id: "waba", provider: "meta", is_active: true, is_default: true }],
  internal_function_secrets: () => [{ value: "cron" }],
  meta_template_categories: () => [],
  meta_marketing_authorizations: () => state.world.authorized ? [{ id: "auth" }] : [],
  dispatch_history: () => [{ id: DISPATCH, status: "sending", template_name: "aviso_3", template_language: "pt_BR", template_components: [{ type: "BODY", text: "Oi" }],
    variables_config: {}, has_dynamic_vars: false, header_media_url: null, whatsapp_number_id: NUM, track_clicks: false, audience_source: "crm",
    campaign_name: "Teste", template_category: "UTILITY", template_category_at_send: "UTILITY" }],
  automation_flows: () => [{ id: FLOW, name: "Fluxo teste", is_active: true, trigger_type: "mass_audience", trigger_config: { whatsapp_instances: [NUM] } }],
  automation_steps: () => [{ id: "s1", flow_id: FLOW, step_order: 0, action_type: "send_template", action_config: { templateName: "aviso_3", language: "pt_BR", whatsappNumberId: NUM } }],
  meta_message_queue: () => [{ id: "q1", phone: "5533999990000", template_name: "aviso_3", template_language: "pt_BR", template_params: [], status: "pending", attempts: 0, max_attempts: 3, error_message: null }],
};

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const method = (init?.method || req?.method || "GET").toUpperCase();
  const headers = new Headers(init?.headers || req?.headers);
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  if (url.hostname === "graph.facebook.com") {
    if (url.pathname.endsWith("/messages")) { state.messages++; return json({ messages: [{ id: "wamid.test" }] }); }
    if (url.pathname.endsWith("/message_templates")) {
      if (state.world.metaDown) return json({ error: { message: "down" } }, 500);
      return json({ data: [{ name: url.searchParams.get("name") || "aviso_3", language: "pt_BR", status: state.world.status || "APPROVED",
        category: state.world.category, correct_category: state.world.correct, components: [{ type: "BODY", text: "Oi" }] }] });
    }
    return json({});
  }
  if (url.hostname === "sb.test") {
    const parts = url.pathname.split("/").filter(Boolean); // rest v1 <table> | rest v1 rpc <fn> | functions v1 <fn>
    if (parts[0] === "functions") return json({ success: true });
    if (parts[2] === "rpc") {
      state.writes.push({ table: `rpc:${parts[3]}`, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return json(parts[3] === "claim_dispatch_jobs" ? [{ id: "r1", phone: "5533999990000", recipient_name: "Teste" }] : null);
    }
    const table = parts[2];
    if (method !== "GET" && method !== "HEAD") {
      state.writes.push({ table, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      return json([]);
    }
    const data = (rows[table] || (() => []))(url);
    if ((headers.get("Accept") || "").includes("vnd.pgrst.object")) {
      return data.length ? json(data[0]) : json({ code: "PGRST116", details: "0 rows", message: "no rows" }, 406);
    }
    return json(data);
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

function reset(world: World) { state.world = world; state.messages = 0; state.writes = []; }
const call = (handler: (r: Request) => Response | Promise<Response>, body: unknown) =>
  handler(new Request("http://sb.test/functions/v1/x", { method: "POST", headers: { Authorization: "Bearer svc-test", "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const opts = { sanitizeOps: false, sanitizeResources: false };
let seq = 0;
// Cada cenário usa um modelo de nome novo, para a memória curta do porteiro não vazar de um teste para o outro.
const tplName = () => `aviso_${++seq}`;

Deno.test("meta-whatsapp-send-template: marketing bloqueia (409) sem chamar /messages; utilidade envia", opts, async () => {
  const { handler } = await import("../meta-whatsapp-send-template/index.ts");
  for (const sendKind of ["massa", "automacao", "individual", undefined]) {
    reset({ category: "MARKETING" });
    const res = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind });
    const out = await res.json();
    assertEquals([res.status, out.blocked, out.code, state.messages], [409, true, "TEMPLATE_GATE", 0]);
    assert(state.writes.some((w) => w.table === "rpc:meta_template_gate_alert"), "bloqueio precisa ficar registrado");
  }
  reset({ category: "UTILITY", correct: "MARKETING" });
  assertEquals((await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM })).status, 409);
  assertEquals(state.messages, 0);
  reset({ category: "UTILITY", status: "PAUSED" });
  assertEquals((await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "individual" })).status, 409);
  assertEquals(state.messages, 0);
  reset({ category: "UTILITY", metaDown: true });
  const down = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "individual" });
  assertEquals([down.status, (await down.json()).retryable, state.messages], [409, true, 0]);

  reset({ category: "UTILITY" }); // controle: o mesmo teste enxerga o envio quando ele acontece
  const ok = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "individual" });
  assertEquals([ok.status, state.messages], [200, 1]);
  reset({ category: "MARKETING", authorized: true });
  const auth = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "massa", sendOrigin: { kind: "dispatch", id: DISPATCH } });
  assertEquals([auth.status, state.messages], [200, 1]);

  // Usuário logado informando a origem autorizada de outro disparo: não vale, continua barrado.
  reset({ category: "MARKETING", authorized: true });
  const borrowed = await handler(new Request("http://sb.test/functions/v1/x", { method: "POST",
    headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "massa", sendOrigin: { kind: "dispatch", id: DISPATCH } }) }));
  await borrowed.text();
  assert(borrowed.status !== 200, "não pode enviar");
  assertEquals(state.messages, 0);
});

Deno.test("meta-whatsapp-send-template (fila): item barrado fica pendente, sem tentativa e sem /messages", opts, async () => {
  const { handler } = await import("../meta-whatsapp-send-template/index.ts");
  rows.meta_message_queue = () => [{ id: "q1", phone: "5533999990000", template_name: `fila_${++seq}`, template_language: "pt_BR", template_params: [], status: "pending", attempts: 0, max_attempts: 3, error_message: null }];
  reset({ category: "MARKETING" });
  const res = await call(handler, { queueIds: ["q1"], whatsappNumberId: NUM });
  const out = await res.json();
  assertEquals([state.messages, out.results[0].blocked], [0, true]);
  const upd = state.writes.filter((w) => w.table === "meta_message_queue");
  assert(upd.every((w) => !("status" in (w.body as object)) && !("attempts" in (w.body as object))), "não pode virar enviado/falha nem gastar tentativa");
});

Deno.test("meta-template-send: marketing bloqueia sem chamar /messages; utilidade envia", opts, async () => {
  const { handler } = await import("../meta-template-send/index.ts");
  reset({ category: "MARKETING" });
  const res = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "individual" });
  assertEquals([res.status, state.messages], [409, 0]);
  reset({ category: "UTILITY", metaDown: true });
  assertEquals((await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM })).status, 409);
  assertEquals(state.messages, 0);
  reset({ category: "AUTHENTICATION" });
  const ok = await call(handler, { phone: "5533999990000", templateName: tplName(), whatsappNumberId: NUM, sendKind: "individual" });
  assertEquals([ok.status, state.messages], [200, 1]);
});

Deno.test("dispatch-worker: marketing pausa o disparo com o motivo, sem pegar ninguém e sem /messages", opts, async () => {
  const { handler } = await import("../dispatch-worker/index.ts");
  const base = rows.dispatch_history;
  const withTpl = (name: string) => { rows.dispatch_history = () => [{ ...(base(new URL("http://x")) as Record<string, unknown>[])[0], template_name: name }]; };

  withTpl(tplName()); reset({ category: "MARKETING" });
  const out = await (await call(handler, { dispatchId: DISPATCH })).json();
  assertEquals([out.blocked, out.paused, state.messages], ["template_gate", true, 0]);
  assert(!state.writes.some((w) => w.table === "rpc:claim_dispatch_jobs"), "ninguém pode ser reservado");
  const pause = state.writes.find((w) => w.table === "dispatch_history" && w.method === "PATCH")?.body as Record<string, unknown>;
  assertEquals(pause?.status, "scheduled_paused");
  assert(String(pause?.pause_reason).includes("MARKETING"));

  withTpl(tplName()); reset({ category: "MARKETING" }); // teste de disparo também é barrado
  const test = await (await call(handler, { dispatchId: DISPATCH, testPhone: "5533999990000" })).json();
  assertEquals([test.success, state.messages], [false, 0]);

  withTpl(tplName()); reset({ category: "UTILITY", metaDown: true }); // consulta falhou: não pausa, não perde ninguém
  const down = await (await call(handler, { dispatchId: DISPATCH })).json();
  assertEquals([down.retryable, down.paused, state.messages], [true, false, 0]);
  assert(!state.writes.some((w) => w.table === "dispatch_history"), "disparo continua na fila para a próxima rodada");
  assert(!state.writes.some((w) => w.table === "rpc:claim_dispatch_jobs"));

  withTpl(tplName()); reset({ category: "MARKETING", authorized: true }); // autorizado: envia e grava a categoria conferida
  let claims = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = ((i: string | URL | Request, init?: RequestInit) => {
    const u = String(i instanceof Request ? i.url : i);
    if (u.endsWith("/rpc/claim_dispatch_jobs") && ++claims > 1) return Promise.resolve(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }));
    return origFetch(i as RequestInfo, init);
  }) as typeof fetch;
  try {
    const sentOut = await (await call(handler, { dispatchId: DISPATCH })).json();
    assertEquals([sentOut.sent, state.messages], [1, 1]);
    const stamp = state.writes.find((w) => w.table === "rpc:dispatch_stamp_gate_category")?.body as Record<string, unknown>;
    assertEquals(stamp?.p_category, "MARKETING");
  } finally { globalThis.fetch = origFetch; rows.dispatch_history = base; }
});

Deno.test("automation-dispatch-audience: marketing pausa o lote com o motivo, sem /messages e sem marcar ninguém", opts, async () => {
  const { handler } = await import("../automation-dispatch-audience/index.ts");
  const stepsBase = rows.automation_steps;
  const withTpl = (name: string) => { rows.automation_steps = () => [{ ...(stepsBase(new URL("http://x")) as Record<string, unknown>[])[0], action_config: { templateName: name, language: "pt_BR", whatsappNumberId: NUM } }]; };
  rows.automation_dispatch_jobs = () => [{ id: "j1", flow_id: FLOW, status: "running", started_at: new Date().toISOString(), sent: 0, failed: 0, skipped: 0, total_audience: 10, current_offset: 0, batch_size: 100,
    audience_cached_at: new Date().toISOString() }];
  rows.automation_dispatch_job_audience = () => [{ pos: 0, recipient: { phone: "5533999990000", name: "Cliente Teste" } }];
  try {
    withTpl(tplName()); reset({ category: "MARKETING" });
    const res = await call(handler, { jobId: "j1" });
    const out = await res.json();
    assertEquals([out.blocked, out.code, out.paused, state.messages], [true, "TEMPLATE_GATE", true, 0]);
    const job = state.writes.find((w) => w.table === "automation_dispatch_jobs" && (w.body as Record<string, unknown>)?.status === "paused")?.body as Record<string, unknown>;
    assert(String(job?.error_message).includes("MARKETING"), "lote pausado com o motivo");
    assert(!state.writes.some((w) => w.table === "automation_dispatch_sent"), "ninguém pode ficar como 'já recebeu'");

    withTpl(tplName()); reset({ category: "UTILITY", metaDown: true });
    const down = await (await call(handler, { jobId: "j1" })).json();
    assertEquals([down.blocked, down.retryable, down.paused, state.messages], [true, true, false, 0]);
    assert(!state.writes.some((w) => w.table === "automation_dispatch_jobs" && (w.body as Record<string, unknown>)?.status === "paused"));
  } finally { rows.automation_steps = stepsBase; }
});
