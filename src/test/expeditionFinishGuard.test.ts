import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));
vi.mock("@/lib/shipmentTracking", () => ({ attachRealTracking: vi.fn(async () => undefined) }));
vi.mock("@/lib/pos/expeditionShippingCost", () => ({ saveExpeditionShippingCost: vi.fn(async () => undefined) }));

import { finishExpedition, FINISH_IN_PROGRESS_MESSAGE } from "@/lib/pos/expeditionActions";

const order = (id: string) => ({
  id, expedition_stage: "conferencia", store_id: "s1", customer_name: "Cliente",
  items: [{ id: `${id}-item`, quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0, expedition_picked_qty: 1 }],
}) as any;
const checks = (id: string) => ({ [`${id}-item`]: { scanned: true, feet_ok: true, has_defect: false } });
const shipping = { carrier: "Retirada na loja", tracking: "", trackingUrl: "", deliveryDays: "", courier: "", cost: 0 };

describe("Concluir da Expedição: trava contra chamada em dobro", () => {
  beforeEach(() => rpc.mockReset());

  it("duas chamadas simultâneas para o mesmo pedido fazem uma única chamada ao servidor", async () => {
    let release: (value: unknown) => void = () => undefined;
    rpc.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const first = finishExpedition(order("a"), checks("a"), shipping);
    await expect(finishExpedition(order("a"), checks("a"), shipping)).rejects.toThrow(FINISH_IN_PROGRESS_MESSAGE);
    release({ data: { stage: "concluido", allCompleted: true }, error: null });
    await expect(first).resolves.toEqual({ stage: "concluido", allCompleted: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("libera a trava depois de sucesso ou erro, e não segura outro pedido", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Já foi movido por outra pessoa" } });
    await expect(finishExpedition(order("a"), checks("a"), shipping)).rejects.toMatchObject({ message: "Já foi movido por outra pessoa" });
    rpc.mockResolvedValue({ data: { stage: "concluido", allCompleted: true }, error: null });
    await expect(Promise.all([finishExpedition(order("a"), checks("a"), shipping), finishExpedition(order("b"), checks("b"), shipping)])).resolves.toHaveLength(2);
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});
