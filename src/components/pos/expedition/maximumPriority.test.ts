import { describe, expect, it } from "vitest";
import { expeditionQueueRank } from "./maximumPriority";

describe("reposições de prioridade máxima", () => {
  it("coloca a reposição antecipada acima de um SEDEX normal", () => {
    const replacement = { is_sedex: true, payment_details: { expedition_priority: "maximum" } };
    const normalSedex = { is_sedex: true, payment_details: {} };
    expect(expeditionQueueRank(replacement)).toBe(-1);
    expect(expeditionQueueRank(normalSedex)).toBe(0);
    expect(expeditionQueueRank(replacement)).toBeLessThan(expeditionQueueRank(normalSedex));
  });

  it("não trata outros marcadores como prioridade máxima", () => {
    expect(expeditionQueueRank({ payment_details: { expedition_priority: "normal" } })).toBe(3);
    expect(expeditionQueueRank({ payment_details: null })).toBe(3);
  });

  it("pedidos novos ficam antes das trocas recebidas e das que ainda não chegaram", () => {
    const order = { is_sedex: true, payment_details: {} };
    expect(expeditionQueueRank(order)).toBeLessThan(expeditionQueueRank(order, { arrived: true }));
    expect(expeditionQueueRank(order, { arrived: true })).toBeLessThan(expeditionQueueRank(order, { arrived: false }));
  });

  it("nem uma troca urgente passa na frente de um pedido novo", () => {
    const order = { is_sedex: true, payment_details: {} };
    const urgentExchange = { ...order, payment_details: { expedition_priority: "maximum" } };
    expect(expeditionQueueRank(urgentExchange, { arrived: true })).toBeGreaterThan(expeditionQueueRank(order));
  });
});
