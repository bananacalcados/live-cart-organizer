import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HOP_MS, parseRemoteJob, watchJob, type RemoteJob } from "./handler.ts";
import type { PhotoInsert, Store } from "../_shared/photo-ai-jobs.ts";

const U = "https://fotos.servidorbanana.com/f/aa/";
const photo = (c: string) => ({ id: c.repeat(32), thumb: `${U}${c}_p.webp`, medium: `${U}${c}_m.webp`, full: `${U}${c}_g.webp`, width: 1024, height: 1024 });

function setup(answers: (RemoteJob | null)[], status = "pendente") {
  const state = { rows: [] as PhotoInsert[], finished: null as null | { status: string; saved: number }, calls: 0, t: 0 };
  const store: Store = {
    job: async () => ({ job_id: "j1", master_id: "m1", color_key: "prata", color: "Prata", status, created_by: "u1" }),
    nextPosition: async () => 3,
    addPhotos: async (rows) => { state.rows.push(...rows); return rows.length; },
    finishJob: async (_id, s, saved) => { state.finished = { status: s, saved }; },
  };
  const deps = {
    store, now: () => state.t, sleep: async (ms: number) => { state.t += ms; },
    fetchJob: async () => { const a = answers[Math.min(state.calls, answers.length - 1)]; state.calls++; return a; },
  };
  return { state, deps };
}

Deno.test("vincula na cor anotada quando a geração termina, depois de esperar", async () => {
  const { state, deps } = setup([{ status: "gerando", photos: [] }, { status: "gerando", photos: [] }, { status: "concluido", photos: [photo("a"), photo("b")] }]);
  assertEquals(await watchJob("j1", deps), "done");
  assertEquals(state.rows.map((r) => [r.master_id, r.color_key, r.position, r.source, r.created_by]), [["m1", "prata", 3, "ia", "u1"], ["m1", "prata", 4, "ia", "u1"]]);
  assertEquals(state.finished, { status: "concluido", saved: 2 });
});

Deno.test("ainda gerando ao fim da janela: pede continuação, sem gravar nada", async () => {
  const { state, deps } = setup([{ status: "gerando", photos: [] }]);
  assertEquals(await watchJob("j1", deps), "again");
  assertEquals(state.rows.length, 0);
  assertEquals(state.finished, null);
  assertEquals(state.t <= HOP_MS, true);
});

Deno.test("já vinculada pela tela ou pelo aviso: não grava de novo", async () => {
  const { state, deps } = setup([{ status: "concluido", photos: [photo("a")] }], "concluido");
  assertEquals(await watchJob("j1", deps), "done");
  assertEquals(state.rows.length, 0);
  assertEquals(state.finished, null);
});

Deno.test("geração que falhou encerra a pendência sem foto; erro do serviço só espera", async () => {
  const { state, deps } = setup([null, { status: "falhou", photos: [] }]);
  assertEquals(await watchJob("j1", deps), "done");
  assertEquals(state.finished, { status: "falhou", saved: 0 });
});

Deno.test("descarta foto com link de fora do serviço", () => {
  const j = parseRemoteJob({ status: "concluido", photos: [photo("a"), { ...photo("b"), full: "https://evil.example/x.jpg" }] });
  assertEquals(j?.photos.length, 1);
});
