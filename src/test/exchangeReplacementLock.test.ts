import { describe, it, expect } from "vitest";
import { exchangeLockFor } from "@/lib/pos/exchangeReplacementLock";
const base = { pedido_novo_id: "s", codigo_devolucao: "TD1", modo_expedicao: "aguarda_retorno" };
describe("trava do produto da troca na Expedição", () => {
  it("troca aguardando retorno: não exclui e não conclui", () => {
    expect(exchangeLockFor({ ...base, status: "aguardando_retorno" })).toMatchObject({ code: "TD1", canDelete: false, canConclude: false });
  });
  it("troca finalizada no PDV (aguardando envio): conclui, mas não exclui", () => {
    expect(exchangeLockFor({ ...base, status: "aguardando_envio" })).toMatchObject({ canDelete: false, canConclude: true });
  });
  it("despacho antecipado: pode concluir antes do retorno", () => {
    expect(exchangeLockFor({ ...base, modo_expedicao: "despacho_antecipado", status: "aguardando_retorno" })?.canConclude).toBe(true);
  });
  it("troca cancelada libera a exclusão", () => {
    expect(exchangeLockFor({ ...base, status: "cancelada" })).toBeNull();
  });
});

describe("motivo da trava de troca", () => {
  const b = { pedido_novo_id: "x", codigo_devolucao: "TD-1", modo_expedicao: "aguarda_retorno" };
  it("aguardando retorno diz que o par não foi recebido", () =>
    expect(exchangeLockFor({ ...b, status: "aguardando_retorno" })?.reason).toMatch(/AINDA NÃO RECEBIDO/));
  it("recebido_conferencia diz que a finalização ficou pendente", () =>
    expect(exchangeLockFor({ ...b, status: "recebido_conferencia" })?.reason).toMatch(/FINALIZAÇÃO NO PDV FICOU PENDENTE/));
  it("aguardando envio não tem motivo de trava", () =>
    expect(exchangeLockFor({ ...b, status: "aguardando_envio" })?.reason).toBeNull());
  it("recebida ou liberada para envio entra na faixa de trocas que chegaram", () => {
    expect(exchangeLockFor({ ...b, status: "recebido_conferencia" })?.arrived).toBe(true);
    expect(exchangeLockFor({ ...b, status: "aguardando_envio" })?.arrived).toBe(true);
  });
  it("reversa entregue também entra na faixa de trocas que chegaram", () => {
    expect(exchangeLockFor({ ...b, status: "aguardando_retorno", tracked: true, reverse_code: "AB123456789BR", tracking_status: "entregue" })?.arrived).toBe(true);
  });
  it("troca ainda sem entrega continua na última faixa", () => {
    expect(exchangeLockFor({ ...b, status: "aguardando_retorno" })?.arrived).toBe(false);
  });
});
