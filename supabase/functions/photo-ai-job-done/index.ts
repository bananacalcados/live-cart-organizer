import { createClient } from "npm:@supabase/supabase-js@2";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { createHandler, type Store } from "./handler.ts";

function store(): Store {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  return {
    async job(jobId) {
      const { data, error } = await sb.from("product_photo_ai_jobs").select("job_id,master_id,color_key,color,status,created_by").eq("job_id", jobId).maybeSingle();
      if (error) throw new Error(error.message);
      return data as any;
    },
    async nextPosition(masterId, colorKey) {
      const { data, error } = await sb.from("product_color_photos").select("position").eq("master_id", masterId).eq("color_key", colorKey).order("position", { ascending: false }).limit(1);
      if (error) throw new Error(error.message);
      return data?.length ? Number(data[0].position) + 1 : 0;
    },
    async addPhotos(rows) {
      const { data, error } = await sb.from("product_color_photos").upsert(rows, { onConflict: "master_id,color_key,photo_id", ignoreDuplicates: true }).select("id");
      if (error) throw new Error(error.message);
      return data?.length ?? 0;
    },
    async finishJob(jobId, status, saved) {
      const { error } = await sb.from("product_photo_ai_jobs").update({ status, saved, finished_at: new Date().toISOString() }).eq("job_id", jobId).eq("status", "pendente");
      if (error) throw new Error(error.message);
    },
  };
}

Deno.serve(withAccessLog("photo-ai-job-done", createHandler({ secret: Deno.env.get("PHOTO_SERVICE_WEBHOOK_SECRET"), now: () => Date.now(), store })));
