import { create } from "zustand";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

/** Produto "sem reposição" da live sem par no estoque: o banco recusa com este código. */
export const NO_RESTOCK_CODE = "LNR01";

export interface NoRestockBlocked { key: string; title: string; variant: string; code?: string; size?: string; available: number; wanted: number }
/** `id` identifica cada confirmação: o servidor só aceita como nova a que ainda não estava gravada no item. */
export interface StockException { confirmed: boolean; id?: string; name?: string; by?: string; at?: string }
/** A vendedora escolheu não abrir a exceção: quem chamou não mostra erro genérico por cima do aviso. */
export class StockExceptionDeclined extends Error {
  constructor() { super("Sem par no estoque: exceção não confirmada"); this.name = "StockExceptionDeclined"; }
}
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

/** Marca só os itens recusados; o servidor carimba quem (nome do perfil) e quando. */
export function markStockException<P extends StockItem>(products: P[], blocked: NoRestockBlocked[], name?: string, id?: string): P[] {
  const keys = new Set(blocked.map((b) => b.key));
  return products.map((p) => (keys.has(stockItemKey(p)) ? { ...p, stockException: { confirmed: true, ...(id ? { id } : {}), ...(name ? { name } : {}) } } : p));
}

/** Nome de quem está logado: o do perfil da equipe; sem ele, o e-mail. */
async function currentStaffName(): Promise<string | undefined> {
  try {
    const user = (await supabase.auth.getUser()).data.user;
    if (!user) return undefined;
    const { data } = await supabase.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle();
    return data?.display_name?.trim() || user.email || undefined;
  } catch { return undefined; /* o servidor registra quem foi */ }
}

interface PromptState {
  pending: { blocked: NoRestockBlocked[]; editing: boolean; resolve: (ok: boolean) => void } | null;
  ask: (blocked: NoRestockBlocked[], editing?: boolean) => Promise<boolean>;
  answer: (ok: boolean) => void;
}
export const useStockExceptionPrompt = create<PromptState>((set, get) => ({
  pending: null,
  ask: (blocked, editing = false) => new Promise<boolean>((resolve) => {
    get().pending?.resolve(false);
    set({ pending: { blocked, editing, resolve } });
  }),
  answer: (ok) => { const p = get().pending; set({ pending: null }); p?.resolve(ok); },
}));

/**
 * Grava os itens do carrinho. Se o banco recusar por falta de par, pergunta à equipe se abre a
 * exceção e, com a confirmação, grava de novo com os itens marcados. Uma tentativa só.
 */
export async function saveWithStockException<P extends StockItem, R extends { error: unknown }>(
  products: P[], run: (products: P[]) => PromiseLike<R>, options?: { /** Carrinho que já existe: o aviso fala em salvar, não em criar. */ editing?: boolean },
): Promise<R & { products: P[]; declined: boolean }> {
  const first = await run(products);
  const blocked = parseNoRestockError(first.error);
  if (!blocked) return { ...first, products, declined: false };
  const ok = blocked.length > 0 && await useStockExceptionPrompt.getState().ask(blocked, !!options?.editing);
  if (!ok) {
    toast.error("Sem par no estoque: o produto está marcado como sem reposição e não entrou no carrinho.");
    return { ...first, products, declined: true };
  }
  const marked = markStockException(products, blocked, await currentStaffName(), crypto.randomUUID());
  const second = await run(marked);
  return { ...second, products: marked, declined: false };
}
