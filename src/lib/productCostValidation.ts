import { normalizeVariantOverride } from "./variantPriceOverride";

export const PRODUCT_COST_REQUIRED = "Preencha o preço de custo para salvar";

export function hasPositiveProductCost(value: unknown): boolean {
  if (typeof value !== "number" && typeof value !== "string") return false;
  const n = Number(String(value).trim().replace(",", "."));
  return Number.isFinite(n) && n > 0;
}

/** Blank/zero overrides keep following the parent, as in the existing catalog. */
export function hasPositiveVariantCost(parent: string | number | null | undefined, override?: string | number | null): boolean {
  const inherited = Number(String(parent ?? "").replace(",", "."));
  return hasPositiveProductCost(normalizeVariantOverride(override, inherited) ?? inherited);
}

export function partitionProductCostRows<T>(rows: readonly T[], cost: (row: T) => unknown): { accepted: T[]; rejected: T[] } {
  const accepted: T[] = [];
  const rejected: T[] = [];
  for (const row of rows) (hasPositiveProductCost(cost(row)) ? accepted : rejected).push(row);
  return { accepted, rejected };
}