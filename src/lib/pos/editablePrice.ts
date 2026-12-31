export interface EditablePriceItem {
  price: number;
  priceText?: string;
}

export function sanitizeEditablePrice(value: string): string {
  return value.replace(/[^\d.,]/g, "");
}

export function parseEditablePrice(value: string): number {
  const clean = sanitizeEditablePrice(value);
  if (!clean) return 0;
  const normalized = clean.includes(",")
    ? clean.replace(/\./g, "").replace(",", ".")
    : clean;
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/** Altera só a cópia do item no carrinho; o preço do catálogo continua intacto. */
export function withEditablePrice<T extends EditablePriceItem>(item: T, value: string): T & { priceText: string } {
  const priceText = sanitizeEditablePrice(value);
  return { ...item, priceText, price: parseEditablePrice(priceText) };
}
