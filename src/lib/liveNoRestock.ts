import { create } from "zustand";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

/** Produto "sem reposição" da live sem par no estoque: o banco recusa com este código. */
export const NO_RESTOCK_CODE = "LNR01";

export interface NoRestockBlocked { key: string; title: string; variant: string; code?: string; size?: string; available: number; wanted: number }
export interface StockException { confirmed: boolean; name?: string; by?: string; at?: string }
type StockItem = { id?: string; shopifyId?: string; erp_variant_id?: string; sku?: string | null; stockException?: StockException };

/** Mesma chave que o banco usa para reconhecer o item. */
export const stockItemKey = (p: StockItem) => p.shopifyId || p.erp_variant_id || p.sku || p.id || "";

export function parseNoRestockError(error: unknown): NoRestockBlocked[] | null {
  const e = error as { code?: string; details?: string } | null;
  if (!e || e.code !== NO_RESTOCK_CODE) return null;
  try {
    const list = JSON.parse(e.details || "[]");
    return Array.isArray(list) ? list.filter((b) => b && typeof b.key === "string" && b.key) : [];
  } catch { return []; }
}

/** Marca só os itens recusados; o servidor carimba quem e quando. */
export function markStockException<P extends StockItem>(products: P[], blocked: NoRestockBlocked[], name?: string): P[] {
  const keys = new Set(blocked.map((b) => b.key));
  return products.map((p) => (keys.has(stockItemKey(p)) ? { ...p, stockException: { confirmed: true, ...(name ? { name } : {}) } } : p));
}

interface PromptState {
  pending: { blocked: NoRestockBlocked[]; resolve: (ok: boolean) => void } | null;
  ask: (blocked: NoRestockBlocked[]) => Promise<boolean>;
  answer: (ok: boolean) => void;
}
export const useStockExceptionPrompt = create<PromptState>((set, get) => ({
  pending: null,
  ask: (blocked) => new Promise<boolean>((resolve) => {
    get().pending?.resolve(false);
    set({ pending: { blocked, resolve } });
  }),
  answer: (ok) => { const p = get().pending; set({ pending: null }); p?.resolve(ok); },
}));

/**
 * Grava os itens do carrinho. Se o banco recusar por falta de par, pergunta à equipe se abre a
 * exceção e, com a confirmação, grava de novo com os itens marcados. Uma tentativa só.
 */
export async function saveWithStockException<P extends StockItem, R extends { error: unknown }>(
  products: P[], run: (products: P[]) => PromiseLike<R>,
): Promise<R & { products: P[]; declined: boolean }> {
  const first = await run(products);
  const blocked = parseNoRestockError(first.error);
  if (!blocked) return { ...first, products, declined: false };
  const ok = blocked.length > 0 && await useStockExceptionPrompt.getState().ask(blocked);
  if (!ok) {
    toast.error("Sem par no estoque: o produto está marcado como sem reposição e não entrou no carrinho.");
    return { ...first, products, declined: true };
  }
  let name: string | undefined;
  try { name = (await supabase.auth.getUser()).data.user?.email || undefined; } catch { /* o servidor registra quem foi */ }
  const marked = markStockException(products, blocked, name);
  const second = await run(marked);
  return { ...second, products: marked, declined: false };
}
