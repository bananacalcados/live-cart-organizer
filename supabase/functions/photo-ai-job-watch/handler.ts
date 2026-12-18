// Acompanha no servidor a geração de foto por IA: a foto entra na cor mesmo com o ERP fechado.
// Consulta só o serviço de fotos (nunca o banco em laço), com o login de quem pediu, e para sozinho.
import type { Store } from "../_shared/photo-ai-jobs.ts";

export const PHOTO_BASE = "https://fotos.servidorbanana.com/";
export const POLL_MS = 6000;
export const HOP_MS = 100_000;
export const MAX_HOPS = 10; // ~17 min no total; depois disso, abrir o produto continua resolvendo.

export interface RemotePhoto { id: string; thumb: string; medium: string; full: string; width?: number | null; height?: number | null }
export interface RemoteJob { status: string; photos: RemotePhoto[] }

const okUrl = (u: unknown) => typeof u === "string" && u.length <= 500 && u.startsWith(PHOTO_BASE);
const dim = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 && (n as number) <= 20000 ? (n as number) : null);

export function parseRemoteJob(j: any): RemoteJob | null {
  if (!j || typeof j.status !== "string") return null;
  const photos = (Array.isArray(j.photos) ? j.photos : [])
    .filter((p: any) => p && typeof p.id === "string" && /^[0-9a-f]{32}$/.test(p.id) && okUrl(p.thumb) && okUrl(p.medium) && okUrl(p.full))
    .slice(0, 8);
  return { status: j.status, photos };
}

export interface WatchDeps {
  store: Store;
  fetchJob(jobId: string): Promise<RemoteJob | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** Devolve "done" quando vinculou ou encerrou, "again" quando ainda está gerando ao fim da janela. */
export async function watchJob(jobId: string, d: WatchDeps): Promise<"done" | "again"> {
  const end = d.now() + HOP_MS;
  for (;;) {
    let remote: RemoteJob | null = null;
    try { remote = await d.fetchJob(jobId); } catch { remote = null; }
    if (remote && (remote.status === "concluido" || remote.status === "falhou")) {
      const job = await d.store.job(jobId);
      if (!job || job.status !== "pendente") return "done"; // a tela ou o aviso já vinculou
      let saved = 0;
      if (remote.status === "concluido" && remote.photos.length) {
        const first = await d.store.nextPosition(job.master_id, job.color_key);
        saved = await d.store.addPhotos(remote.photos.map((p, i) => ({
          master_id: job.master_id, color_key: job.color_key, color: job.color, photo_id: p.id,
          url_thumb: p.thumb, url_medium: p.medium, url_full: p.full,
          width: dim(p.width), height: dim(p.height), position: first + i, source: "ia" as const, created_by: job.created_by,
        })));
      }
      await d.store.finishJob(jobId, remote.status as "concluido" | "falhou", saved);
      return "done";
    }
    if (d.now() + POLL_MS >= end) return "again";
    await d.sleep(POLL_MS);
  }
}
