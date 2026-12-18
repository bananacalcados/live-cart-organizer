import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "https://esm.sh/zod@3.25.76";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireAuth } from "../_shared/requireAuth.ts";
import { photoAiStore } from "../_shared/photo-ai-jobs.ts";
import { MAX_HOPS, PHOTO_BASE, parseRemoteJob, watchJob } from "./handler.ts";

const Body = z.object({ job_id: z.string().min(1).max(120), hop: z.number().int().min(0).max(MAX_HOPS).default(0) });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("photo-ai-job-watch", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method" });
  const denied = await requireAuth(req, ["inventory"]);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json(400, { error: parsed.error.flatten().fieldErrors });
  const { job_id, hop } = parsed.data;
  const auth = req.headers.get("authorization") || "";
  const store = photoAiStore();
  const job = await store.job(job_id).catch(() => null);
  if (!job) return json(404, { error: "unknown_job" });
  if (job.status !== "pendente") return json(200, { ok: true, already: true });

  const work = (async () => {
    try {
      const r = await watchJob(job_id, {
        store, now: () => Date.now(), sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
        fetchJob: async (id) => {
          const res = await fetch(`${PHOTO_BASE}api/ia/job?id=${encodeURIComponent(id)}`, { headers: { Authorization: auth } });
          if (!res.ok) { await res.body?.cancel(); return null; }
          return parseRemoteJob(await res.json().catch(() => null));
        },
      });
      if (r === "again" && hop + 1 < MAX_HOPS) {
        // Continua em outra execução curta, com o mesmo login de quem pediu a foto.
        const next = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/photo-ai-job-watch`, {
          method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" }, body: JSON.stringify({ job_id, hop: hop + 1 }),
        });
        await next.body?.cancel();
      }
    } catch (e) { console.error("[photo-ai-job-watch]", (e as Error)?.message); }
  })();
  // @ts-ignore EdgeRuntime existe no ambiente das functions.
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
  return json(202, { ok: true, watching: true });
}));
