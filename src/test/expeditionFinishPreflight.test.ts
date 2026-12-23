import { beforeEach, describe, expect, it, vi } from "vitest";

// rpc = só a conclusão; as outras chamadas (outros pedidos da cliente, registro) têm resposta própria.
const rpc = vi.fn();
let otherOpen: any = [];
const logged = vi.fn();
const rpcRouter = (name: string, args: unknown) => {
  if (name === "expedition_customer_open_orders") return Promise.resolve(otherOpen === "erro" ? { data: null, error: { message: "falhou" } } : { data: otherOpen, error: null });
  if (name === "_expedition_log_event") { logged(args); return Promise.resolve({ data: null, error: null }); }
  return rpc(name, args);
};
let saleRows: any[] = [];
let itemRows: any[] = [];
const chain = (rows: () => any[]) => {
  const q: any = { select: () => q, eq: () => q, in: () => q, limit: () => Promise.resolve({ data: rows(), error: null }) };
  return q;
};
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => rpcRouter(name, args),
    from: (table: string) => chain(() => (table === "pos_sales" ? saleRows : itemRows)),
  },
}));
const attach = vi.fn(async (_: unknown) => undefined);
vi.mock("@/lib/shipmentTracking", () => ({ attachRealTracking: (a: unknown) => attach(a) }));
vi.mock("@/lib/pos/expeditionShippingCost", () => ({ saveExpeditionShippingCost: vi.fn(async () => undefined) }));

import { finishExpeditionGuarded, GROUP_INCOMPLETE_MESSAGE, OUTSIDE_CONFERENCE_MESSAGE, SEPARATE_SHIPMENT_ACTION } from "@/lib/pos/expeditionActions";
import { trackingCarrierMismatch } from "@/lib/logistics/trackingInput";

const item = (id: string, sale: string, extra = {}) => ({ id, sale_id: sale, quantity: 1, expedition_total_qty: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0, expedition_picked_qty: 1, ...extra });
const order = (extra = {}) => ({ id: "a", expedition_stage: "conferencia", store_id: "s1", customer_name: "Ana", expedition_group_id: null, items: [item("a1", "a")], ...extra }) as any;
const checks = { a1: { scanned: true, feet_ok: true, has_defect: false } };
const shipping = { carrier: "Correios PAC", tracking: "AA123456789BR", trackingUrl: "", deliveryDays: "", courier: "", cost: 10 };
const yes = vi.fn(async (_message: string, _action: string) => true);
const no = vi.fn(async (_message: string, _action: string) => false);

describe("Concluir da Expedição: envio inteiro, parcial só com confirmação", () => {
  beforeEach(() => { rpc.mockReset(); attach.mockClear(); yes.mockClear(); no.mockClear(); logged.mockClear(); otherOpen = []; saleRows = []; itemRows = []; });

  it("pedido sozinho e completo conclui sem perguntar nada e manda partial=false", async () => {
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }];
    rpc.mockResolvedValue({ data: { stage: "concluido", allCompleted: true, stages: { a: "concluido" } }, error: null });
    await finishExpeditionGuarded(order(), checks, shipping, yes);
    expect(yes).not.toHaveBeenCalled();
    expect(rpc.mock.calls[0][1].p_shipping.partial).toBe(false);
    expect(attach).toHaveBeenCalledWith(expect.objectContaining({ saleIds: ["a"] }));
  });

  it("envio unificado leva ao servidor todas as vendas abertas da cliente, não só a da tela", async () => {
    saleRows = [{ id: "a", expedition_stage: "conferencia", status: "paid", status_cancelamento: "ativo" }, { id: "b", expedition_stage: "aguardando", status: "paid", status_cancelamento: "ativo" }, { id: "c", expedition_stage: "conferencia", status: "cancelled", status_cancelamento: "cancelado" }];
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }, { id: "b1", quantity: 1, expedition_conference_qty: 0, expedition_waiting_qty: 1, expedition_completed_qty: 0 }];
    rpc.mockResolvedValue({ data: { stage: "aguardando", allCompleted: false, partial: true, stages: { a: "concluido", b: "aguardando" } }, error: null });
    await finishExpeditionGuarded(order({ expedition_group_id: "g" }), checks, shipping, yes);
    expect(yes).toHaveBeenCalledTimes(1);
    expect(yes.mock.calls[0][1]).toBe("Enviar parcial");
    const call = rpc.mock.calls[0][1];
    expect(call.p_orders.map((o: any) => o.id)).toEqual(["a", "b"]);
    expect(call.p_shipping.partial).toBe(true);
    // O rastreio real só vai para a venda que saiu.
    expect(attach).toHaveBeenCalledWith(expect.objectContaining({ saleIds: ["a"] }));
  });

  it("quem não confirma o envio parcial não conclui nada", async () => {
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }, { id: "a2", quantity: 1, expedition_conference_qty: 0, expedition_waiting_qty: 1, expedition_completed_qty: 0 }];
    await expect(finishExpeditionGuarded(order(), checks, shipping, no)).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("produto que não está conferido nem aguardando impede concluir", async () => {
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }, { id: "a2", quantity: 1, expedition_conference_qty: 0, expedition_waiting_qty: 0, expedition_completed_qty: 0 }];
    await expect(finishExpeditionGuarded(order(), checks, shipping, yes)).rejects.toThrow(OUTSIDE_CONFERENCE_MESSAGE);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("outro pedido da mesma cliente na conferência, fora da tela, impede concluir", async () => {
    saleRows = [{ id: "b", expedition_stage: "conferencia", status: "paid", status_cancelamento: "ativo" }];
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }, { id: "b1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }];
    await expect(finishExpeditionGuarded(order({ expedition_group_id: "g" }), checks, shipping, yes)).rejects.toThrow(GROUP_INCOMPLETE_MESSAGE);
    expect(rpc).not.toHaveBeenCalled();
  });

  const oneItem = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }];
  const others = [{ id: "bbbbbbbb-1111", created_at: "2026-12-23T15:00:00Z", stage: "preparacao", pairs: 2, same_address: true }, { id: "cccccccc-2222", created_at: "2026-12-23T16:00:00Z", stage: "novo", pairs: 1, same_address: false }];

  it("cliente com outros pedidos abertos: avisa quantos pedidos e pares, com a etapa, e só conclui se confirmar", async () => {
    itemRows = oneItem; otherOpen = others;
    await expect(finishExpeditionGuarded(order(), checks, shipping, no)).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(no.mock.calls[0][1]).toBe(SEPARATE_SHIPMENT_ACTION);
    const message = no.mock.calls[0][0];
    expect(message).toContain("mais 2 pedidos (3 pares)");
    expect(message).toContain("2 pares — Preparação — mesmo endereço");
    expect(message).toContain("1 par — Novos Pedidos — outro endereço");
    expect(logged).not.toHaveBeenCalled();
  });

  it("confirmando o envio separado conclui e registra quais pedidos ficaram de fora", async () => {
    itemRows = oneItem; otherOpen = others;
    rpc.mockResolvedValue({ data: { stage: "concluido", allCompleted: true, stages: { a: "concluido" } }, error: null });
    await finishExpeditionGuarded(order(), checks, shipping, yes);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ p_sale: "a", p_kind: "separate_shipment", p_details: expect.objectContaining({ other_sale_ids: ["bbbbbbbb-1111", "cccccccc-2222"] }) }));
  });

  it("sem outros pedidos não pergunta nem registra; se a conferência falhar, pede para olhar antes de concluir", async () => {
    itemRows = oneItem;
    rpc.mockResolvedValue({ data: { stage: "concluido", allCompleted: true, stages: { a: "concluido" } }, error: null });
    await finishExpeditionGuarded(order(), checks, shipping, yes);
    expect(yes).not.toHaveBeenCalled(); expect(logged).not.toHaveBeenCalled();
    rpc.mockClear(); otherOpen = "erro";
    await expect(finishExpeditionGuarded(order(), checks, shipping, no)).resolves.toBeNull();
    expect(no.mock.calls[0][0]).toContain("Não consegui conferir");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("código que não combina com a transportadora pede confirmação", async () => {
    itemRows = [{ id: "a1", quantity: 1, expedition_conference_qty: 1, expedition_waiting_qty: 0, expedition_completed_qty: 0 }];
    await expect(finishExpeditionGuarded(order(), checks, { ...shipping, carrier: "J&T Express" }, no)).resolves.toBeNull();
    expect(no.mock.calls[0][0]).toContain("é dos Correios");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("Aviso de código x transportadora", () => {
  it("código dos Correios em transportadora e código numérico nos Correios avisam; o resto não", () => {
    expect(trackingCarrierMismatch("AP123456789BR", "Jadlog")).toContain("é dos Correios");
    expect(trackingCarrierMismatch("888031119705220", "Correios SEDEX")).toContain("não tem o formato dos Correios");
    expect(trackingCarrierMismatch("ap123456789br", "Correios PAC")).toBeNull();
    expect(trackingCarrierMismatch("888031119705220", "J&T Express")).toBeNull();
    expect(trackingCarrierMismatch("", "Correios PAC")).toBeNull();
    expect(trackingCarrierMismatch("123", "Retirada na loja")).toBeNull();
  });
});
