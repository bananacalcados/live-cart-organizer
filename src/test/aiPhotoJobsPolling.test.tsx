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
});
