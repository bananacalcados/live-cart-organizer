import { describe, expect, it } from "vitest";
import { cbSearchFilter, deadlineInfo, situationText } from "@/lib/chargebacks";

describe("Aba Chargeback: textos e filtros", () => {
  const base = { documentation_status: null, mp_case_id: null, mp_status: null, amount: 359.99, dispute_status: null };
  it("situação em português simples", () => {
    expect(situationText({ ...base, situation: "ganho" })).toMatch(/^Ganhamos — R\$\s359,99 devolvido$/);
    expect(situationText({ ...base, situation: "perdido" })).toBe("Perdemos — valor descontado");
    expect(situationText({ ...base, situation: "enviada" })).toBe("Em análise no Mercado Pago");
    expect(situationText({ ...base, situation: "acao", documentation_status: "pending", mp_case_id: "1" })).toBe("Aguardando documentos");
    expect(situationText({ ...base, situation: "acao" })).toBe("Em andamento — falta informar o nº do caso");
    expect(situationText({ ...base, situation: "acao", dispute_status: "sending" })).toBe("Envio em andamento — conferir");
    expect(situationText({ ...base, situation: "manual" })).toContain("Lançado à mão");
  });
  it("prazo da documentação destaca quando falta pouco", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    expect(deadlineInfo(null, now)).toBeNull();
    expect(deadlineInfo("2026-12-16T12:00:00Z", now)?.tone).toBe("late");
    expect(deadlineInfo("2026-12-17T20:00:00Z", now)).toMatchObject({ tone: "urgent" });
    expect(deadlineInfo("2026-12-19T13:00:00Z", now)).toMatchObject({ tone: "soon" });
    expect(deadlineInfo("2026-12-19T13:00:00Z", now)?.label).toContain("Faltam 2 dias");
    expect(deadlineInfo("2026-12-27T12:00:00Z", now)?.tone).toBe("ok");
  });
  it("busca no servidor por nome, telefone, CPF, pedido, caso e pagamento, sem aceitar caracteres de filtro", () => {
    expect(cbSearchFilter("a")).toBeNull();
    expect(cbSearchFilter("Nilza")).toBe("customer_name.ilike.%Nilza%,source_order_name.ilike.%Nilza%");
    expect(cbSearchFilter("(21) 96833-3875")).toContain("customer_phone.ilike.%21968333875%");
    expect(cbSearchFilter("592.806.547-72")).toContain("cpf_digits.ilike.%59280654772%");
    expect(cbSearchFilter("188585426679")).toContain("mp_payment_id.eq.188585426679");
    expect(cbSearchFilter("x),id.neq.0,(y")).not.toMatch(/[()]/);
  });
});
