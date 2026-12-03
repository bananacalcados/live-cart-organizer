import { describe, it, expect } from "vitest";
import { buildClientLookup, buildOrderLookup, buildDirectPattern } from "./finalizeExchangeSearch";

describe("Consulta de trocas — filtros do servidor", () => {
  it("cliente por nome não busca telefone", () => {
    expect(buildClientLookup("Larissa")).toEqual({ saleOr: "customer_name.ilike.%Larissa%", customerOr: "name.ilike.%Larissa%" });
  });
  it("cliente por telefone usa só dígitos", () => {
    const f = buildClientLookup("(33) 99999-1234")!;
    expect(f.saleOr).toContain("customer_phone.ilike.%33999991234%");
    expect(f.customerOr).toContain("whatsapp.ilike.%33999991234%");
  });
  it("termo curto ou com curingas não vira filtro", () => {
    expect(buildClientLookup("a")).toBeNull();
    expect(buildDirectPattern("%")).toBeNull();
    expect(buildDirectPattern("TD-12,x")).toBe("%TD-12 x%");
  });
  it("pedido aceita # e busca nas observações", () => {
    expect(buildOrderLookup("#1234")).toBe("external_order_id.ilike.%1234%,notes.ilike.%#1234%");
    expect(buildOrderLookup("")).toBeNull();
  });
});
