// Gravação das fotos de IA prontas, usada pelo aviso do serviço de fotos e pelo acompanhamento no servidor.
import { createClient } from "npm:@supabase/supabase-js@2";

export interface JobRow { job_id: string; master_id: string; color_key: string; color: string; status: string; created_by: string | null }
export interface PhotoInsert {
  master_id: string; color_key: string; color: string; photo_id: string; url_thumb: string; url_medium: string; url_full: string;
  width: number | null; height: number | null; position: number; source: "ia"; created_by: string | null;
}
export interface Store {
  job(jobId: string): Promise<JobRow | null>;
  nextPosition(masterId: string, colorKey: string): Promise<number>;
  /** Insere ignorando foto já vinculada; devolve quantas entraram agora. */
  addPhotos(rows: PhotoInsert[]): Promise<number>;
  /** Só fecha a anotação que ainda está pendente. */
  finishJob(jobId: string, status: "concluido" | "falhou", saved: number): Promise<void>;
}

export function photoAiStore(): Store {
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
