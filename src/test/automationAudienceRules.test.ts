import { describe, it, expect } from "vitest";
import {
  parseAudienceRules, rfmLoadMode, normalizeDdds, effectiveLastPurchaseMs, passesPurchaseWindow,
} from "../../supabase/functions/automation-dispatch-audience/audience-rules";

const DAY = 86_400_000;
const now = Date.parse("2026-12-20T21:00:00Z");
const none = { byCustomer: new Map<string, number>(), bySuffix: new Map<string, number>() };

describe("Público do disparo por audiência", () => {
  it("só 'Loja Física' marcado (sem segmento) carrega todos os segmentos, não zero", () => {
    expect(rfmLoadMode(parseAudienceRules({ audience_regions: ["local"] }))).toBe("all");
  });
  it("DDD ou última compra sozinhos também valem como filtro", () => {
    expect(rfmLoadMode(parseAudienceRules({ audience_ddds: ["33"] }))).toBe("all");
    expect(rfmLoadMode(parseAudienceRules({ audience_not_bought_days: 30 }))).toBe("all");
  });
  it("nada marcado continua vazio; segmento marcado continua por segmento", () => {
    expect(rfmLoadMode(parseAudienceRules({}))).toBe("none");
    expect(rfmLoadMode(parseAudienceRules({ audience_rfm_segments: ["lost"], audience_regions: ["local"] }))).toBe("segments");
    expect(rfmLoadMode(parseAudienceRules({ audience_rfm_all: true }))).toBe("all");
  });
  it("DDD aceita texto solto e ignora o que não é DDD", () => {
    expect(normalizeDdds("33, 031;33 abc 9")).toEqual(["33", "31"]);
    expect(parseAudienceRules({ audience_ddds: ["33"] }).ddds).toEqual(["33"]);
  });
  it("incluir quem comprou nos últimos 30 dias", () => {
    const r = parseAudienceRules({ audience_bought_within_days: 30 });
    expect(passesPurchaseWindow(now - 10 * DAY, r, now)).toBe(true);
    expect(passesPurchaseWindow(now - 31 * DAY, r, now)).toBe(false);
    expect(passesPurchaseWindow(null, r, now)).toBe(false);
  });
  it("excluir quem comprou nos últimos 30 dias", () => {
    const r = parseAudienceRules({ audience_not_bought_days: 30 });
    expect(passesPurchaseWindow(now - 10 * DAY, r, now)).toBe(false);
    expect(passesPurchaseWindow(now - 31 * DAY, r, now)).toBe(true);
    expect(passesPurchaseWindow(null, r, now)).toBe(true);
  });
  it("venda recente da loja/live vale mesmo com o cadastro atrasado", () => {
    const row = { id: "c1", phone_suffix8: "99990000", last_purchase_at: new Date(now - 200 * DAY).toISOString() };
    expect(effectiveLastPurchaseMs(row, none)).toBe(now - 200 * DAY);
    expect(effectiveLastPurchaseMs(row, { byCustomer: new Map([["c1", now - 2 * DAY]]), bySuffix: new Map() })).toBe(now - 2 * DAY);
    expect(effectiveLastPurchaseMs({ id: "x", phone_suffix8: "99990000" }, { byCustomer: new Map(), bySuffix: new Map([["99990000", now - DAY]]) })).toBe(now - DAY);
    expect(effectiveLastPurchaseMs({ id: "x" }, none)).toBeNull();
  });
  it("dias fora da faixa são limitados", () => {
    const r = parseAudienceRules({ audience_bought_within_days: 9999, audience_not_bought_days: -3 });
    expect(r.boughtWithinDays).toBe(365);
    expect(r.notBoughtDays).toBe(0);
  });
});
