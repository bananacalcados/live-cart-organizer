import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { deletePhoto } from "@/lib/productPhotos";
import { fetchJob, type AiJob, type AiPhoto } from "@/lib/productPhotosAi";
import { addPending, readPending, removePending, type PendingJob } from "@/lib/productPhotosAiPending";

export const POLL_MS = 4000;
export const POLL_CAP_MS = 15 * 60 * 1000;
/** Depois disso a geração é mostrada como não concluída e fechar o aviso tira a pendência. */
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const JOBS = "product_photo_ai_jobs";
const jobsTable = () => (supabase as any).from(JOBS);

/** Produtos da lista com geração de IA ainda não vinculada (uma consulta por página, só pelo índice das pendentes). */
export async function pendingAiJobMasters(masterIds: string[]): Promise<Set<string>> {
  if (!masterIds.length) return new Set();
  const { data } = await jobsTable().select("master_id").eq("status", "pendente").in("master_id", masterIds).limit(200);
  return new Set(((data || []) as { master_id: string }[]).map((r) => r.master_id));
}

export interface JobView { job_id: string; color: string; label: string; status: AiJob["status"] | "expirado" | "erro"; error?: string | null; failed?: number; saved?: number; stale?: boolean }

type InsertResult = { row: any | null; duplicate: boolean; error: boolean };
/** Saves finished photos; a duplicate (already saved by another tab) is never deleted from the service. */
export async function saveJobPhotos(
  photos: AiPhoto[], firstPosition: number,
  insert: (p: AiPhoto, position: number) => Promise<InsertResult>,
  remove: (photoId: string) => Promise<void>,
) {
  const rows: any[] = [];
  let pos = firstPosition;
  for (const p of photos) {
    const r = await insert(p, pos);
    if (r.row) { rows.push(r.row); pos++; }
    else if (r.error && !r.duplicate) await remove(p.id).catch(() => {});
  }
  return rows;
}

async function token() {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || null;
}

const SELECT = "id,color_key,photo_id,url_thumb,url_medium,url_full,position,source";

export function useAiPhotoJobs(masterId: string, nextPosition: (colorKey: string) => number, onSaved: (rows: any[]) => void) {
  const [jobs, setJobs] = useState<Record<string, JobView>>({});
  const [userId, setUserId] = useState<string | null>(null);
  const pending = useRef<Record<string, PendingJob>>({});
  const busy = useRef(false);
  // Rearma a consulta a cada ciclo, mesmo quando o status não muda (senão o timer morre em "gerando").
  const [tick, setTick] = useState(0);
  const now = useRef(false);
  const rearm = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return;
      now.current = true;
      // Voltou para a tela: geração que parou por tempo é conferida de novo, uma vez.
      setJobs((s) => Object.values(s).some((j) => j.status === "expirado" && pending.current[j.job_id])
        ? Object.fromEntries(Object.entries(s).map(([k, j]) => [k, j.status === "expirado" && pending.current[k] ? { ...j, status: "fila" as const } : j])) : s);
      rearm();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [rearm]);
  const posRef = useRef(nextPosition); posRef.current = nextPosition;
  const savedRef = useRef(onSaved); savedRef.current = onSaved;

  useEffect(() => {
    let off = false;
    supabase.auth.getUser().then(({ data }) => {
      if (off || !data.user) return;
      setUserId(data.user.id);
      const mine = readPending(data.user.id).filter((j) => j.master === masterId);
      mine.forEach((j) => (pending.current[j.job_id] = j));
      // Gerações anotadas no sistema: valem em qualquer aparelho e para qualquer pessoa da equipe que abrir o produto.
      void jobsTable().select("job_id,color_key,color,created_at").eq("master_id", masterId).eq("status", "pendente").order("created_at").limit(20)
        .then(({ data: rows }: any) => {
          if (off) return;
          const extra = ((rows || []) as any[]).filter((r) => !pending.current[r.job_id])
            .map((r) => ({ job_id: r.job_id, master: masterId, color: r.color_key, label: r.color, started_at: new Date(r.created_at).getTime() }) as PendingJob);
          if (!extra.length) return;
          extra.forEach((j) => (pending.current[j.job_id] = j));
          setJobs((s) => ({ ...Object.fromEntries(extra.map((j) => [j.job_id, { job_id: j.job_id, color: j.color, label: j.label, status: "fila" as const }])), ...s }));
        }, () => {});
      if (mine.length) setJobs((s) => ({ ...s, ...Object.fromEntries(mine.map((j) => [j.job_id, { job_id: j.job_id, color: j.color, label: j.label, status: "fila" as const }])) }));
    });
    return () => { off = true; };
  }, [masterId]);

  const track = useCallback((job: PendingJob) => {
    pending.current[job.job_id] = job;
    // Anota no sistema; se falhar, a anotação do aparelho continua valendo.
    void jobsTable().upsert({ job_id: job.job_id, master_id: job.master, color_key: job.color, color: job.label }, { onConflict: "job_id", ignoreDuplicates: true })
      // Com a anotação gravada, o servidor acompanha a geração: a foto entra na cor mesmo se a tela for fechada.
      .then(() => supabase.functions.invoke("photo-ai-job-watch", { body: { job_id: job.job_id } })).then(() => {}, () => {});
    if (userId) addPending(userId, job);
    // Usuário ainda carregando: grava assim que souber quem é, senão a geração paga se perde ao sair da tela.
    else supabase.auth.getSession().then(({ data }) => { const id = data.session?.user?.id; if (id) addPending(id, job); });
    setJobs((s) => ({ ...s, [job.job_id]: { job_id: job.job_id, color: job.color, label: job.label, status: "fila" } }));
  }, [userId]);

  const dismiss = useCallback((id: string) => {
    const p = pending.current[id];
    // Geração velha que nunca respondeu: fechar o aviso encerra a pendência (some o selo da lista).
    if (p && Date.now() - p.started_at > STALE_MS) {
      delete pending.current[id];
      void jobsTable().update({ status: "descartado", finished_at: new Date().toISOString() }).eq("job_id", id).eq("status", "pendente").then(() => {}, () => {});
    }
    setJobs((s) => { const n = { ...s }; delete n[id]; return n; });
  }, []);

  const finish = useCallback(async (p: PendingJob, job: AiJob, t: string) => {
    const rows = await saveJobPhotos(job.photos, posRef.current(p.color), async (ph, position) => {
      const { data, error } = await supabase.from("product_color_photos").upsert({
        master_id: p.master, color_key: p.color, color: p.label, photo_id: ph.id,
        url_thumb: ph.thumb, url_medium: ph.medium, url_full: ph.full,
        width: ph.width ?? null, height: ph.height ?? null, position, source: "ia",
      }, { onConflict: "master_id,color_key,photo_id", ignoreDuplicates: true }).select(SELECT);
      if (error) return { row: null, duplicate: (error as any).code === "23505", error: true };
      return data && data.length ? { row: data[0], duplicate: false, error: false } : { row: null, duplicate: true, error: false };
    }, (id) => deletePhoto(id, t));
    if (rows.length) savedRef.current(rows);
    return rows.length;
  }, []);

  useEffect(() => {
    if (!Object.values(jobs).some((j) => ["fila", "enviando", "gerando"].includes(j.status))) return;
    const delay = now.current ? 0 : POLL_MS;
    now.current = false;
    const timer = setTimeout(async () => {
      if (document.hidden || busy.current) { rearm(); return; }
      busy.current = true;
      try {
        const t = await token();
        if (!t) return;
        for (const v of Object.values(jobs)) {
          if (!["fila", "enviando", "gerando"].includes(v.status)) continue;
          const p = pending.current[v.job_id];
          if (!p) continue;
          // Passou do tempo de espera: ainda confere uma vez antes de parar (a foto paga pode ter ficado pronta com a tela fechada).
          const late = Date.now() - p.started_at > POLL_CAP_MS;
          const expire = () => setJobs((s) => ({ ...s, [v.job_id]: { ...v, status: "expirado", stale: Date.now() - p.started_at > STALE_MS } }));
          let job: AiJob;
          try { job = await fetchJob(t, v.job_id); } catch { if (late) expire(); continue; }
          if (job.status === "concluido" || job.status === "falhou") {
            const saved = job.photos.length ? await finish(p, job, t) : 0;
            if (userId) removePending(userId, v.job_id);
            delete pending.current[v.job_id];
            void jobsTable().update({ status: job.status, saved, finished_at: new Date().toISOString() }).eq("job_id", v.job_id).eq("status", "pendente").then(() => {}, () => {});
            setJobs((s) => ({ ...s, [v.job_id]: { ...v, status: job.status, error: job.error, failed: job.failed, saved } }));
          } else if (late) expire();
          else if (job.status !== v.status) setJobs((s) => ({ ...s, [v.job_id]: { ...v, status: job.status } }));
        }
      } finally { busy.current = false; rearm(); }
    }, delay);
    return () => clearTimeout(timer);
  }, [jobs, tick, finish, userId, rearm]);

  return { jobs: Object.values(jobs), track, dismiss, userReady: !!userId };
}
