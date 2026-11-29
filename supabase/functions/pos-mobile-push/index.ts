// PDV mobile push: internal call per incoming message (x-cron-secret from the disabled-by-default trigger)
// and authenticated staff calls for the VAPID public key and a test push to the caller's own device.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
import { verifiedIdentity, withAccessLog } from "../_shared/withAccessLog.ts";
import { generateVapid, sendPush, type Vapid } from "./webpush.ts";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
let cronSecret: string | null = null, vapid: Vapid | null = null;

async function getVapid(): Promise<Vapid> {
  if (vapid) return vapid;
  let { data } = await sb.from("pos_push_vapid").select("public_key,private_jwk").eq("id", 1).maybeSingle();
  if (!data) {
    const fresh = await generateVapid();
    await sb.from("pos_push_vapid").upsert({ id: 1, public_key: fresh.publicKey, private_jwk: fresh.privateJwk }, { onConflict: "id", ignoreDuplicates: true });
    ({ data } = await sb.from("pos_push_vapid").select("public_key,private_jwk").eq("id", 1).single());
  }
  vapid = { publicKey: data!.public_key, privateJwk: data!.private_jwk };
  return vapid;
}
async function isInternal(req: Request) {
  const got = req.headers.get("x-cron-secret");
  if (!got) return false;
  if (!cronSecret) { const { data } = await sb.from("internal_function_secrets").select("value").eq("key", "cron_secret").maybeSingle(); cronSecret = data?.value ?? null; }
  return !!cronSecret && got === cronSecret;
}

const Internal = z.object({ message_id: z.string().uuid() });
const User = z.discriminatedUnion("action", [
  z.object({ action: z.literal("public-key") }),
  z.object({ action: z.literal("test"), endpoint: z.string().url().max(1000) }),
]);

Deno.serve(withAccessLog("pos-mobile-push", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const body = await req.json().catch(() => null);

  if (await isInternal(req)) {
    const p = Internal.safeParse(body);
    if (!p.success) return json({ error: p.error.flatten().fieldErrors }, 400);
    const { data: targets, error } = await sb.rpc("pos_push_targets", { p_message_id: p.data.message_id, p_min_gap_seconds: 5 });
    if (error) { console.error("targets", error.message); return json({ ok: false }, 200); }
    if (!targets?.length) return json({ ok: true, sent: 0 });
    const v = await getVapid(); const dead: string[] = []; let sent = 0;
    await Promise.all(targets.map(async (t: any) => {
      try {
        const status = await sendPush(t, { title: t.title, body: t.body, url: t.url, tag: t.tag }, v, t.tag);
        if (status === 404 || status === 410) dead.push(t.device_id); else if (status < 300) sent++; else console.warn("push status", status);
      } catch (e) { console.warn("push error", (e as Error).message); }
    }));
    if (dead.length) await sb.rpc("pos_push_drop", { p_device_ids: dead });
    return json({ ok: true, sent, dropped: dead.length });
  }

  const me = await verifiedIdentity(req);
  if (!me) return json({ error: "unauthorized" }, 401);
  const [{ data: team }, { data: pos }] = await Promise.all([
    sb.rpc("is_team_member", { _uid: me.userId }), sb.rpc("has_module_access", { _user_id: me.userId, _module: "pos" }),
  ]);
  if (!team || !pos) return json({ error: "forbidden" }, 403);
  const p = User.safeParse(body);
  if (!p.success) return json({ error: p.error.flatten().fieldErrors }, 400);
  const v = await getVapid();
  if (p.data.action === "public-key") return json({ publicKey: v.publicKey });
  const { data: dev } = await sb.from("pos_push_devices").select("id,endpoint,p256dh,auth_key,store_id").eq("endpoint", p.data.endpoint).eq("user_id", me.userId).maybeSingle();
  if (!dev) return json({ error: "Aparelho não registrado" }, 404);
  const status = await sendPush(dev, { title: "Teste · Banana PDV", body: "Os avisos deste aparelho estão funcionando.", url: `/m/pdv/mais?loja=${dev.store_id}`, tag: "pos-test" }, v, "pos-test");
  if (status === 404 || status === 410) { await sb.rpc("pos_push_drop", { p_device_ids: [dev.id] }); return json({ error: "Assinatura expirada; ative de novo" }, 410); }
  return json({ ok: status < 300, status });
}));
