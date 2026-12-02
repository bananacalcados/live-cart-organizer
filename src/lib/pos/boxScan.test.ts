import { describe, expect, it } from "vitest";
import { isScannerBurst } from "./boxScan";

describe("leitor x digitação", () => {
  it("leitura rápida do leitor conta", () => expect(isScannerBurst([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], 13)).toBe(true));
  it("digitação humana não conta", () => expect(isScannerBurst([0, 180, 350, 520, 700, 900, 1100, 1300], 8)).toBe(false));
  it("código curto não conta", () => expect(isScannerBurst([0, 10, 20], 3)).toBe(false));
  it("uma pausa no meio não conta", () => expect(isScannerBurst([0, 10, 20, 30, 400, 410, 420, 430], 8)).toBe(false));
});
