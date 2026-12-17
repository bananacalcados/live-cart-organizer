import { describe, expect, it } from "vitest";
import { canLaunch, manifestOptions, manifestReasonError, nextSearchAllowedAt, stockSituation } from "@/lib/fiscal/sefazNotes";

describe("Notas da SEFAZ: o que cada nota permite", () => {
  it("nota já lançada ou cancelada não lança de novo; situação incerta aparece como conferir", () => {
    expect(canLaunch({ situacao_nfe: "autorizada", estoque_status: "nao_lancado" })).toBe(true);
    expect(canLaunch({ situacao_nfe: "autorizada", estoque_status: "lancado" })).toBe(false);
    expect(canLaunch({ situacao_nfe: "cancelada", estoque_status: "nao_lancado" })).toBe(false);
    expect(canLaunch({ situacao_nfe: "conferir", estoque_status: "nao_lancado" })).toBe(false);
    expect(stockSituation({ situacao_nfe: "cancelada", estoque_status: "lancado" })).toBe("cancelada");
    expect(stockSituation({ situacao_nfe: "conferir", estoque_status: "nao_lancado" })).toBe("conferir");
    expect(stockSituation({ situacao_nfe: "autorizada", estoque_status: "lancado" })).toBe("lancada");
  });
  it("quem não é admin não vê manifestação; admin nunca vê ciência nem a que já foi registrada", () => {
    expect(manifestOptions({ manifestacao_status: "pendente", situacao_nfe: "autorizada" }, false)).toEqual([]);
    expect(manifestOptions({ manifestacao_status: "pendente", situacao_nfe: "autorizada" }, true)).toEqual(["confirmacao", "desconhecimento", "nao_realizada"]);
    expect(manifestOptions({ manifestacao_status: "confirmacao", situacao_nfe: "autorizada" }, true)).toEqual(["desconhecimento", "nao_realizada"]);
  });
  it("operação não realizada exige justificativa de 15 caracteres ou mais", () => {
    expect(manifestReasonError("nao_realizada", "curta")).toMatch(/15/);
    expect(manifestReasonError("nao_realizada", "Mercadoria não foi recebida")).toBeNull();
    expect(manifestReasonError("desconhecimento", "")).toBeNull();
    expect(manifestReasonError("confirmacao", "x".repeat(256))).toMatch(/255/);
  });
  it("Buscar agora respeita o intervalo mínimo da última busca", () => {
    const now = new Date("2026-12-17T21:40:00Z");
    expect(nextSearchAllowedAt([{ next_allowed_at: "2026-12-17T21:30:00Z" }, { next_allowed_at: null }], now)).toBeNull();
    expect(nextSearchAllowedAt([{ next_allowed_at: "2026-12-17T21:45:00Z" }, { next_allowed_at: "2026-12-17T21:44:00Z" }], now)?.toISOString()).toBe("2026-12-17T21:45:00.000Z");
  });
});
