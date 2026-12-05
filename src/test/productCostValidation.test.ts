import { describe, expect, it } from "vitest";
import { hasPositiveProductCost, hasPositiveVariantCost, partitionProductCostRows } from "@/lib/productCostValidation";
import { emptyMaster, validateCreate } from "@/mobile/inventory/productCreate";

describe("custo obrigatório na criação", () => {
  it.each(["", " ", 0, "0", "0,00", null, undefined, -1, "abc", Infinity, "10abc"])("não aceita custo vazio, zero ou inválido: %s", (cost) => {
    expect(hasPositiveProductCost(cost)).toBe(false);
  });
  it.each([0.01, "0.01", "50,25", 80])("aceita custo positivo: %s", (cost) => {
    expect(hasPositiveProductCost(cost)).toBe(true);
  });
  it("novas variações exigem custo efetivo sem bloquear pai antigo", () => {
    expect(hasPositiveVariantCost(0, "")).toBe(false);
    expect(hasPositiveVariantCost(null, 0)).toBe(false);
    expect(hasPositiveVariantCost(0, 50)).toBe(true);
    expect(hasPositiveVariantCost(50, "")).toBe(true);
    expect(hasPositiveVariantCost(50, "0")).toBe(true);
  });
  it("importação recusa só as linhas sem custo e preserva seus números", () => {
    const rows = [{ line: 2, cost: 30 }, { line: 5, cost: 0 }, { line: 8, cost: null }];
    const split = partitionProductCostRows(rows, (row) => row.cost);
    expect(split.accepted).toEqual([{ line: 2, cost: 30 }]);
    expect(split.rejected.map((row) => row.line)).toEqual([5, 8]);
    expect(rows).toHaveLength(3);
  });
  it("cadastro manual mobile não salva custo zero nem vazio", () => {
    const rows = [{ color: "Preto", size: "37", qty: "1" }];
    for (const costPrice of ["", "0"]) expect(validateCreate({ ...emptyMaster(), name: "Tênis", costPrice }, "loja", rows)).not.toBeNull();
    expect(validateCreate({ ...emptyMaster(), name: "Tênis", costPrice: "50" }, "loja", rows)).toBeNull();
  });
});