import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { computePayroll } from "@/lib/pos/payroll";
import { personGoalView, revenueLogImpact, type RevenueLogRow } from "@/lib/pos/storePayroll";
import { cancelsOriginalSaleOnOpen } from "@/lib/pos/finalizeExchange";

describe("abrir troca/devolução", () => {
  it("troca total não tira a venda original das métricas", () => expect(cancelsOriginalSaleOnOpen("troca", true)).toBe(false));
  it("troca parcial também não", () => expect(cancelsOriginalSaleOnOpen("troca", false)).toBe(false));
  it("devolução total mantém o comportamento atual", () => expect(cancelsOriginalSaleOnOpen("devolucao", true)).toBe(true));
  it("devolução parcial não cancela", () => expect(cancelsOriginalSaleOnOpen("devolucao", false)).toBe(false));
});

describe("Meus Dados e Metas Escalonadas mostram o mesmo número", () => {
  const scale = [
    { achievement_percent: 80, commission_percent: 1 },
    { achievement_percent: 100, commission_percent: 2 },
    { achievement_percent: 120, commission_percent: 3 },
  ];
  const result = computePayroll({
    sales: [{ id: "s1", store_id: "st", seller_id: "v1", sale_type: "fisica", total: 9000, shipping_cost: 0, payment_details: null, subtotal: 9000, discount: 0 }],
    sellers: [{ id: "v1", name: "Ana Clara", store_id: "st" }],
    stores: [{ id: "st", name: "Loja Pérola" }],
    people: [{ id: "p1", name: "Ana Clara", is_active: true, receives_all_lives: false, manual_goal_value: null }],
    peopleSellers: [{ person_id: "p1", seller_id: "v1" }],
    liveParticipants: [], scale, goals: [{ seller_id: "v1", goal_value: 10000 }], eventOptOuts: [],
  });
  const person = result.people.find((p) => p.personId === "p1")!;

  it("no mês usa a meta, o faturamento e a comissão da folha (não a meta fixa antiga)", () => {
    const v = personGoalView(person, { scale, fixedTiers: [] });
    expect(v.goal).toBe(10000);
    expect(v.total).toBe(9000);
    expect(v.achievementPct).toBe(90);
    expect(v.commissionPct).toBe(1);
    expect(v.commissionValue).toBe(90);
    expect(v.missing).toBe(1000);
    expect(v.commissionValue).toBe(person.commissionValue);
  });
  it("no dia a meta é a do mês dividida pelos dias úteis", () => {
    const v = personGoalView(person, { daily: true, businessDaysInMonth: 25, scale, fixedTiers: [] });
    expect(v.goal).toBe(400);
    expect(v.missing).toBe(0);
  });
});

describe("o que mudou no faturamento", () => {
  const row = (o: Partial<RevenueLogRow>): RevenueLogRow => ({
    id: "1", sale_id: "s", old_seller_id: "ana", new_seller_id: "ana", customer_name: "Cliente",
    value_before: 359.99, value_after: 0, reason: "", changed_at: "2026-12-28T21:37:00Z", ...o,
  });
  const ana = new Set(["ana"]);
  it("venda que saiu aparece com sinal de menos", () => expect(revenueLogImpact(row({}), ana)).toBe(-359.99));
  it("venda que voltou aparece com sinal de mais", () => expect(revenueLogImpact(row({ value_before: 0, value_after: 359.99 }), ana)).toBe(359.99));
  it("mudança de valor mostra só a diferença", () => expect(revenueLogImpact(row({ value_after: 300 }), ana)).toBe(-59.99));
  it("troca de vendedora tira de uma e soma na outra", () => {
    const r = row({ value_before: 300, value_after: 300, new_seller_id: "bia" });
    expect(revenueLogImpact(r, ana)).toBe(-300);
    expect(revenueLogImpact(r, new Set(["bia"]))).toBe(300);
  });
});
