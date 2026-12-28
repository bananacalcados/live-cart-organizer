import { describe, expect, it, vi } from "vitest";
import { maybeCancelRefundedOrder } from "../../supabase/functions/_shared/refund-post-actions";

/** Banco de mentira: uma venda, seus itens e o registro do que foi gravado. */
function sb(sale: any, items: any[] = [{ expedition_completed_qty: 0 }]) {
  const update = vi.fn(() => {
    const chain: any = { eq: () => chain, neq: () => chain, is: () => chain, then: (r: any) => r({ error: null }) };
    return chain;
  });
  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: () => table === "pos_sale_items"
          ? Promise.resolve({ data: items, error: null })
          : { maybeSingle: async () => ({ data: table === "orders" ? { pos_sale_id: "s1", stage: "paid" } : sale }) },
      }),
      update,
    }),
  };
  return { client, update };
}
const queued = { status: "paid", shipped_at: null, expedition_finished_at: null, expedition_stage: "aguardando", sale_type: "live" };
const refund = (over: any = {}) => ({ source: "pos_sale", source_id: "s1", refund_type: "integral", reason: "outro", cancel_order: false, ...over });
const CANCEL = { status: "cancelled", status_cancelamento: "cancelado" };

describe("estorno integral de pedido não enviado sai da Expedição sozinho", () => {
  it("cancela com qualquer motivo, sem a caixinha marcada", async () => {
    for (const reason of ["outro", "devolucao", "cancelamento_antes_envio"]) {
      const m = sb(queued);
      await maybeCancelRefundedOrder(m.client, refund({ reason }));
      expect(m.update).toHaveBeenCalledExactlyOnceWith(CANCEL);
    }
  });
  it("estorno parcial não cancela: a equipe envia o restante", async () => {
    const m = sb(queued);
    await maybeCancelRefundedOrder(m.client, refund({ refund_type: "parcial" }));
    expect(m.update).not.toHaveBeenCalled();
  });
  it("pedido já enviado ou concluído não é cancelado", async () => {
    for (const sale of [{ ...queued, shipped_at: "2026-12-20T10:00:00Z" }, { ...queued, expedition_stage: "concluido", expedition_finished_at: "2026-12-20T10:00:00Z" }]) {
      const m = sb(sale);
      await maybeCancelRefundedOrder(m.client, refund());
      expect(m.update).not.toHaveBeenCalled();
    }
  });
  it("venda de loja física não é cancelada", async () => {
    const m = sb({ ...queued, sale_type: "physical", expedition_stage: "concluido" });
    await maybeCancelRefundedOrder(m.client, refund({ reason: "devolucao" }));
    expect(m.update).not.toHaveBeenCalled();
  });
  it("pedido com par já despachado (envio parcial) não é cancelado", async () => {
    const m = sb(queued, [{ expedition_completed_qty: 1 }, { expedition_completed_qty: 0 }]);
    await maybeCancelRefundedOrder(m.client, refund());
    expect(m.update).not.toHaveBeenCalled();
  });
});
