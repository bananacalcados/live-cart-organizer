import { describe, expect, it } from "vitest";
import { arrivedTodo, daysSince, loadReverseStates, returnedLabel, reverseSituation, stoppedLabel } from "@/lib/pos/reverseArrival";
import { vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
import { exchangeLockFor } from "@/lib/pos/exchangeReplacementLock";

const NOW = Date.parse("2026-12-18T15:00:00-03:00");
const row = { tipo: "troca", reverse_code: "AA111111111BR", tracked: true, label_at: "2026-12-10T12:00:00-03:00", tracking_status: null as string | null, tracking_delivered_at: null as string | null };

describe("situação da reversa em palavras simples", () => {
  it("entregue: aviso de ação com a data e os dias parado", () => {
    const s = reverseSituation({ ...row, tracking_status: "entregue", tracking_delivered_at: "2026-12-15T10:00:00-03:00" }, NOW);
    expect(s).toMatchObject({ kind: "entregue", tone: "action", days: 3, short: "Entregue na loja há 3 dias" });
    expect(s.text).toBe("REVERSA ENTREGUE NA LOJA EM 15/12 — CONFERIR O PAR E FINALIZAR A TROCA");
  });
  it("devolução entregue fala em devolução", () =>
    expect(reverseSituation({ ...row, tipo: "devolucao", tracking_status: "entregue", tracking_delivered_at: "2026-12-18T09:00:00-03:00" }, NOW).text).toBe("REVERSA ENTREGUE NA LOJA EM 18/12 — CONFERIR O PAR E FINALIZAR A DEVOLUÇÃO"));
  it("cliente ainda não postou: conta os dias desde a etiqueta", () =>
    expect(reverseSituation({ ...row, tracking_status: "nao_postado" }, NOW)).toMatchObject({ kind: "nao_postou", tone: "wait", days: 8, short: "Cliente ainda não postou (etiqueta gerada há 8 dias)" }));
  it("postado ou em trânsito: a caminho da loja", () => {
    expect(reverseSituation({ ...row, tracking_status: "em_transito" }, NOW)).toMatchObject({ kind: "em_transito", tone: "wait" });
    expect(reverseSituation({ ...row, tracking_status: "postado" }, NOW).kind).toBe("em_transito");
  });
  it("sem código de reversa e código de fora dos Correios têm texto próprio", () => {
    expect(reverseSituation({ ...row, reverse_code: null, tracked: false }, NOW)).toMatchObject({ kind: "sem_codigo", short: "Sem código de reversa" });
    expect(reverseSituation({ ...row, reverse_code: "4815924141", tracked: false }, NOW).short).toBe("Código informado à mão, sem acompanhamento");
  });
  it("dias contam pelo calendário de São Paulo", () => {
    expect(daysSince("2026-12-17T23:30:00-03:00", NOW)).toBe(1);
    expect(daysSince("2026-12-18T00:10:00-03:00", NOW)).toBe(0);
    expect(daysSince(null, NOW)).toBeNull();
  });
});

describe("aviso do cartão da reposição na Expedição", () => {
  const base = { pedido_novo_id: "n", codigo_devolucao: "TD-9", modo_expedicao: "aguarda_retorno", status: "aguardando_retorno", pedido_original_id: "s", tipo: "troca", reverse_code: "AA111111111BR", tracked: true, label_at: "2026-12-10T12:00:00-03:00" };
  it("reversa entregue muda o aviso para ação, mas a reposição continua travada", () => {
    const l = exchangeLockFor({ ...base, tracking_status: "entregue", tracking_delivered_at: "2026-12-15T10:00:00-03:00" }, NOW);
    expect(l).toMatchObject({ tone: "action", reverse: "entregue", canConclude: false, canDelete: false, saleId: "s" });
    expect(l?.reason).toContain("REVERSA ENTREGUE NA LOJA EM 15/12 — CONFERIR O PAR E FINALIZAR A TROCA");
  });
  it("em trânsito e não postou continuam como espera, com o estado certo", () => {
    expect(exchangeLockFor({ ...base, tracking_status: "em_transito" }, NOW)).toMatchObject({ tone: "wait", canConclude: false });
    expect(exchangeLockFor({ ...base, tracking_status: "nao_postado" }, NOW)?.reason).toContain("CLIENTE AINDA NÃO POSTOU O PAR (ETIQUETA GERADA HÁ 8 DIAS)");
  });
  it("sem a situação da reversa o aviso é o de sempre", () =>
    expect(exchangeLockFor({ pedido_novo_id: "n", codigo_devolucao: "TD-9", modo_expedicao: "aguarda_retorno", status: "aguardando_retorno" }, NOW)).toMatchObject({ tone: "wait", reverse: null, canConclude: false }));
  it("despacho antecipado com reversa entregue não ganha trava nem aviso", () =>
    expect(exchangeLockFor({ ...base, modo_expedicao: "despacho_antecipado", tracking_status: "entregue" }, NOW)).toMatchObject({ canConclude: true, reason: null, tone: "wait" }));
});

describe("fila Chegaram e não foram finalizadas", () => {
  it("devolução sem estorno nem vale destaca FALTA ESTORNAR", () =>
    expect(arrivedTodo({ tipo: "devolucao", has_replacement: false, refund_state: "falta" })).toEqual({ steps: ["Conferir o par", "Finalizar a devolução", "Estornar a cliente"], alert: "FALTA ESTORNAR" }));
  it("devolução com estorno pedido, feito ou vale não destaca", () => {
    expect(arrivedTodo({ tipo: "devolucao", has_replacement: false, refund_state: "em_andamento" }).alert).toBeNull();
    expect(arrivedTodo({ tipo: "devolucao", has_replacement: false, refund_state: "estornado" }).steps[2]).toBe("Estorno já registrado");
    expect(arrivedTodo({ tipo: "devolucao", has_replacement: false, refund_state: "vale" }).steps[2]).toBe("Vale-troca já gerado");
  });
  it("troca: enviar a reposição quando já foi escolhida, definir quando não", () => {
    expect(arrivedTodo({ tipo: "troca", has_replacement: true, refund_state: "nao_se_aplica" }).steps).toEqual(["Conferir o par", "Finalizar a troca", "Enviar a reposição"]);
    expect(arrivedTodo({ tipo: "troca", has_replacement: false, refund_state: "nao_se_aplica" }).steps[2]).toBe("Definir a reposição");
  });
  it("par já conferido não pede a conferência de novo", () =>
    expect(arrivedTodo({ tipo: "troca", status: "recebido_conferencia", has_replacement: true, refund_state: "nao_se_aplica" }).steps).toEqual(["Finalizar a troca", "Enviar a reposição"]));
  it("mostra o que voltou e há quantos dias está parado", () => {
    expect(returnedLabel([{ nome: "Tênis Branco", tamanho: "36", sku: "x", qtd: 1 }, { nome: "Sandália", tamanho: null, sku: null, qtd: 2 }])).toBe("Tênis Branco · Tam 36 + 2× Sandália");
    expect(stoppedLabel("2026-11-18T10:00:00-03:00", NOW)).toBe("Parado há 30 dias");
    expect(stoppedLabel("2026-12-18T08:00:00-03:00", NOW)).toBe("Chegou hoje");
  });
});

describe("leitura da situação da reversa em listas grandes", () => {
  it("500 pedidos vão em blocos de 200 e nenhuma troca fica sem o aviso", async () => {
    rpc.mockReset();
    rpc.mockImplementation(async (_n: string, a: { p_replacement_sale_ids: string[] }) => ({ data: a.p_replacement_sale_ids.filter((id) => id === "s450" || id === "s3").map((id) => ({ td_id: `t-${id}`, pedido_novo_id: id })), error: null }));
    const rows = await loadReverseStates({ replacementSaleIds: Array.from({ length: 500 }, (_, i) => `s${i}`) });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc.mock.calls.map((c) => c[1].p_replacement_sale_ids.length)).toEqual([200, 200, 100]);
    expect(rows.map((r) => r.pedido_novo_id).sort()).toEqual(["s3", "s450"]);
  });
  it("falha em um bloco derruba a leitura inteira, para a tela cair na trava de sempre", async () => {
    rpc.mockReset();
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: new Error("fora do ar") });
    await expect(loadReverseStates({ replacementSaleIds: Array.from({ length: 300 }, (_, i) => `s${i}`) })).rejects.toThrow("fora do ar");
  });
});
