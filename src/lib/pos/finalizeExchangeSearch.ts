// Busca no servidor do "Finalizar Troca / Devolução": monta os filtros (puro, testável).
export const FINALIZE_PAGE_SIZE = 100;
export const FINALIZE_SEARCH_CAP = 200;
export const FINALIZE_SEARCH_MIN = 2;

/** Limpa o termo para ilike dentro de .or(): remove curingas e separadores do PostgREST. */
export function sanitizeSearchTerm(raw: string): string {
  return raw.trim().replace(/[%_\\,()*:"]/g, " ").replace(/\s+/g, " ").trim();
}

export function isSearchActive(raw: string): boolean {
  return sanitizeSearchTerm(raw).length >= FINALIZE_SEARCH_MIN;
}

export interface FinalizeSearchFilters {
  pattern: string;
  /** filtro .or() direto em trocas_devolucoes (códigos) */
  codeOr: string;
  /** filtro .or() em pos_sales (cliente / nº do pedido) */
  saleOr: string;
  /** padrão para pos_customers.name */
  customerNamePattern: string;
}

export function buildFinalizeSearchFilters(raw: string): FinalizeSearchFilters | null {
  const t = sanitizeSearchTerm(raw);
  if (t.length < FINALIZE_SEARCH_MIN) return null;
  const p = `%${t}%`;
  const num = t.replace(/^#/, "").trim();
  const numP = `%${num}%`;
  return {
    pattern: p,
    codeOr: `codigo_devolucao.ilike.${p},codigo_postagem_reversa.ilike.${p}`,
    saleOr: `customer_name.ilike.${p},external_order_id.ilike.${numP}`,
    customerNamePattern: p,
  };
}

/** Junta os ids encontrados em cliente/pedido num filtro .or() extra para trocas_devolucoes. */
export function buildIdsOr(saleIds: string[], customerIds: string[]): string | null {
  const parts: string[] = [];
  const s = [...new Set(saleIds)].slice(0, FINALIZE_SEARCH_CAP);
  const c = [...new Set(customerIds)].slice(0, FINALIZE_SEARCH_CAP);
  if (s.length) parts.push(`pedido_original_id.in.(${s.join(",")})`);
  if (c.length) parts.push(`cliente_id.in.(${c.join(",")})`);
  return parts.length ? parts.join(",") : null;
}

// ---- Consulta de Trocas / Devoluções (ExchangeSearchList) ----
export const EXCHANGE_LIST_PAGE_SIZE = 100;

export interface ExchangeClientLookup {
  /** .or() em pos_sales: nome ou telefone da cliente */
  saleOr: string;
  /** .or() em pos_customers: nome ou WhatsApp */
  customerOr: string;
}

/** Cliente: nome ou telefone/WhatsApp (telefone usa só dígitos, mín. 4). */
export function buildClientLookup(raw: string): ExchangeClientLookup | null {
  const t = sanitizeSearchTerm(raw);
  if (t.length < FINALIZE_SEARCH_MIN) return null;
  const p = `%${t}%`;
  const digits = t.replace(/\D/g, "");
  const saleParts = [`customer_name.ilike.${p}`];
  const custParts = [`name.ilike.${p}`];
  if (digits.length >= 4) {
    const d = `%${digits.slice(-11)}%`;
    saleParts.push(`customer_phone.ilike.${d}`);
    custParts.push(`whatsapp.ilike.${d}`);
  }
  return { saleOr: saleParts.join(","), customerOr: custParts.join(",") };
}

/** Nº do pedido: external_order_id ou "#123" nas observações da venda. */
export function buildOrderLookup(raw: string): string | null {
  const num = sanitizeSearchTerm(raw).replace(/^#/, "").trim();
  if (num.length < 1) return null;
  return `external_order_id.ilike.%${num}%,notes.ilike.%#${num}%`;
}

/** Termo direto (código TD / postagem) já limpo, ou null se curto demais. */
export function buildDirectPattern(raw: string): string | null {
  const t = sanitizeSearchTerm(raw);
  return t.length >= FINALIZE_SEARCH_MIN ? `%${t}%` : null;
}
