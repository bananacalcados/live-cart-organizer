import { describe, expect, it } from "vitest";
import { missingTemplateVars } from "./templateVars";

describe("missingTemplateVars", () => {
  it("aponta a variável deixada em branco", () => {
    expect(missingTemplateVars(["{{1}}", "{{2}}"], { "{{1}}": "Rosi Barbosa", "{{2}}": "" })).toEqual(["{{2}}"]);
  });
  it("espaço em branco não conta como preenchido", () => {
    expect(missingTemplateVars(["{{1}}"], { "{{1}}": "   " })).toEqual(["{{1}}"]);
  });
  it("libera quando todas estão preenchidas", () => {
    expect(missingTemplateVars(["{{1}}", "{{2}}"], { "{{1}}": "Rosi", "{{2}}": "de troca" })).toEqual([]);
  });
});
