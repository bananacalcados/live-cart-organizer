import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { awayPhoneKey, awaySkipReason, maybeSendAwayMessage, type AwayConfig } from "./away-message.ts";

const N = "inst-1";
const cfg: AwayConfig = { enabled: true, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-01-04T12:00:00Z", text: "recesso", whatsapp_number_ids: [N], period_key: "p" };
const now = Date.parse("2027-01-02T15:00:00Z");
const inp = { phone: "5531991216613", numberId: N, provider: "uazapi" as const };

Deno.test("chave do contato ignora 55 e nono dígito", () => {
  assertEquals(awayPhoneKey("5531991216613"), "3191216613");
  assertEquals(awayPhoneKey("553191216613"), "3191216613");
  assertEquals(awayPhoneKey("33991208852"), "3391208852");
});

Deno.test("regras de quem recebe", () => {
  const none = new Set<string>();
  assertEquals(awaySkipReason(cfg, inp, none, now), null);
  assertEquals(awaySkipReason({ ...cfg, enabled: false }, inp, none, now), "disabled");
  assertEquals(awaySkipReason(cfg, inp, none, Date.parse("2027-01-04T12:00:00Z")), "ended");
  assertEquals(awaySkipReason(cfg, inp, none, Date.parse("2026-12-31T23:00:00Z")), "not_started");
  assertEquals(awaySkipReason(cfg, { ...inp, numberId: "ravena" }, none, now), "instance_not_listed");
  assertEquals(awaySkipReason(cfg, { ...inp, isGroup: true }, none, now), "group");
  assertEquals(awaySkipReason(cfg, { ...inp, fromMe: true }, none, now), "from_me");
  assertEquals(awaySkipReason(cfg, { ...inp, chatId: "status@broadcast" }, none, now), "not_individual");
  assertEquals(awaySkipReason(cfg, { ...inp, phone: "120363041234567890" }, none, now), "not_a_phone");
  assertEquals(awaySkipReason(cfg, inp, new Set(["3191216613"]), now), "team_number");
});

function fakeDb() {
  const claims = new Set<string>(); const messages: any[] = []; const logs: any[] = [];
  const db = {
    from(table: string) {
      return {
        upsert(row: any) {
          const k = `${row.whatsapp_number_id}|${row.phone_key}|${row.period_key}`;
          const fresh = !claims.has(k); claims.add(k);
          if (fresh) logs.push({ id: k, ...row });
          return { select: () => Promise.resolve({ data: fresh ? [{ id: k }] : [], error: null }) };
        },
        insert(row: any) { messages.push(row); return { select: () => ({ maybeSingle: () => Promise.resolve({ data: { id: messages.length } }) }) }; },
        update(patch: any) {
          const apply = (id: any) => { const t = table === "whatsapp_messages" ? messages[id - 1] : logs.find((l) => l.id === id); Object.assign(t, patch); };
          return { eq: (_c: string, id: any) => { apply(id); const p: any = Promise.resolve({}); p.is = () => Promise.resolve({}); return p; } };
        },
      };
    },
  };
  return { db, messages, logs };
}

Deno.test("envia uma vez por contato e instância; segunda mensagem não envia", async () => {
  const { db, messages, logs } = fakeDb(); const calls: string[] = [];
  const fetchFn = ((u: string) => { calls.push(u); return Promise.resolve(new Response(JSON.stringify({ success: true, messageId: "m1" }))); }) as any;
  const deps = { config: cfg, teamKeys: new Set<string>(), now, fetchFn, baseUrl: "http://x", serviceKey: "k" };
  assertEquals(await maybeSendAwayMessage(db, inp, deps), "sent");
  assertEquals(await maybeSendAwayMessage(db, { ...inp, phone: "553191216613" }, deps), "already_sent");
  assertEquals(calls, ["http://x/functions/v1/uazapi-send-message"]);
  assertEquals(messages.length, 1);
  assertEquals(messages[0].direction, "outgoing");
  assertEquals(messages[0].message_id, "m1");
  assertEquals(logs[0].status, "sent");
});

Deno.test("Meta usa o envio oficial; erro é registrado e não repete", async () => {
  const { db, messages, logs } = fakeDb(); const calls: string[] = [];
  const fetchFn = ((u: string) => { calls.push(u); return Promise.resolve(new Response("fora da janela", { status: 400 })); }) as any;
  const deps = { config: cfg, teamKeys: new Set<string>(), now, fetchFn, baseUrl: "http://x", serviceKey: "k" };
  const meta = { ...inp, provider: "meta" as const };
  assertEquals(await maybeSendAwayMessage(db, meta, deps), "failed");
  assertEquals(await maybeSendAwayMessage(db, meta, deps), "already_sent");
  assertEquals(calls, ["http://x/functions/v1/meta-whatsapp-send"]);
  assertEquals(logs[0].status, "failed");
  assertEquals(messages[0].status, "failed");
});

Deno.test("desligado, grupo ou fora do período não chama envio nem banco", async () => {
  let n = 0; const fetchFn = (() => { n++; return Promise.resolve(new Response("{}")); }) as any;
  const db = { from() { throw new Error("não deveria consultar"); } };
  const base = { teamKeys: new Set<string>(), fetchFn, baseUrl: "http://x", serviceKey: "k" };
  assertEquals(await maybeSendAwayMessage(db, inp, { ...base, config: { ...cfg, enabled: false }, now }), "disabled");
  assertEquals(await maybeSendAwayMessage(db, { ...inp, isGroup: true }, { ...base, config: cfg, now }), "group");
  assertEquals(await maybeSendAwayMessage(db, inp, { ...base, config: cfg, now: Date.parse("2027-01-04T12:00:01Z") }), "ended");
  assertEquals(n, 0);
});
