// Aviso do serviço de fotos: a geração por IA terminou. Vincula as fotos prontas à cor do produto
// mesmo com o ERP fechado. Só aceita aviso assinado e só de geração já anotada em product_photo_ai_jobs;
// produto e cor vêm da nossa anotação, nunca do corpo do aviso.
import { z } from "https://esm.sh/zod@3.25.76";

export const PHOTO_BASE = "https://fotos.servidorbanana.com/";
export const MAX_SKEW_S = 300;
export const MAX_BODY = 64 * 1024;

const url = z.string().max(500).refine((u) => u.startsWith(PHOTO_BASE), "fora do serviço de fotos");
const Body = z.object({
  job_id: z.string().min(1).max(120),
  status: z.enum(["concluido", "falhou"]),
  photos: z.array(z.object({
    id: z.string().regex(/^[0-9a-f]{32}$/),
    thumb: url, medium: url, full: url,
    width: z.number().int().positive().max(20000).nullish(),
    height: z.number().int().positive().max(20000).nullish(),
  })).max(8).default([]),
  failed: z.number().int().min(0).max(100).nullish(),
  error: z.string().max(1000).nullish(),
});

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

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function sign(secret: string, timestamp: string, raw: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function createHandler(deps: { secret: string | undefined; now: () => number; store: () => Store }) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return json(405, { error: "method" });
    if (!deps.secret) return json(503, { error: "not_configured" });
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json(413, { error: "too_large" });
    const ts = req.headers.get("x-fotos-timestamp") || "";
    const header = (req.headers.get("x-fotos-signature") || "").toLowerCase();
    if (!/^\d{9,11}$/.test(ts) || !header.startsWith("sha256=")) return json(401, { error: "unsigned" });
    if (Math.abs(deps.now() / 1000 - Number(ts)) > MAX_SKEW_S) return json(401, { error: "stale" });
    if (!safeEqual(await sign(deps.secret, ts, raw), header.slice(7))) return json(401, { error: "signature" });

    let data: unknown;
    try { data = JSON.parse(raw); } catch { return json(400, { error: "json" }); }
    const parsed = Body.safeParse(data);
    if (!parsed.success) return json(400, { error: parsed.error.flatten().fieldErrors });
    const b = parsed.data;

    try {
      const store = deps.store();
      const job = await store.job(b.job_id);
      // Geração ainda não anotada (ou anotação falhou): o serviço tenta de novo; abrir o produto continua resolvendo.
      if (!job) return json(404, { error: "unknown_job" });
      if (job.status !== "pendente") return json(200, { ok: true, already: true });
      let saved = 0;
      if (b.status === "concluido" && b.photos.length) {
        const first = await store.nextPosition(job.master_id, job.color_key);
        saved = await store.addPhotos(b.photos.map((p, i) => ({
          master_id: job.master_id, color_key: job.color_key, color: job.color, photo_id: p.id,
          url_thumb: p.thumb, url_medium: p.medium, url_full: p.full,
          width: p.width ?? null, height: p.height ?? null, position: first + i, source: "ia" as const, created_by: job.created_by,
        })));
      }
      await store.finishJob(job.job_id, b.status, saved);
      return json(200, { ok: true, saved });
    } catch (e) {
      console.error("[photo-ai-job-done]", (e as Error)?.message);
      // Fica pendente: o serviço repete o aviso e abrir o produto também vincula.
      return json(500, { error: "retry" });
    }
  };
}
