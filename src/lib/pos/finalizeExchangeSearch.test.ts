import { describe, it, expect } from "vitest";
import { buildFinalizeSearchFilters, buildIdsOr, isSearchActive, sanitizeSearchTerm } from "./finalizeExchangeSearch";

describe("finalizeExchangeSearch", () => {
  it("só ativa com 2+ caracteres úteis", () => {
    expect(isSearchActive("a")).toBe(false);
    expect(isSearchActive(" %, ")).toBe(false);
    expect(isSearchActive("la")).toBe(true);
    expect(buildFinalizeSearchFilters("x")).toBeNull();
  });
  it("monta filtros por código, postagem, cliente e pedido", () => {
    const f = buildFinalizeSearchFilters("TD-2026-000343")!;
    expect(f.codeOr).toBe("codigo_devolucao.ilike.%TD-2026-000343%,codigo_postagem_reversa.ilike.%TD-2026-000343%");
    expect(buildFinalizeSearchFilters("Larissa Dutra")!.saleOr).toBe("customer_name.ilike.%Larissa Dutra%,external_order_id.ilike.%Larissa Dutra%");
    expect(buildFinalizeSearchFilters("#1234")!.saleOr).toContain("external_order_id.ilike.%1234%");
  });
  it("remove caracteres que quebram o filtro", () => {
    expect(sanitizeSearchTerm("ana,(maria)%")).toBe("ana maria");
  });
  it("junta ids de venda e cliente sem duplicar", () => {
    expect(buildIdsOr(["a", "a"], ["c"])).toBe("pedido_original_id.in.(a),cliente_id.in.(c)");
    expect(buildIdsOr([], [])).toBeNull();
  });
});
