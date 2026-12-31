import { describe, expect, it } from "vitest";
import { canConfirmSend, categoryInfo, estimatedCost, type GateCheck } from "@/lib/marketing/templateGate";

const check = (o: Partial<GateCheck> = {}): GateCheck => ({
  ok: true, allowed: true, category: "UTILITY", status: "APPROVED", message: "", failed: false, authorized: false, unitCostBrl: 0.04, ...o,
});

describe("resumo antes de disparar (conferência de categoria)", () => {
  it("utilidade e autenticação confirmam direto", () => {
    expect(canConfirmSend({ check: check(), acknowledged: false, isAdmin: false }).ok).toBe(true);
    expect(canConfirmSend({ check: check({ category: "AUTHENTICATION" }), acknowledged: false, isAdmin: false }).ok).toBe(true);
  });
  it("marketing exige marcar 'Entendo que será cobrado como marketing'", () => {
    const c = check({ category: "MARKETING", allowed: false });
    expect(canConfirmSend({ check: c, acknowledged: false, isAdmin: true }).ok).toBe(false);
    expect(canConfirmSend({ check: c, acknowledged: true, isAdmin: true })).toMatchObject({ ok: true, needsAuthorization: true });
  });
  it("marketing sem autorização: quem não é administrador não confirma, nem marcando", () => {
    const c = check({ category: "MARKETING", allowed: false });
    expect(canConfirmSend({ check: c, acknowledged: true, isAdmin: false }).ok).toBe(false);
  });
  it("marketing já autorizado para este disparo: qualquer um confirma depois de marcar", () => {
    const c = check({ category: "MARKETING", authorized: true });
    expect(canConfirmSend({ check: c, acknowledged: false, isAdmin: false }).ok).toBe(false);
    expect(canConfirmSend({ check: c, acknowledged: true, isAdmin: false })).toMatchObject({ ok: true, needsAuthorization: false });
  });
  it("consulta que falhou, modelo não aprovado ou sem conferência nunca confirmam", () => {
    expect(canConfirmSend({ check: null, acknowledged: true, isAdmin: true }).ok).toBe(false);
    expect(canConfirmSend({ check: check({ failed: true, category: null, status: null }), acknowledged: true, isAdmin: true }).ok).toBe(false);
    expect(canConfirmSend({ check: check({ status: "PAUSED" }), acknowledged: true, isAdmin: true }).ok).toBe(false);
  });
  it("custo estimado = pessoas x custo da categoria conferida", () => {
    expect(estimatedCost(1000, 0.35)).toBeCloseTo(350);
    expect(estimatedCost(1000, null)).toBeNull();
  });
  it("etiquetas em português", () => {
    expect(categoryInfo("utility").label).toBe("Utilidade");
    expect(categoryInfo("MARKETING").label).toBe("Marketing");
    expect(categoryInfo("AUTHENTICATION").label).toBe("Autenticação");
  });
});
