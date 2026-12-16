import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
import ts from "typescript";
import { orderInstagram, selfservicePhoneKey } from "../../supabase/functions/_shared/selfservice-identity";
import { resolveOrderChoice, choiceIdentity } from "../../supabase/functions/_shared/selfservice-order-choice";
import { registrationCustomerIds } from "../../supabase/functions/_shared/registration-customer";

// Execute the actual edge handler with every database/provider replaced in memory.
const source = readFileSync("supabase/functions/live-selfservice/index.ts", "utf8").replace(/^import .*;\s*$/gm, "");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const phone = "5533999994550";
const eventId = "11111111-1111-4111-8111-111111111111";
const accessId = "22222222-2222-4222-8222-222222222222";
type Row = Record<string, any>;
function fixture(ids = ["x", "y"], eventExtra: Record<string, any> = {}) {
  const tables: Record<string, Row[]> = {
    events: [{ id: eventId, self_service_slug: "teste", name: "Live teste", operation_mode: "whatsapp_autoatendimento", ...eventExtra }],
    orders: ids.map((id) => ({ id, event_id: eventId, customer_id: id, phone_last4: "4550", stage: "incomplete_order", is_paid: false,
      paid_externally: false, merged_into_order_id: null, created_at: new Date().toISOString(),
      products: [{ title: `Produto ${id}`, price: 159.99, quantity: 1, image: null }] })),
    customers: ids.map((id) => ({ id, instagram_handle: `pessoa_${id}`, whatsapp: "" })),
    live_selfservice_accesses: [], customer_registrations: [], customers_unified: [], event_leads: [], app_settings: [], live_whatsapp_clicks: [],
  };
  const writes: { table: string; payload: Row; ids: string[] }[] = [];
  const queries: { table: string; filters: [string, string, any][] }[] = [];
  let failCandidates = false;
  class Query {
    filters: [string, string, any][] = [];
    mode = "read"; payload: Row = {}; cap = Infinity; single = false;
    constructor(public table: string) {}
    select() { return this; }
    eq(k: string, v: any) { this.filters.push(["eq", k, v]); return this; }
    neq(k: string, v: any) { this.filters.push(["neq", k, v]); return this; }
    is(k: string, v: any) { this.filters.push(["is", k, v]); return this; }
    not(k: string, _op: string, v: any) { this.filters.push(["not", k, v]); return this; }
    in(k: string, v: any) { this.filters.push(["in", k, v]); return this; }
    overlaps(k: string, v: any) { this.filters.push(["overlaps", k, v]); return this; }
    ilike(k: string, v: string) { this.filters.push(["ilike", k, v]); return this; }
    or() { this.filters.push(["blank_phone", "whatsapp", null]); return this; }
    gt(k: string, v: any) { this.filters.push(["gt", k, v]); return this; }
    order() { return this; }
    limit(n: number) { this.cap = n; return this; }
    maybeSingle() { this.single = true; return this; }
    update(v: Row) { this.mode = "update"; this.payload = v; return this; }
    insert(v: Row) { this.mode = "insert"; this.payload = v; return this; }
    then(resolve: (v: any) => any, reject?: (e: any) => any) {
      const matches = (r: Row) => this.filters.every(([op, k, v]) => {
        if (op === "eq") return r[k] === v;
        if (op === "neq") return r[k] !== v;
        if (op === "is") return (r[k] ?? null) === v;
        if (op === "not") return (r[k] ?? null) !== v;
        if (op === "in") return v.includes(r[k]);
        if (op === "overlaps") return (r[k] || []).some((id: string) => v.includes(id));
        if (op === "ilike") return String(r[k] || "").endsWith(v.replace(/^%/, ""));
        if (op === "blank_phone") return !r[k];
        if (op === "gt") return Number(r[k] || 0) > v;
        return true;
      });
      if (this.mode === "read") queries.push({ table: this.table, filters: [...this.filters] });
      if (failCandidates && this.table === "orders" && this.filters.some((f) => f[1] === "phone_last4")) {
        return Promise.resolve({ data: null, error: { message: "simulated" } }).then(resolve, reject);
      }
      let rows = (tables[this.table] || []).filter(matches).slice(0, this.cap);
      if (this.mode === "update") {
        writes.push({ table: this.table, payload: this.payload, ids: rows.map((r) => r.id) });
        rows.forEach((r) => Object.assign(r, this.payload));
      } else if (this.mode === "insert") {
        const r = { id: `insert-${writes.length}`, ...this.payload };
        (tables[this.table] ||= []).push(r); rows = [r];
        writes.push({ table: this.table, payload: this.payload, ids: [r.id] });
      }
      const data = rows.map((r) => this.table === "orders" ? { ...r,
        customer: tables.customers.find((c) => c.id === r.customer_id),
        registration: tables.customer_registrations.find((c) => c.order_id === r.id) || null,
      } : { ...r });
      return Promise.resolve({ data: this.single ? data[0] || null : data, error: null, count: data.length }).then(resolve, reject);
    }
  }
  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === "live_member_rate_limit") return { data: true, error: null };
    if (name === "selfservice_capture_initial") {
      if (!tables.live_selfservice_accesses.some((a) => a.id === accessId)) tables.live_selfservice_accesses.push({
        id: accessId, event_id: eventId, entered_phone: args.p_phone, phone_key: selfservicePhoneKey(args.p_phone),
        instagram: args.p_instagram, order_ids: [], metadata: {}, whatsapp_confirmed_at: null, registered_at: null,
      });
      return { data: { access_id: accessId, order_ids: [] }, error: null };
    }
    return { data: [], error: null };
  });
  let handler: ((req: Request) => Promise<Response>) | undefined;
  const forbiddenFetch = vi.fn(() => { throw new Error("No provider may be called in this test"); });
  runInNewContext(compiled, {
    Deno: { env: { get: () => "mock-only" }, serve: (h: typeof handler) => { handler = h; } },
    createClient: () => ({ from: (t: string) => new Query(t), rpc }),
    withAccessLog: (_: string, h: typeof handler) => h,
    normalizeBrPhone: (p: string) => { let n = String(p || "").replace(/\D/g, ""); if (n.length <= 11) n = "55" + n; return n.length === 13 ? n : null; },
    resolveEventNumber: async () => ({ id: null, targetPhone: "5533999991111" }),
    resolveSelfserviceAdvertising: async () => ({ mode: "refused" }), cleanSelfserviceSignals: () => ({}),
    orderInstagram, selfservicePhoneKey, resolveOrderChoice, choiceIdentity, registrationCustomerIds,
    registrationAddressFieldError: () => null,
    Request, Response, Headers, URL, TextEncoder, crypto: webcrypto, fetch: forbiddenFetch,
    console: { error: (...a: any[]) => { if (process.env.SS_DEBUG) console.log(...a); }, warn: () => {} },
  });
  const request = async (body: Row) => {
    if (!handler) throw new Error("Missing handler");
    const response = await handler(new Request("http://localhost/test", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "teste", phone, instagram: "@errado", ...body }) }));
    return { status: response.status, data: await response.json() };
  };
  return { tables, writes, queries, rpc, request, forbiddenFetch, fail: () => { failCandidates = true; } };
}
const details = { full_name: "Pessoa Teste", cpf: "52998224725", email: "pessoa@exemplo.com.br", cep: "35000000", address: "Rua Teste", address_number: "10", city: "Governador Valadares", state: "MG" };

describe("cadastro real da live com serviços simulados", () => {
  it("empate retorna somente @, produtos e total, sem expor ficha ou telefone", async () => {
    const f = fixture(); const { data } = await f.request({ action: "identify" });
    expect(data.needs_order_choice).toBe(true);
    expect(data.orders).toEqual([]);
    expect(data.candidates.map((c: Row) => c.instagram)).toEqual(["pessoa_x", "pessoa_y"]);
    expect(Object.keys(data.candidates[0]).sort()).toEqual(["id", "instagram", "products", "total"]);
    expect(data.details).toBeUndefined();
    expect(f.writes.every((w) => w.table === "live_selfservice_accesses")).toBe(true);
    expect(f.forbiddenFetch).not.toHaveBeenCalled();
  });
  it("escolher Y e cadastrar grava somente Y e usa o @ da equipe na mensagem pronta", async () => {
    const f = fixture(); await f.request({ action: "identify", selected_order_id: "y" });
    const { data, status } = await f.request({ action: "register", access_id: accessId, selected_order_id: "y", order_ids: ["y"], details });
    expect(status).toBe(200); expect(data.has_order).toBe(true);
    expect(data.text).toContain("@pessoa_y"); expect(data.text).not.toContain("@errado");
    expect(f.tables.customers.find((c) => c.id === "x")?.whatsapp).toBe("");
    expect(f.tables.customer_registrations.map((r) => r.order_id)).toEqual(["y"]);
    expect(f.tables.live_selfservice_accesses[0].whatsapp_confirmed_at).toBeNull();
    expect(f.forbiddenFetch).not.toHaveBeenCalled();
  });
  it("pedido completo de X não compete nem é alterado ao cadastrar Y", async () => {
    const f = fixture(); f.tables.customers[0].whatsapp = phone;
    const { data } = await f.request({ action: "identify" });
    expect(data.needs_order_choice).toBeUndefined(); expect(data.orders.map((o: Row) => o.id)).toEqual(["y"]);
    await f.request({ action: "register", access_id: accessId, selected_order_id: "y", order_ids: ["y"], details });
    expect(f.tables.customer_registrations.map((r) => r.order_id)).toEqual(["y"]);
  });
  it("não aceita trocar o ID escolhido escondido no envio do cadastro", async () => {
    const f = fixture(); await f.request({ action: "identify", selected_order_id: "y" }); f.writes.length = 0;
    const { status } = await f.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details });
    expect(status).toBe(409); expect(f.writes).toEqual([]); expect(f.forbiddenFetch).not.toHaveBeenCalled();
  });
  it("pedido pago entre escolha e cadastro exige reidentificar, sem gravar ficha", async () => {
    const f = fixture(); await f.request({ action: "identify", selected_order_id: "y" }); f.tables.orders[1].is_paid = true; f.writes.length = 0;
    const { status } = await f.request({ action: "register", access_id: accessId, selected_order_id: "y", order_ids: ["y"], details });
    expect(status).toBe(409); expect(f.writes).toEqual([]);
  });
  it("telefone parcial de quatro dígitos é preenchido sem mexer no @", async () => {
    const f = fixture(["x"]); f.tables.customers[0].whatsapp = "4550";
    await f.request({ action: "identify" });
    await f.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details });
    expect(f.tables.customers[0]).toMatchObject({ whatsapp: phone, instagram_handle: "pessoa_x" });
  });
  it("falha na leitura não associa pedido nem grava dados", async () => {
    const f = fixture(); f.fail(); const { status } = await f.request({ action: "identify" });
    expect(status).toBe(500); expect(f.writes).toEqual([]); expect(f.rpc).not.toHaveBeenCalledWith("selfservice_capture_initial", expect.anything());
  });
  it("consulta candidatos por evento/final em lote, sem consulta por pedido", async () => {
    const f = fixture(); await f.request({ action: "identify" });
    const reads = f.queries.filter((q) => q.table === "orders");
    expect(reads).toHaveLength(1);
    expect(reads[0].filters).toContainEqual(["eq", "event_id", eventId]);
    expect(reads[0].filters).toContainEqual(["eq", "phone_last4", "4550"]);
    expect(f.queries.filter((q) => q.filters.some((r) => r[0] === "overlaps"))).toHaveLength(1);
  });
});
// Etapa 2 do cadastro da live: chave por evento "tela de cadastro sem produtos".
const KEY = "self_service_hide_order_on_registration";
const leaks = (value: unknown) => /Produto|159|products|pix_total|shipping|installment|payment_window/.test(JSON.stringify(value));
describe("tela de cadastro sem produtos (chave por evento)", () => {
  it("chave desligada: respostas idênticas às de um evento sem a chave", async () => {
    for (const ids of [["x"], ["x", "y"]]) {
      const before = fixture(ids); const off = fixture(ids, { [KEY]: false });
      for (const body of [{ action: "event" }, { action: "capture" }, { action: "identify" }]) {
        const a = await before.request(body); const b = await off.request(body);
        const strip = (d: Row) => JSON.parse(JSON.stringify(d, (k, v) => k === "created_at" ? "t" : v));
        expect(strip(b.data)).toEqual(strip(a.data)); expect(b.status).toBe(a.status);
      }
      expect(off.tables.live_selfservice_accesses[0].metadata.hide_order_screen).toBeUndefined();
    }
    const off = fixture(["x"], { [KEY]: false }); await off.request({ action: "identify" });
    const { data } = await off.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details });
    expect(data.text).toMatch(/Pode enviar o link do meu carrinho\?$/);
  });
  it("chave ligada: identify não devolve produto, valor nem id do pedido, mas guarda o vínculo", async () => {
    const f = fixture(["x"], { [KEY]: true });
    const event = await f.request({ action: "event" });
    expect(event.data.event.hide_order_on_registration).toBe(true);
    const capture = await f.request({ action: "capture" });
    expect(capture.data.order_ids).toBeUndefined();
    const { data } = await f.request({ action: "identify" });
    expect(data.orders).toHaveLength(1);
    expect(Object.keys(data.orders[0]).sort()).toEqual(["created_at", "id", "registered_at", "registration_confirmed"]);
    expect(data.orders[0].id).toBeNull(); expect(data.selected_order_id).toBeNull();
    expect(leaks(data)).toBe(false); expect(JSON.stringify(data)).not.toContain('"x"');
    expect(f.tables.live_selfservice_accesses[0].order_ids).toEqual(["x"]);
    expect(f.tables.live_selfservice_accesses[0].metadata.hide_order_screen).toBe(true);
  });
  it("chave ligada: cadastro vincula o pedido, mantém o #código e usa a mensagem de cadastro", async () => {
    const f = fixture(["x"], { [KEY]: true }); await f.request({ action: "identify" });
    const { data, status } = await f.request({ action: "register", access_id: accessId, order_ids: [], details });
    expect(status).toBe(200);
    expect(data.text).toMatch(/^Oii, aqui é a @pessoa_x, já preenchi meu cadastro #[A-Z0-9]{5}\. Pode confirmar meu cadastro para a live\?$/);
    expect(data.text).not.toMatch(/carrinho/i);
    const access = f.tables.live_selfservice_accesses[0];
    expect(access.order_ids).toEqual(["x"]); expect(access.confirm_code).toBe(data.code); expect(access.whatsapp_confirmed_at).toBeNull();
    expect(f.tables.customer_registrations.map((r) => r.order_id)).toEqual(["x"]);
    expect(f.forbiddenFetch).not.toHaveBeenCalled();
  });
  it("chave ligada: pedido só mostra o id depois do cadastro confirmado (botão de pagar)", async () => {
    const f = fixture(["x"], { [KEY]: true });
    f.tables.live_selfservice_accesses.push({ id: "old", event_id: eventId, entered_phone: phone, confirmed_phone_key: selfservicePhoneKey(phone), whatsapp_confirmed_at: "2026-12-15T00:00:00Z", order_ids: ["x"], metadata: {} });
    const { data } = await f.request({ action: "identify" });
    expect(data.orders[0]).toMatchObject({ id: "x", registration_confirmed: true }); expect(leaks(data)).toBe(false);
  });
  it("chave ligada: mesmo final com @ em todos escolhe só pelo @, sem produto nem valor", async () => {
    const f = fixture(["x", "y"], { [KEY]: true });
    const first = await f.request({ action: "identify" });
    expect(first.data.needs_order_choice).toBe(true);
    expect(first.data.candidates).toEqual([{ instagram: "pessoa_x" }, { instagram: "pessoa_y" }]);
    expect(leaks(first.data)).toBe(false);
    const wrong = await f.request({ action: "identify", selected_instagram: "@outra" });
    expect(wrong.status).toBe(409);
    const pick = await f.request({ action: "identify", selected_instagram: "@Pessoa_Y" });
    expect(pick.data.needs_order_choice).toBeUndefined(); expect(pick.data.orders).toHaveLength(1); expect(leaks(pick.data)).toBe(false);
    const { data, status } = await f.request({ action: "register", access_id: accessId, order_ids: [], details });
    expect(status).toBe(200); expect(data.text).toContain("@pessoa_y");
    expect(f.tables.customer_registrations.map((r) => r.order_id)).toEqual(["y"]);
    expect(f.tables.live_selfservice_accesses[0].order_ids).toEqual(["y"]);
  });
  it("chave ligada: id escondido enviado pelo navegador não escolhe pedido", async () => {
    const f = fixture(["x", "y"], { [KEY]: true });
    const { data } = await f.request({ action: "identify", selected_order_id: "y" });
    expect(data.needs_order_choice).toBe(true); expect(f.tables.live_selfservice_accesses[0].order_ids).toEqual([]);
  });
  it("chave ligada: empate sem @ não chuta — cadastra sem pedido e deixa para a equipe", async () => {
    const f = fixture(["x", "y"], { [KEY]: true }); f.tables.customers[1].instagram_handle = "";
    const { data } = await f.request({ action: "identify" });
    expect(data.needs_order_choice).toBeUndefined(); expect(data.orders).toEqual([]); expect(leaks(data)).toBe(false);
    const reg = await f.request({ action: "register", access_id: accessId, order_ids: [], details });
    expect(reg.status).toBe(200); expect(reg.data.text).toMatch(/Pode confirmar meu cadastro para a live\?$/);
    expect(f.tables.customer_registrations).toEqual([]);
    expect(f.tables.live_selfservice_accesses[0].order_ids).toEqual([]);
    expect(f.tables.customers.map((c) => c.whatsapp)).toEqual(["", ""]);
  });
  it("a confirmação por código e o envio do link do carrinho não leem a chave", () => {
    const start = source.indexOf('if (action === "confirmed" || action === "send_cart"'); const end = source.indexOf('const slug = String(body.slug');
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start);
    expect(source.slice(0, end)).not.toMatch(/hideOrder|hide_order/);
  });
});
// Campo "número que calça": chave por evento, pergunta opcional que nunca trava o cadastro.
const SHOE = "self_service_ask_shoe_size";
const shoeCalls = (f: ReturnType<typeof fixture>) => f.rpc.mock.calls.filter((c) => c[0] === "selfservice_save_shoe_size");
describe("número que calça no cadastro da live (chave por evento)", () => {
  it("chave desligada: respostas idênticas e nada é gravado mesmo se o navegador mandar o número", async () => {
    const before = fixture(["x"]); const off = fixture(["x"], { [SHOE]: false });
    for (const body of [{ action: "event" }, { action: "capture" }, { action: "identify" }]) {
      const a = await before.request(body); const b = await off.request(body);
      const strip = (d: Row) => JSON.parse(JSON.stringify(d, (k, v) => k === "created_at" ? "t" : v));
      expect(strip(b.data)).toEqual(strip(a.data)); expect(b.status).toBe(a.status);
    }
    const a = await before.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details });
    const b = await off.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details, shoe_size: 37 });
    const noCode = (t: string) => t.replace(/#[A-Z0-9]{5}/, "#CODE");
    expect(b.status).toBe(200); expect(b.data.text).toMatch(/#[A-Z0-9]{5}\./); expect(noCode(b.data.text)).toBe(noCode(a.data.text));
    expect(shoeCalls(off)).toEqual([]);
  });
  it("chave ligada: grava o número válido e a mensagem com o código não muda", async () => {
    const base = fixture(["x"]); await base.request({ action: "identify" });
    const plain = await base.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details });
    const f = fixture(["x"], { [SHOE]: true });
    expect((await f.request({ action: "event" })).data.event.ask_shoe_size).toBe(true);
    await f.request({ action: "identify" });
    const { status, data } = await f.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details, shoe_size: "37" });
    const noCode = (t: string) => t.replace(/#[A-Z0-9]{5}/, "#CODE");
    expect(status).toBe(200); expect(data.text).toMatch(/#[A-Z0-9]{5}\./); expect(noCode(data.text)).toBe(noCode(plain.data.text));
    expect(shoeCalls(f)).toHaveLength(1);
    expect(shoeCalls(f)[0][1]).toMatchObject({ p_size: 37 });
    expect(String(shoeCalls(f)[0][1].p_phone_suffix8)).toMatch(/^\d{8}$/);
  });
  it("chave ligada: sem resposta, resposta inválida ou falha ao gravar não impedem o cadastro", async () => {
    for (const shoe of [undefined, "", "99", "trinta e sete", "37/38"]) {
      const f = fixture(["x"], { [SHOE]: true }); await f.request({ action: "identify" });
      const { status, data } = await f.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details, shoe_size: shoe });
      expect(status).toBe(200); expect(data.ok).toBe(true); expect(shoeCalls(f)).toEqual([]);
    }
    const f = fixture(["x"], { [SHOE]: true }); await f.request({ action: "identify" });
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async (name: string, args: Row) => { if (name === "selfservice_save_shoe_size") throw new Error("falha simulada"); return original(name, args); });
    const { status, data } = await f.request({ action: "register", access_id: accessId, selected_order_id: "x", order_ids: ["x"], details, shoe_size: 38 });
    expect(status).toBe(200); expect(data.ok).toBe(true);
  });
  it("a confirmação por código e o envio do link do carrinho não leem a chave", () => {
    const end = source.indexOf('const slug = String(body.slug');
    expect(end).toBeGreaterThan(0); expect(source.slice(0, end)).not.toMatch(/askShoe|ask_shoe_size|selfservice_save_shoe_size/);
  });
});
