import { beforeEach, describe, expect, it, vi } from "vitest";

const profile = vi.hoisted(() => ({ display_name: " Ana Souza " as string | null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  auth: { getUser: async () => ({ data: { user: { id: "u1", email: "ana@loja.com" } } }) },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile.display_name == null ? null : { display_name: profile.display_name } }) }) }) }),
} }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { type StockException, markStockException, parseNoRestockError, saveWithStockException, stockItemKey, useStockExceptionPrompt } from "@/lib/liveNoRestock";

type Item = { id: string; shopifyId: string; sku?: string; title: string; variant: string; quantity: number; stockException?: StockException };
const item: Item = { id: "a", shopifyId: "gid://shopify/ProductVariant/1", title: "T", variant: "37", quantity: 1 };
const other: Item = { id: "b", shopifyId: "", sku: "SKU-9", title: "N", variant: "36", quantity: 1 };
const refused = { code: "LNR01", message: "Sem par no estoque: T 37", details: JSON.stringify([{ key: item.shopifyId, title: "T", variant: "37", available: 0, wanted: 1 }]) };

describe("exceção de produto sem reposição", () => {
  beforeEach(() => useStockExceptionPrompt.setState({ pending: null }));

  it("só o erro de falta de par vira pergunta; outros erros passam direto", async () => {
    expect(parseNoRestockError({ code: "23505", message: "x" })).toBeNull();
    expect(parseNoRestockError(refused)).toHaveLength(1);
    const run = vi.fn().mockResolvedValue({ error: { code: "23505" } });
    const out = await saveWithStockException([item], run);
    expect(run).toHaveBeenCalledTimes(1); expect(out.declined).toBe(false); expect(useStockExceptionPrompt.getState().pending).toBeNull();
  });
  it("usa a mesma chave do servidor e marca só o item recusado", () => {
    expect(stockItemKey(other)).toBe("SKU-9");
    const marked = markStockException([item, other], parseNoRestockError(refused)!, "Ana");
    expect(marked[0].stockException).toEqual({ confirmed: true, name: "Ana" });
    expect(markStockException([item], parseNoRestockError(refused)!, "Ana", "c1")[0].stockException).toEqual({ confirmed: true, id: "c1", name: "Ana" });
    expect(marked[1]).toBe(other);
  });
  it("sem confirmação não grava de novo", async () => {
    const run = vi.fn().mockResolvedValue({ error: refused });
    const pending = saveWithStockException([item], run);
    await vi.waitFor(() => expect(useStockExceptionPrompt.getState().pending).not.toBeNull());
    useStockExceptionPrompt.getState().answer(false);
    const out = await pending;
    expect(out.declined).toBe(true); expect(run).toHaveBeenCalledTimes(1);
  });
  it("com confirmação grava uma vez mais, com o item marcado", async () => {
    const run = vi.fn().mockResolvedValueOnce({ error: refused }).mockResolvedValueOnce({ error: null });
    const pending = saveWithStockException([item, other], run);
    await vi.waitFor(() => expect(useStockExceptionPrompt.getState().pending).not.toBeNull());
    useStockExceptionPrompt.getState().answer(true);
    const out = await pending;
    expect(run).toHaveBeenCalledTimes(2);
    // nome do perfil (não o e-mail) e um identificador próprio desta confirmação
    expect(run.mock.calls[1][0][0].stockException).toEqual({ confirmed: true, id: expect.any(String), name: "Ana Souza" });
    expect(out.declined).toBe(false); expect(out.error).toBeNull(); expect(out.products[1]).toBe(other);
  });
  it("sem nome no perfil usa o e-mail, e cada confirmação tem identificador diferente", async () => {
    profile.display_name = null;
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const run = vi.fn().mockResolvedValueOnce({ error: refused }).mockResolvedValueOnce({ error: null });
      const pending = saveWithStockException([item], run);
      await vi.waitFor(() => expect(useStockExceptionPrompt.getState().pending).not.toBeNull());
      useStockExceptionPrompt.getState().answer(true);
      const out = await pending;
      expect(out.products[0].stockException?.name).toBe("ana@loja.com");
      ids.push(out.products[0].stockException!.id!);
    }
    profile.display_name = " Ana Souza ";
    expect(ids[0]).not.toBe(ids[1]);
  });
  it("carrinho que já existe: o aviso sabe que é edição (Salvar / Não salvar)", async () => {
    const run = vi.fn().mockResolvedValue({ error: refused });
    const editing = saveWithStockException([item], run, { editing: true });
    await vi.waitFor(() => expect(useStockExceptionPrompt.getState().pending?.editing).toBe(true));
    useStockExceptionPrompt.getState().answer(false);
    expect((await editing).declined).toBe(true);
    const creating = saveWithStockException([item], run);
    await vi.waitFor(() => expect(useStockExceptionPrompt.getState().pending?.editing).toBe(false));
    useStockExceptionPrompt.getState().answer(false);
    await creating;
  });
});
