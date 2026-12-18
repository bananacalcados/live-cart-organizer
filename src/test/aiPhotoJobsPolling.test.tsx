import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const fetchJob = vi.fn();
const upsert = vi.fn();
vi.mock("@/lib/productPhotosAi", () => ({ fetchJob: (...a: any[]) => fetchJob(...a) }));
vi.mock("@/lib/productPhotos", () => ({ deletePhoto: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }), getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: () => ({ upsert: (row: any) => { upsert(row); return { select: async () => ({ data: [{ id: row.photo_id }], error: null }) }; } }),
  },
}));
import { useAiPhotoJobs, POLL_MS } from "@/hooks/useAiPhotoJobs";

const gerando = { status: "gerando", photos: [] };
const done = { status: "concluido", photos: [1, 2].map((i) => ({ id: `p${i}`, thumb: "a", medium: "b", full: "c" })) };

async function run(responses: (() => any)[]) {
  fetchJob.mockReset(); upsert.mockReset();
  responses.forEach((r) => fetchJob.mockImplementationOnce(async () => r()));
  const onSaved = vi.fn();
  const { result } = renderHook(() => useAiPhotoJobs("m1", () => 0, onSaved));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  act(() => result.current.track({ job_id: "j1", master: "m1", color: "preto", label: "Preto", started_at: Date.now() }));
  for (let i = 0; i < responses.length + 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  return { onSaved };
}

describe("consulta do job de fotos com IA", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("continua consultando com status igual e salva ao concluir", async () => {
    const { onSaved } = await run([...Array(5)].map(() => () => gerando).concat(() => done));
    expect(fetchJob).toHaveBeenCalledTimes(6);
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledWith(expect.arrayContaining([{ id: "p1" }, { id: "p2" }]));
  });
  it("erro de rede no meio não para a consulta", async () => {
    await run([() => gerando, () => { throw new Error("Failed to fetch"); }, () => gerando, () => done]);
    expect(fetchJob).toHaveBeenCalledTimes(4);
    expect(upsert).toHaveBeenCalledTimes(2);
  });
  it("geração antiga (tela ficou fechada mais de 15 min) ainda é conferida e a foto pronta é salva", async () => {
    fetchJob.mockReset(); upsert.mockReset();
    fetchJob.mockImplementation(async () => done);
    const onSaved = vi.fn();
    const { result } = renderHook(() => useAiPhotoJobs("m1", () => 0, onSaved));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => result.current.track({ job_id: "velho", master: "m1", color: "prata", label: "Prata", started_at: Date.now() - 60 * 60 * 1000 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalled();
    expect(result.current.jobs[0].status).toBe("concluido");
  });
  it("geração antiga que ainda não terminou para de consultar, sem salvar nada", async () => {
    fetchJob.mockReset(); upsert.mockReset();
    fetchJob.mockImplementation(async () => gerando);
    const { result } = renderHook(() => useAiPhotoJobs("m1", () => 0, vi.fn()));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => result.current.track({ job_id: "velho2", master: "m1", color: "prata", label: "Prata", started_at: Date.now() - 60 * 60 * 1000 }));
    for (let n = 0; n < 4; n++) await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(fetchJob).toHaveBeenCalledTimes(1);
    expect(upsert).not.toHaveBeenCalled();
    expect(result.current.jobs[0].status).toBe("expirado");
  });
});
