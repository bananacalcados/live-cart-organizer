import { assertEquals, assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { __resetGateMemo, checkTemplateGate, decideGate, effectiveCategory, pickTemplateState, resolveSendContext, type TemplateState } from "./template-gate.ts";

const NOW = Date.parse("2026-12-31T12:00:00Z");
const st = (o: Partial<TemplateState> = {}): TemplateState => ({ category: "UTILITY", correctCategory: null, status: "APPROVED", checkedAt: NOW, ...o });
const decide = (o: Partial<Parameters<typeof decideGate>[0]>) =>
  decideGate({ templateName: "aviso_3", kind: "massa", state: st(), lookupFailed: false, authorized: false, fromCache: false, now: NOW, ...o });

Deno.test("utilidade aprovada passa", () => assertEquals(decide({}).allowed, true));
Deno.test("autenticação aprovada passa", () => assertEquals(decide({ state: st({ category: "AUTHENTICATION" }) }).allowed, true));
Deno.test("marketing sem autorização bloqueia com motivo legível (caso aviso_3)", () => {
  const r = decide({ state: st({ category: "MARKETING" }) });
  assertEquals([r.allowed, r.category, r.retryable], [false, "MARKETING", false]);
  assert(r.message.includes("O modelo aviso_3 agora é MARKETING na Meta"));
});
Deno.test("marketing com autorização explícita passa e registra que usou a autorização", () => {
  const r = decide({ state: st({ category: "MARKETING" }), authorized: true });
  assertEquals([r.allowed, r.usedAuthorization, r.category], [true, true, "MARKETING"]);
});
Deno.test("troca pendente para marketing bloqueia antes de acontecer", () => {
  const s = st({ correctCategory: "MARKETING" });
  assertEquals(effectiveCategory(s), "MARKETING");
  const r = decide({ state: s });
  assertEquals([r.allowed, r.reason], [false, "troca_pendente_para_MARKETING"]);
  assertEquals(decide({ state: s, authorized: true }).allowed, true);
});
Deno.test("pausado, em análise ou não encontrado bloqueia, mesmo com autorização", () => {
  assertEquals(decide({ state: st({ status: "PAUSED" }), authorized: true }).allowed, false);
  assertEquals(decide({ state: st({ status: "PENDING" }) }).allowed, false);
  assertEquals(decide({ state: null }).reason, "modelo_nao_encontrado");
});
Deno.test("autorização não libera categoria desconhecida", () => {
  assertEquals(decide({ state: st({ category: "OUTRA" }), authorized: true }).allowed, false);
});
Deno.test("consulta falhou: massa e automação bloqueiam para tentar de novo", () => {
  for (const kind of ["massa", "automacao"] as const) {
    const r = decide({ kind, lookupFailed: true, state: st({ checkedAt: NOW - 60_000 }) });
    assertEquals([r.allowed, r.retryable], [false, true]);
  }
});
Deno.test("consulta falhou: individual usa a última conferência de menos de 24 h se for utilidade/autenticação", () => {
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: st({ checkedAt: NOW - 23 * 3600_000 }) }).allowed, true);
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: st({ category: "AUTHENTICATION", checkedAt: NOW - 3600_000 }) }).allowed, true);
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: st({ checkedAt: NOW - 25 * 3600_000 }) }).allowed, false);
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: st({ category: "MARKETING", checkedAt: NOW - 3600_000 }) }).allowed, false);
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: st({ correctCategory: "MARKETING", checkedAt: NOW - 3600_000 }) }).allowed, false);
  assertEquals(decide({ kind: "individual", lookupFailed: true, state: null }).allowed, false);
});
Deno.test("idioma diferente fica com o modelo mais caro, nunca libera por engano", () => {
  const rows = [{ name: "x", language: "pt_PT", category: "UTILITY", status: "APPROVED" }, { name: "x", language: "en_US", category: "MARKETING", status: "APPROVED" },
    { name: "xy", language: "pt_BR", category: "UTILITY", status: "APPROVED" }];
  assertEquals(pickTemplateState(rows, "x", "pt_BR", NOW)?.category, "MARKETING");
  assertEquals(pickTemplateState(rows, "x", "pt_PT", NOW)?.category, "UTILITY");
  assertEquals(pickTemplateState(rows, "nada", "pt_BR", NOW), null);
});
Deno.test("navegador não burla pelo tipo: usuário logado só consegue individual ou massa", () => {
  assertEquals(resolveSendContext({ sendKind: "automacao" }, false).kind, "individual");
  // navegador não "empresta" a autorização de outro disparo informando o id dele
  assertEquals(resolveSendContext({ sendKind: "massa", sendOrigin: { kind: "dispatch", id: "1" } }, false), { kind: "massa", origin: null });
  assertEquals(resolveSendContext({ sendKind: "massa", sendOrigin: { kind: "dispatch", id: "1" } }, true), { kind: "massa", origin: { kind: "dispatch", id: "1", label: null } });
  assertEquals(resolveSendContext({ sendKind: "individual", sendOrigin: { kind: "dispatch", id: "1" } }, false).origin, null);
  assertEquals(resolveSendContext({}, true).kind, "automacao");
  assertEquals(resolveSendContext({ sendKind: "individual" }, true).kind, "individual");
});

// ── Consulta + cache + autorização, com banco e Meta simulados ──
function fakeDb(opts: { cache?: Record<string, unknown> | null; auth?: boolean } = {}) {
  const log = { upserts: [] as unknown[], alerts: [] as unknown[], authQueries: 0 };
  const db = {
    from(table: string) {
      const q: Record<string, unknown> = {
        select: () => q, eq: () => q,
        maybeSingle: () => {
          if (table === "meta_marketing_authorizations") { log.authQueries++; return Promise.resolve({ data: opts.auth ? { id: "a" } : null }); }
          return Promise.resolve({ data: opts.cache ?? null });
        },
        upsert: (row: unknown) => { log.upserts.push(row); return Promise.resolve({ error: null }); },
      };
      return q;
    },
    rpc: (_n: string, args: unknown) => { log.alerts.push(args); return Promise.resolve({ data: true, error: null }); },
  };
  return { db, log };
}
const meta = (rows: unknown[] | null, calls = { n: 0 }) => (((_u: string) => {
  calls.n++;
  return Promise.resolve(rows ? new Response(JSON.stringify({ data: rows }), { status: 200 }) : new Response("{}", { status: 500 }));
}) as unknown as typeof fetch);
const input = (db: unknown, fetchFn: typeof fetch, extra: Record<string, unknown> = {}) => ({
  supabase: db, whatsappNumberId: "n1", cred: { accessToken: "t", businessAccountId: "w" }, templateName: "aviso_3", language: "pt_BR",
  kind: "massa" as const, fetchFn, now: NOW, ...extra,
});
const tpl = (o: Record<string, unknown> = {}) => ({ name: "aviso_3", language: "pt_BR", status: "APPROVED", category: "UTILITY", ...o });

Deno.test("cache de menos de 5 min evita consultar a Meta; cache vencido consulta de novo e regrava", async () => {
  __resetGateMemo();
  const calls = { n: 0 };
  const fresh = fakeDb({ cache: { category: "UTILITY", correct_category: null, status: "APPROVED", checked_at: new Date(NOW - 4 * 60_000).toISOString() } });
  const r1 = await checkTemplateGate(input(fresh.db, meta([tpl({ category: "MARKETING" })], calls)));
  assertEquals([r1.allowed, r1.fromCache, calls.n], [true, true, 0]);

  __resetGateMemo();
  const old = fakeDb({ cache: { category: "UTILITY", correct_category: null, status: "APPROVED", checked_at: new Date(NOW - 6 * 60_000).toISOString() } });
  const r2 = await checkTemplateGate(input(old.db, meta([tpl({ category: "MARKETING" })], calls)));
  assertEquals([r2.allowed, r2.category, calls.n, old.log.upserts.length], [false, "MARKETING", 1, 1]);
  assertEquals(old.log.alerts.length, 1); // bloqueio registrado com a origem
});
Deno.test("marketing: só passa com autorização daquela origem e daquele modelo", async () => {
  __resetGateMemo();
  const no = fakeDb({ auth: false });
  assertEquals((await checkTemplateGate(input(no.db, meta([tpl({ category: "MARKETING" })]), { origin: { kind: "dispatch", id: "d1" } }))).allowed, false);
  __resetGateMemo();
  const yes = fakeDb({ auth: true });
  const r = await checkTemplateGate(input(yes.db, meta([tpl({ category: "MARKETING" })]), { origin: { kind: "dispatch", id: "d1" } }));
  assertEquals([r.allowed, r.usedAuthorization, yes.log.alerts.length], [true, true, 0]);
  __resetGateMemo();
  const noOrigin = fakeDb({ auth: true });
  assertEquals((await checkTemplateGate(input(noOrigin.db, meta([tpl({ category: "MARKETING" })])))).allowed, false);
  assertEquals(noOrigin.log.authQueries, 0);
});
Deno.test("consulta falhou: massa bloqueia; individual passa só com conferência recente", async () => {
  __resetGateMemo();
  const cache = { category: "UTILITY", correct_category: null, status: "APPROVED", checked_at: new Date(NOW - 2 * 3600_000).toISOString() };
  const a = await checkTemplateGate(input(fakeDb({ cache }).db, meta(null)));
  assertEquals([a.allowed, a.retryable], [false, true]);
  __resetGateMemo();
  assertEquals((await checkTemplateGate(input(fakeDb({ cache }).db, meta(null), { kind: "individual" }))).allowed, true);
  __resetGateMemo();
  assertEquals((await checkTemplateGate(input(fakeDb({ cache: null }).db, meta(null), { kind: "individual" }))).allowed, false);
});
Deno.test("consulta silenciosa (resumo da tela) não registra aviso", async () => {
  __resetGateMemo();
  const f = fakeDb();
  await checkTemplateGate(input(f.db, meta([tpl({ category: "MARKETING" })]), { silent: true, forceFresh: true }));
  assertEquals(f.log.alerts.length, 0);
});
