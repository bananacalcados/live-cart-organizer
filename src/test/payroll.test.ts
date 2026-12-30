import { describe, it, expect } from "vitest";
import { computePayroll, commissionPctForAchievement, type PayrollScaleRow } from "@/lib/pos/payroll";

const scale: PayrollScaleRow[] = [
  { achievement_percent: 80, commission_percent: 0.5 },
  { achievement_percent: 90, commission_percent: 0.7 },
  { achievement_percent: 100, commission_percent: 1.0 },
  { achievement_percent: 110, commission_percent: 1.2 },
  { achievement_percent: 120, commission_percent: 1.5 },
];

describe("commissionPctForAchievement", () => {
  it("picks the highest tier reached", () => {
    expect(commissionPctForAchievement(50, scale)).toBe(0);
    expect(commissionPctForAchievement(80, scale)).toBe(0.5);
    expect(commissionPctForAchievement(96, scale)).toBe(0.7);
    expect(commissionPctForAchievement(100, scale)).toBe(1.0);
    expect(commissionPctForAchievement(119, scale)).toBe(1.2);
    expect(commissionPctForAchievement(130, scale)).toBe(1.5);
  });
});

describe("computePayroll — divisão de live", () => {
  const stores = [
    { id: "st-perola", name: "Loja Perola" },
    { id: "st-centro", name: "Loja Centro" },
  ];
  const sellers = [
    { id: "sl-viviane", name: "Viviane físico", store_id: "st-perola" },
    { id: "sl-emilly", name: "Emilly", store_id: "st-perola" },
    { id: "sl-vitoria", name: "Vitoria A Fisico", store_id: "st-perola" },
    { id: "sl-live", name: "Live Shopping", store_id: "st-perola" },
  ];
  const people = [
    { id: "p-viviane", name: "Viviane", is_active: true, receives_all_lives: false, manual_goal_value: null },
    { id: "p-emilly", name: "Emilly", is_active: true, receives_all_lives: false, manual_goal_value: null },
    { id: "p-vitoria", name: "Vitória", is_active: true, receives_all_lives: false, manual_goal_value: null },
  ];
  const peopleSellers = [
    { person_id: "p-viviane", seller_id: "sl-viviane" },
    { person_id: "p-emilly", seller_id: "sl-emilly" },
    { person_id: "p-vitoria", seller_id: "sl-vitoria" },
  ];

  it("divide o recebido (sem frete) das lives igualmente entre as participantes", () => {
    const sales = [
      // 20k bruto em live, mas 3k é frete → 17k recebido sem frete
      { id: "L1", store_id: "st-perola", seller_id: "sl-live", sale_type: "live", total: 20000, shipping_cost: 3000, payment_details: null },
      // venda física da Viviane
      { id: "F1", store_id: "st-perola", seller_id: "sl-viviane", sale_type: "physical", total: 1000, shipping_cost: 0, payment_details: null },
    ];
    const res = computePayroll({
      sales, sellers, stores, people, peopleSellers,
      liveParticipants: [
        { person_id: "p-viviane", store_id: "st-perola" },
        { person_id: "p-emilly", store_id: "st-perola" },
        { person_id: "p-vitoria", store_id: "st-perola" },
      ],
      scale, goals: [],
    });

    const live = res.liveByStore.find((l) => l.storeKey === "perola")!;
    expect(live.net).toBe(17000);
    expect(live.participants).toBe(3);
    expect(live.quota).toBeCloseTo(5666.67, 1);

    const viviane = res.people.find((p) => p.personId === "p-viviane")!;
    expect(viviane.channels.live_perola).toBeCloseTo(5666.67, 1);
    expect(viviane.channels.fisica_perola).toBe(1000);
    expect(viviane.total).toBeCloseTo(6666.67, 1);
  });

  it("híbrida recebe o total de todas as lives", () => {
    const hybridPeople = [
      ...people,
      { id: "p-jessica", name: "Jéssica", is_active: true, receives_all_lives: true, manual_goal_value: null },
    ];
    const sales = [
      { id: "L1", store_id: "st-perola", seller_id: "sl-live", sale_type: "live", total: 10000, shipping_cost: 0, payment_details: null },
      { id: "L2", store_id: "st-centro", seller_id: "sl-live", sale_type: "live", total: 5000, shipping_cost: 0, payment_details: null },
    ];
    const res = computePayroll({
      sales, sellers, stores, people: hybridPeople, peopleSellers,
      liveParticipants: [], scale, goals: [],
    });
    const jessica = res.people.find((p) => p.personId === "p-jessica")!;
    expect(jessica.channels.live_all).toBe(15000);
    expect(jessica.total).toBe(15000);
  });

  it("live com vendedora REAL mapeada credita direto à vendedora e sai do rateio (sem dupla contagem)", () => {
    const sales = [
      // Live atribuída manualmente à Viviane (vendedora real) — R$ 300, sem frete
      { id: "LM1", store_id: "st-perola", seller_id: "sl-viviane", sale_type: "live", total: 300, shipping_cost: 0, payment_details: null },
      // Live "genérica" (vendedor virtual) — deve ir pro pool/rateio
      { id: "LP1", store_id: "st-perola", seller_id: "sl-live", sale_type: "live", total: 1000, shipping_cost: 0, payment_details: null },
    ];
    const res = computePayroll({
      sales, sellers, stores, people, peopleSellers,
      liveParticipants: [
        { person_id: "p-viviane", store_id: "st-perola" },
        { person_id: "p-emilly", store_id: "st-perola" },
      ],
      scale, goals: [],
    });

    // Pool só contém a live genérica (1000), rateada entre 2 → 500 cada
    const live = res.liveByStore.find((l) => l.storeKey === "perola")!;
    expect(live.net).toBe(1300); // cartão: todas as lives; cota: só o pool genérico
    expect(live.quota).toBe(500);

    // Viviane: 300 direto + 500 de cota = 800 (a venda dela conta UMA vez, direto)
    const viviane = res.people.find((p) => p.personId === "p-viviane")!;
    expect(viviane.channels.live_perola).toBe(800);
    // Emilly só recebe a cota do pool
    const emilly = res.people.find((p) => p.personId === "p-emilly")!;
    expect(emilly.channels.live_perola).toBe(500);
  });
});

import { buildGoalTiers } from "@/lib/pos/payroll";

describe("buildGoalTiers — metas escalonadas", () => {
  it("calcula faturamento, falta e comissão por degrau (exemplo meta 31700)", () => {
    const tiers = buildGoalTiers(31700, 45000, scale);
    const t80 = tiers.find((t) => t.achievementPercent === 80)!;
    const t100 = tiers.find((t) => t.achievementPercent === 100)!;
    const t120 = tiers.find((t) => t.achievementPercent === 120)!;

    expect(t80.targetRevenue).toBeCloseTo(25360, 2);
    expect(t100.targetRevenue).toBeCloseTo(31700, 2);
    expect(t120.targetRevenue).toBeCloseTo(38040, 2);

    // com faturamento de 45k, todos os degraus foram atingidos
    expect(t120.reached).toBe(true);
    expect(t120.missing).toBe(0);
    // comissão projetada no degrau 120% = 38040 * 1.5%
    expect(t120.commissionValue).toBeCloseTo(570.6, 1);
    expect(t100.commissionPercent).toBe(1.0);
  });

  it("mostra quanto falta quando abaixo do degrau", () => {
    const tiers = buildGoalTiers(31700, 20000, scale);
    const t80 = tiers.find((t) => t.achievementPercent === 80)!;
    expect(t80.reached).toBe(false);
    expect(t80.missing).toBeCloseTo(5360, 2); // 25360 - 20000
  });

  it("retorna vazio sem meta", () => {
    expect(buildGoalTiers(0, 5000, scale)).toEqual([]);
  });
});

describe("computePayroll — rateio por evento e opt-out", () => {
  const stores = [{ id: "st-centro", name: "Loja Centro" }];
  const sellers = [
    { id: "sl-valeria", name: "Valéria físico", store_id: "st-centro" },
    { id: "sl-ana", name: "Ana", store_id: "st-centro" },
    { id: "sl-live", name: "Live Shopping", store_id: "st-centro" },
  ];
  const people = [
    { id: "p-valeria", name: "Valéria", is_active: true, receives_all_lives: false, manual_goal_value: null },
    { id: "p-ana", name: "Ana", is_active: true, receives_all_lives: false, manual_goal_value: null },
  ];
  const peopleSellers = [
    { person_id: "p-valeria", seller_id: "sl-valeria" },
    { person_id: "p-ana", seller_id: "sl-ana" },
  ];
  const liveParticipants = [
    { person_id: "p-valeria", store_id: "st-centro" },
    { person_id: "p-ana", store_id: "st-centro" },
  ];
  const sales = [
    { id: "E1", store_id: "st-centro", seller_id: "sl-live", sale_type: "live", total: 1000, shipping_cost: 0, payment_details: null, event_id: "ev-1" },
    { id: "E2", store_id: "st-centro", seller_id: "sl-live", sale_type: "live", total: 600, shipping_cost: 0, payment_details: null, event_id: "ev-2" },
  ];

  it("sem opt-out mantém o rateio igual entre participantes", () => {
    const res = computePayroll({ sales, sellers, stores, people, peopleSellers, liveParticipants, scale, goals: [] });
    const valeria = res.people.find((p) => p.personId === "p-valeria")!;
    expect(valeria.channels.live_centro).toBe(800); // 500 + 300
    expect(valeria.liveEvents).toHaveLength(2);
    expect(res.liveTotalNet).toBe(1600);
  });

  it("opt-out remove o evento da pessoa e redistribui a cota", () => {
    const res = computePayroll({
      sales, sellers, stores, people, peopleSellers, liveParticipants, scale, goals: [],
      eventOptOuts: [{ person_id: "p-valeria", event_id: "ev-2" }],
    });
    const valeria = res.people.find((p) => p.personId === "p-valeria")!;
    const ana = res.people.find((p) => p.personId === "p-ana")!;
    expect(valeria.channels.live_centro).toBe(500);
    expect(ana.channels.live_centro).toBe(1100); // 500 + 600 inteiro
    const ev2 = valeria.liveEvents.find((e) => e.eventId === "ev-2")!;
    expect(ev2.included).toBe(false);
    expect(ev2.credited).toBe(0);
  });

  it("live sem event_id continua rateada normalmente", () => {
    const res = computePayroll({
      sales: [{ id: "X", store_id: "st-centro", seller_id: "sl-live", sale_type: "live", total: 400, shipping_cost: 0, payment_details: null, event_id: null }],
      sellers, stores, people, peopleSellers, liveParticipants, scale, goals: [],
      eventOptOuts: [{ person_id: "p-valeria", event_id: "ev-2" }],
    });
    const valeria = res.people.find((p) => p.personId === "p-valeria")!;
    expect(valeria.channels.live_centro).toBe(200);
  });
});

describe("computePayroll — salário fixo e gratificação de cargo", () => {
  const stores = [{ id: "st-perola", name: "Loja Perola" }];
  const sellers = [{ id: "sl-viviane", name: "Viviane físico", store_id: "st-perola" }];
  const peopleSellers = [{ person_id: "p-viviane", seller_id: "sl-viviane" }];
  const sales = [
    { id: "F1", store_id: "st-perola", seller_id: "sl-viviane", sale_type: "physical", total: 10000, shipping_cost: 0, payment_details: null },
  ];

  it("soma salário + gratificação (40%) + comissão no total a pagar", () => {
    const res = computePayroll({
      sales, sellers, stores,
      people: [{ id: "p-viviane", name: "Viviane", is_active: true, receives_all_lives: false, manual_goal_value: 10000, base_salary: 2000, role_bonus_percent: 40 }],
      peopleSellers, liveParticipants: [], scale, goals: [],
    });
    const v = res.people[0];
    expect(v.baseSalary).toBe(2000);
    expect(v.roleBonusValue).toBe(800);
    expect(v.commissionValue).toBe(100); // 10000 * 1% (100% da meta)
    expect(v.totalPayout).toBe(2900);
  });

  it("sem salário cadastrado o total a pagar é só a comissão", () => {
    const res = computePayroll({
      sales, sellers, stores,
      people: [{ id: "p-viviane", name: "Viviane", is_active: true, receives_all_lives: false, manual_goal_value: 10000 }],
      peopleSellers, liveParticipants: [], scale, goals: [],
    });
    const v = res.people[0];
    expect(v.baseSalary).toBe(0);
    expect(v.roleBonusValue).toBe(0);
    expect(v.totalPayout).toBe(100);
  });
});

describe("computePayroll — regras Site/Live e vale-troca", () => {
  const stores = [
    { id: "st-site", name: "Site/Live" },
    { id: "st-perola", name: "Loja Perola" },
  ];
  const sellers = [
    { id: "sl-vitoria", name: "Vitoria", store_id: "st-perola" },
    { id: "sl-live", name: "Live Shopping", store_id: "st-perola" },
  ];
  const people = [
    { id: "p-vitoria", name: "Vitoria A", is_active: true, receives_all_lives: false, manual_goal_value: null },
    { id: "p-jessica", name: "Jessica", is_active: true, receives_all_lives: true, manual_goal_value: null },
  ];
  const peopleSellers = [{ person_id: "p-vitoria", seller_id: "sl-vitoria" }];
  const run = (sales: any[]) => computePayroll({
    sales, sellers, stores, people, peopleSellers, liveParticipants: [], scale, goals: [],
  });
  const vitoria = (result: ReturnType<typeof run>) => result.people.find((p) => p.personId === "p-vitoria")!;

  it("1) live da Site/Live conta só para híbrida, nunca para vendedora ou rateio", () => {
    const result = run([
      { id: "LS1", store_id: "st-site", seller_id: "sl-live", sale_type: "live", total: 1000, shipping_cost: 0, payment_details: null, event_id: "ev-site" },
      { id: "LS2", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "live", total: 200, shipping_cost: 0, payment_details: null, event_id: "ev-site" },
    ]);
    expect(vitoria(result).total).toBe(0);
    expect(result.people.find((p) => p.personId === "p-jessica")?.total).toBe(1200);
    expect(result.liveTotalNet).toBe(1200);
    expect(result.liveByStore).toEqual([{ storeKey: "site", storeId: "st-site", net: 1200, participants: 0, quota: 0 }]);
  });

  it("2) pedido Shopify ou do canal site não conta mesmo com vendedora real", () => {
    const result = run([
      { id: "SH1", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "link_online", external_source: "shopify", total: 300, shipping_cost: 0, payment_details: null },
      { id: "SH2", store_id: "st-perola", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "site", external_source: null, total: 400, shipping_cost: 0, payment_details: null },
    ]);
    expect(vitoria(result).total).toBe(0);
  });

  it("3) troca e diferença da troca na Site/Live entram pelo valor líquido", () => {
    const result = run([
      { id: "TR1", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "exchange", sales_channel: "link_online", external_source: "troca", total: 36, subtotal: 359.99, discount: 323.99, shipping_cost: 0, payment_details: null },
      { id: "TR2", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "link_online", total: 100, shipping_cost: 0, payment_details: null, notes: "🔁 Diferença da troca TD-2026-000001" },
    ]);
    expect(vitoria(result).channels.trocas_link_site).toBe(136);
    expect(vitoria(result).total).toBe(136);
  });

  it("4) link de pagamento da Site/Live conta só para vendedora real", () => {
    const result = run([
      { id: "LK1", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "link_online", total: 209.99, shipping_cost: 0, payment_details: null },
      { id: "LK2", store_id: "st-site", seller_id: "sl-live", sale_type: "online", sales_channel: "link_online", total: 999, shipping_cost: 0, payment_details: null },
    ]);
    expect(vitoria(result).channels.trocas_link_site).toBe(209.99);
    expect(vitoria(result).total).toBe(209.99);
  });

  it("5) diferença paga só com vale-troca não conta em nenhuma loja", () => {
    const result = run([
      { id: "VC1", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "link_online", total: 359.99, shipping_cost: 0, payment_details: null, payment_method: "Vale-troca", notes: "🔁 Diferença da troca TD-2026-000291\n✅ Diferença confirmada manualmente (Vale-troca)" },
      { id: "VC2", store_id: "st-perola", seller_id: "sl-vitoria", sale_type: "exchange", sales_channel: "link_online", total: 100, voucher_amount: 100, shipping_cost: 0, payment_details: null, payment_method: "troca_com_diferenca", notes: "🔁 Troca TD-2026-000002 · Diferença: R$ 100.00" },
      { id: "VC3", store_id: "st-site", seller_id: "sl-vitoria", sale_type: "online", sales_channel: "link_online", total: 100, shipping_cost: 0, payment_details: null, payment_method: "PIX", notes: "🔁 Diferença da troca TD-2026-000003" },
    ]);
    expect(vitoria(result).channels.trocas_link_site).toBe(100);
    expect(vitoria(result).channels.fisica_perola).toBe(0);
    expect(vitoria(result).total).toBe(100);
  });
});

describe("computePayroll — todas as lives das híbridas e resumo", () => {
  const stores = [
    { id: "perola", name: "Pérola" }, { id: "centro", name: "Centro" }, { id: "site", name: "Site/Live" },
  ];
  const people = [
    { id: "hybrid", name: "Jessica", is_active: true, receives_all_lives: true, manual_goal_value: null },
    { id: "store", name: "Emilly", is_active: true, receives_all_lives: false, manual_goal_value: 1000 },
  ];
  const sales = stores.map((store, index) => ({
    id: store.id, store_id: store.id, seller_id: null, sale_type: "live", total: (index + 1) * 1000,
    shipping_cost: 100, payment_details: null, event_id: store.id,
  }));
  const input = { stores, people, sales, sellers: [], peopleSellers: [], scale, goals: [],
    liveParticipants: stores.map((s) => ({ person_id: "store", store_id: s.id })),
  };

  it("híbrida recebe Site/Live + Pérola + Centro sem frete", () => {
    expect(computePayroll(input).people.find((p) => p.personId === "hybrid")?.channels.live_all).toBe(5700);
  });

  it("vendedora de loja não recebe cota Site/Live mesmo cadastrada como participante", () => {
    const result = computePayroll(input);
    const row = result.people.find((p) => p.personId === "store");
    expect(row?.total).toBe(2800);
    expect(row?.liveEvents.map((e) => e.storeKey)).toEqual(["perola", "centro"]);
    expect(result.liveByStore.find((s) => s.storeKey === "site")?.quota).toBe(0);
  });

  it("resumo e cartões somam todas as lojas, sem aplicar opt-out ao faturamento da loja", () => {
    const result = computePayroll(input);
    expect(result.liveByStore.map((s) => s.net)).toEqual([900, 1900, 2900]);
    expect(result.liveTotalNet).toBe(5700);
    expect(result.liveByStore.reduce((sum, s) => sum + s.net, 0)).toBe(5700);
  });

  it("opt-out da híbrida exclui somente aquele evento, inclusive Site/Live", () => {
    const result = computePayroll({ ...input, eventOptOuts: [{ person_id: "hybrid", event_id: "site" }] });
    expect(result.people.find((p) => p.personId === "hybrid")?.channels.live_all).toBe(2800);
    expect(result.liveTotalNet).toBe(5700);
  });

  it("sem meta não inventa percentual fixo de comissão para híbrida", () => {
    const row = computePayroll(input).people.find((p) => p.personId === "hybrid");
    expect(row?.total).toBe(5700);
    expect(row?.commissionPct).toBe(0);
    expect(row?.commissionValue).toBe(0);
  });

  it("live atribuída diretamente à híbrida entra uma única vez em Todas as Lives", () => {
    const result = computePayroll({ ...input,
      sales: [{ ...sales[0], seller_id: "hybrid-seller" }],
      sellers: [{ id: "hybrid-seller", name: "Jessica", store_id: "perola" }],
      peopleSellers: [{ person_id: "hybrid", seller_id: "hybrid-seller" }],
    });
    const row = result.people.find((p) => p.personId === "hybrid");
    expect(row?.channels.live_all).toBe(900);
    expect(row?.channels.live_perola).toBe(0);
    expect(row?.total).toBe(900);
    expect(result.liveTotalNet).toBe(900);
  });
});

describe("computePayroll — bônus fixo por degrau (por pessoa)", () => {
  const stores = [{ id: "st-perola", name: "Loja Perola" }];
  const sellers = [
    { id: "sl-gerente", name: "Gerente físico", store_id: "st-perola" },
    { id: "sl-vend", name: "Vendedora físico", store_id: "st-perola" },
  ];
  // Meta manual de 10.000 para as duas: o faturamento em R$ vira o % de atingimento direto.
  const people = [
    { id: "p-gerente", name: "Gerente", is_active: true, receives_all_lives: false, manual_goal_value: 10000 },
    { id: "p-vend", name: "Vendedora", is_active: true, receives_all_lives: false, manual_goal_value: 10000 },
  ];
  const peopleSellers = [
    { person_id: "p-gerente", seller_id: "sl-gerente" },
    { person_id: "p-vend", seller_id: "sl-vend" },
  ];
  const fixedTiers = [
    { person_id: "p-gerente", achievement_percent: 80, bonus_value: 300 },
    { person_id: "p-gerente", achievement_percent: 90, bonus_value: 500 },
    { person_id: "p-gerente", achievement_percent: 100, bonus_value: 800 },
    { person_id: "p-gerente", achievement_percent: 110, bonus_value: 1100 },
    { person_id: "p-gerente", achievement_percent: 120, bonus_value: 1500 },
  ];
  const run = (gerenteTotal: number, vendTotal: number, tiers = fixedTiers) => {
    const res = computePayroll({
      sales: [
        { id: "G", store_id: "st-perola", seller_id: "sl-gerente", sale_type: "physical", total: gerenteTotal, shipping_cost: 0, payment_details: null },
        { id: "V", store_id: "st-perola", seller_id: "sl-vend", sale_type: "physical", total: vendTotal, shipping_cost: 0, payment_details: null },
      ],
      sellers, stores, people, peopleSellers, liveParticipants: [], scale, goals: [], fixedTiers: tiers,
    });
    return {
      gerente: res.people.find((p) => p.personId === "p-gerente")!,
      vend: res.people.find((p) => p.personId === "p-vend")!,
    };
  };

  it("abaixo de 80% não recebe bônus nenhum", () => {
    const { gerente } = run(7900, 7900);
    expect(gerente.fixedBonus).toBe(true);
    expect(gerente.commissionValue).toBe(0);
    expect(gerente.commissionPct).toBe(0);
  });

  it("entre 100% e 110% recebe o bônus do degrau de 100%", () => {
    const { gerente } = run(10500, 10500);
    expect(gerente.commissionValue).toBe(800);
    expect(gerente.commissionPct).toBeCloseTo((800 / 10500) * 100, 6);
    expect(gerente.salaryPlusCommission).toBe(800);
  });

  it("exatamente no degrau já recebe o bônus dele", () => {
    expect(run(8000, 1).gerente.commissionValue).toBe(300);
    expect(run(11000, 1).gerente.commissionValue).toBe(1100);
  });

  it("acima de 120% recebe o bônus de 120%, sem crescer além do último degrau", () => {
    expect(run(12500, 1).gerente.commissionValue).toBe(1500);
    expect(run(30000, 1).gerente.commissionValue).toBe(1500);
  });

  it("os degraus da pessoa vêm do cadastro fixo, com o valor em R$", () => {
    const { gerente } = run(10500, 1);
    expect(gerente.tiers.map((t) => t.achievementPercent)).toEqual([80, 90, 100, 110, 120]);
    expect(gerente.tiers.map((t) => t.commissionValue)).toEqual([300, 500, 800, 1100, 1500]);
    expect(gerente.tiers.map((t) => t.reached)).toEqual([true, true, true, false, false]);
    expect(gerente.tiers.every((t) => t.commissionPercent === 0 && t.fixedBonus)).toBe(true);
    expect(gerente.tiers[3].missing).toBe(500);
  });

  it("quem não tem degraus fixos segue a escala global em %", () => {
    const { vend } = run(10500, 10500);
    expect(vend.fixedBonus).toBe(false);
    expect(vend.commissionPct).toBe(1.0);
    expect(vend.commissionValue).toBeCloseTo(105, 6);
    expect(vend.tiers.find((t) => t.achievementPercent === 100)?.commissionPercent).toBe(1.0);
    expect(run(12500, 12500).vend.commissionValue).toBeCloseTo(12500 * 0.015, 6);
    expect(run(7900, 7900).vend.commissionValue).toBe(0);
  });

  it("sem nenhum degrau cadastrado a pessoa volta para a escala global", () => {
    const { gerente } = run(10500, 1, []);
    expect(gerente.fixedBonus).toBe(false);
    expect(gerente.commissionValue).toBeCloseTo(105, 6);
  });

  it("só alguns degraus cadastrados: vale o maior atingido entre eles", () => {
    const only = [{ person_id: "p-gerente", achievement_percent: 100, bonus_value: 800 }];
    expect(run(9900, 1, only).gerente.commissionValue).toBe(0);
    expect(run(13000, 1, only).gerente.commissionValue).toBe(800);
  });
});

describe("computePayroll — crédito de meta", () => {
  const scale = [
    { achievement_percent: 80, commission_percent: 1 },
    { achievement_percent: 100, commission_percent: 2 },
  ];
  const sale = (id: string, seller: string, type: string, total: number) =>
    ({ id, store_id: "st", seller_id: seller, sale_type: type, total, shipping_cost: 0, payment_details: null, subtotal: total, discount: 0 }) as any;
  const base = {
    sales: [sale("s1", "v1", "fisica", 9000), sale("s2", "v2", "fisica", 5000), sale("l1", "live", "live", 3000)],
    sellers: [
      { id: "v1", name: "Ana", store_id: "st" },
      { id: "v2", name: "Bia", store_id: "st" },
      { id: "live", name: "Live Shopping", store_id: "st" },
    ],
    stores: [{ id: "st", name: "Loja Pérola" }],
    people: [
      { id: "p1", name: "Ana", is_active: true, receives_all_lives: false, manual_goal_value: null },
      { id: "p2", name: "Bia", is_active: true, receives_all_lives: false, manual_goal_value: null },
    ],
    peopleSellers: [{ person_id: "p1", seller_id: "v1" }, { person_id: "p2", seller_id: "v2" }],
    liveParticipants: [{ person_id: "p1", store_id: "st" }, { person_id: "p2", store_id: "st" }],
    scale,
    goals: [{ seller_id: "v1", goal_value: 11000 }, { seller_id: "v2", goal_value: 11000 }],
    eventOptOuts: [],
  };
  const person = (r: ReturnType<typeof computePayroll>, id: string) => r.people.find((p) => p.personId === id)!;

  it("sem ajuste nada muda", () => {
    const before = computePayroll(base);
    expect(computePayroll({ ...base, adjustments: [] })).toEqual(before);
    expect(person(before, "p1").channels.ajuste).toBe(0);
    expect(person(before, "p1").total).toBe(10500); // 9000 + cota de live 1500
    expect(person(before, "p1").commissionPct).toBe(1);
  });

  it("ajuste soma no total, no atingimento e pode mudar o degrau", () => {
    const r = computePayroll({ ...base, adjustments: [{ person_id: "p1", amount: 500 }] });
    const ana = person(r, "p1");
    expect(ana.channels.ajuste).toBe(500);
    expect(ana.total).toBe(11000);
    expect(ana.achievementPct).toBe(100);
    expect(ana.commissionPct).toBe(2);
    expect(ana.commissionValue).toBe(220);
    expect(ana.tiers.find((t) => t.achievementPercent === 100)!.reached).toBe(true);
  });

  it("não altera a cota de live das outras nem os totais de loja e de live", () => {
    const before = computePayroll(base);
    const r = computePayroll({ ...base, adjustments: [{ person_id: "p1", amount: 500 }] });
    expect(person(r, "p2")).toEqual(person(before, "p2"));
    expect(person(r, "p1").channels.live_perola).toBe(person(before, "p1").channels.live_perola);
    expect(r.liveByStore).toEqual(before.liveByStore);
    expect(r.liveTotalNet).toBe(before.liveTotalNet);
  });

  it("vários créditos da mesma pessoa somam; pessoa desconhecida é ignorada", () => {
    const r = computePayroll({ ...base, adjustments: [
      { person_id: "p1", amount: 153.33 }, { person_id: "p1", amount: 100 }, { person_id: "x", amount: 999 },
    ] });
    expect(person(r, "p1").channels.ajuste).toBeCloseTo(253.33, 2);
    expect(r.people).toHaveLength(2);
  });
});
