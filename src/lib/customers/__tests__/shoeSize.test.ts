import { describe, expect, it } from "vitest";
import { parseShoeSize, shoeSizeAuditOnStaffSave, shoeSizeSourceLabel } from "@/lib/customers/shoeSize";

describe("número que calça", () => {
  it("aceita só número inteiro de 17 a 46", () => {
    expect(parseShoeSize("37")).toBe(37);
    expect(parseShoeSize(" 17 ")).toBe(17);
    expect(parseShoeSize(46)).toBe(46);
    for (const bad of ["", null, undefined, "16", "47", "3", "375", "37/38", "37,5", "trinta", "-37"]) expect(parseShoeSize(bad)).toBeNull();
  });
  it("origem vira equipe só quando a equipe muda o número", () => {
    const now = "2026-12-16T13:00:00.000Z";
    expect(shoeSizeAuditOnStaffSave("37", "37", now)).toEqual({});
    expect(shoeSizeAuditOnStaffSave(null, "", now)).toEqual({});
    expect(shoeSizeAuditOnStaffSave("37", "38", now)).toEqual({ shoe_size_source: "equipe", shoe_size_updated_at: now });
    expect(shoeSizeAuditOnStaffSave(null, "36", now)).toEqual({ shoe_size_source: "equipe", shoe_size_updated_at: now });
    expect(shoeSizeAuditOnStaffSave("37", null, now)).toEqual({ shoe_size_source: null, shoe_size_updated_at: null });
  });
  it("mostra a origem com a data e fica vazio para número antigo sem origem", () => {
    expect(shoeSizeSourceLabel("cliente", "2026-12-16T13:00:00Z")).toBe("Informado pela cliente em 16/12/2026");
    expect(shoeSizeSourceLabel("inferido")).toBe("Estimado pelas compras");
    expect(shoeSizeSourceLabel(null, "2026-12-16T13:00:00Z")).toBe("");
  });
});
