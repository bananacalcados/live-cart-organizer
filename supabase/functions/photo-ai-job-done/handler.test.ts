import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createHandler, sign, type JobRow, type PhotoInsert, type Store } from "./handler.ts";

const SECRET = "segredo-de-teste";
const NOW = 1_800_000_000_000;
const photo = (n: number) => ({ id: String(n).padStart(32, "a"), thumb: "https://fotos.servidorbanana.com/t.webp", medium: "https://fotos.servidorbanana.com/m.webp", full: "https://fotos.servidorbanana.com/g.webp", width: 100, height: 100 });

function world(job: JobRow | null = { job_id: "j1", master_id: "m1", color_key: "prata", color: "Prata", status: "pendente", created_by: "u1" }) {
  const photos: PhotoInsert[] = [{ master_id: "m1", color_key: "prata", color: "Prata", photo_id: "x", url_thumb: "", url_medium: "", url_full: "", width: null, height: null, position: 0, source: "ia", created_by: null }];
  const store: Store = {
    job: async (id) => (job && job.job_id === id ? job : null),
    nextPosition: async (m, c) => photos.filter((p) => p.master_id === m && p.color_key === c).reduce((x, p) => Math.max(x, p.position + 1), 0),
    addPhotos: async (rows) => { const fresh = rows.filter((r) => !photos.some((p) => p.photo_id === r.photo_id)); photos.push(...fresh); return fresh.length; },
    finishJob: async (_id, status, saved) => { if (job && job.status === "pendente") { job.status = status; (job as any).saved = saved; } },
  };
  return { job, photos, handler: createHandler({ secret: SECRET, now: () => NOW, store: () => store }) };
}
async function call(handler: (r: Request) => Promise<Response>, body: unknown, opt: { secret?: string; ts?: number; sig?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opt.ts ?? NOW / 1000);
  const sig = opt.sig ?? "sha256=" + await sign(opt.secret ?? SECRET, ts, raw);
  return handler(new Request("http://x", { method: "POST", body: raw, headers: { "x-fotos-timestamp": ts, "x-fotos-signature": sig } }));
}

Deno.test("aviso assinado vincula as fotos na cor anotada e fecha a pendência", async () => {
  const w = world();
  const r = await call(w.handler, { job_id: "j1", status: "concluido", master: "OUTRO", color: "outra", photos: [photo(1), photo(2)] });
  assertEquals(r.status, 200);
  assertEquals((await r.json()).saved, 2);
  const added = w.photos.slice(1);
  assertEquals(added.map((p) => [p.master_id, p.color_key, p.position, p.source, p.created_by]), [["m1", "prata", 1, "ia", "u1"], ["m1", "prata", 2, "ia", "u1"]]);
  assertEquals(w.job!.status, "concluido");
});
Deno.test("aviso repetido não duplica foto", async () => {
  const w = world();
  const body = { job_id: "j1", status: "concluido", photos: [photo(1)] };
  await call(w.handler, body);
  const r = await call(w.handler, body);
  assertEquals(r.status, 200);
  assertEquals((await r.json()).already, true);
  assertEquals(w.photos.length, 2);
});
Deno.test("senha errada, sem assinatura ou horário velho são recusados sem gravar", async () => {
  const w = world();
  const body = { job_id: "j1", status: "concluido", photos: [photo(1)] };
  assertEquals((await call(w.handler, body, { secret: "outra" })).status, 401);
  assertEquals((await call(w.handler, body, { sig: "" })).status, 401);
  assertEquals((await call(w.handler, body, { ts: NOW / 1000 - 301 })).status, 401);
  assertEquals(w.photos.length, 1);
  assertEquals(w.job!.status, "pendente");
});
Deno.test("geração desconhecida é recusada", async () => {
  const w = world();
  assertEquals((await call(w.handler, { job_id: "nao-existe", status: "concluido", photos: [photo(1)] })).status, 404);
  assertEquals(w.photos.length, 1);
});
Deno.test("foto com link de fora do serviço de fotos é recusada", async () => {
  const w = world();
  const r = await call(w.handler, { job_id: "j1", status: "concluido", photos: [{ ...photo(1), full: "https://outro.site/g.webp" }] });
  assertEquals(r.status, 400);
  assertEquals(w.photos.length, 1);
});
Deno.test("geração que falhou fecha a pendência sem foto", async () => {
  const w = world();
  const r = await call(w.handler, { job_id: "j1", status: "falhou", photos: [], error: "sem crédito" });
  assertEquals(r.status, 200);
  assertEquals(w.job!.status, "falhou");
  assertEquals(w.photos.length, 1);
});
Deno.test("sem senha configurada o endereço não aceita nada", async () => {
  const h = createHandler({ secret: undefined, now: () => NOW, store: () => { throw new Error("não deve chegar aqui"); } });
  assertEquals((await call(h, { job_id: "j1", status: "concluido", photos: [] })).status, 503);
});
