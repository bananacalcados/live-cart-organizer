import { describe, expect, it } from "vitest";
import {
  normalizeMpPayment, normalizePagarmeCharge, normalizeAustpayTx, normalizeAppmaxOrder, summarize, dedupePayments,
} from "../../supabase/functions/gateway-audit-lookup/rules";

const mp = (id: number, o: any = {}) => normalizeMpPayment({ id, status: "approved", live_mode: true, transaction_amount: 200, transaction_amount_refunded: 0, refunds: [], card: { last_four_digits: "1234" }, ...o }, "Conta", "id_gravado");

describe("auditoria de gateways — resumo", () => {
  it("um pagamento aprovado não é duplicidade", () => {
    const s = summarize([mp(1)], 200);
    expect(s).toMatchObject({ aprovados_total: 200, estornado_total: 0, possivel_duplicidade: false });
  });
  it("dois pagamentos aprovados para o mesmo pedido acusam duplicidade", () => {
    expect(summarize([mp(1), mp(2)], 200)).toMatchObject({ aprovados_total: 400, possivel_duplicidade: true });
  });
  it("duplicado já estornado não acusa de novo e soma o estornado", () => {
    const s = summarize([mp(1), mp(2, { status: "refunded", transaction_amount_refunded: 200, refunds: [{ id: 9, amount: 200, status: "approved" }] })], 200);
    expect(s).toMatchObject({ aprovados_total: 400, estornado_total: 200, liquido_recebido: 200, possivel_duplicidade: false });
  });
  it("o mesmo pagamento visto por dois caminhos conta uma vez", () => {
    expect(dedupePayments([mp(1), mp(1)])).toHaveLength(1);
    expect(summarize([mp(1), mp(1)], 200).possivel_duplicidade).toBe(false);
  });
  it("pagamento dividido em dois que somam o esperado não é duplicidade", () => {
    expect(summarize([mp(1, { transaction_amount: 100 }), mp(2, { transaction_amount: 110 })], 200).possivel_duplicidade).toBe(false);
  });
  it("recusado e de teste não contam como aprovado", () => {
    expect(summarize([mp(1, { status: "rejected" }), mp(2, { live_mode: false })], 200).aprovados_total).toBe(0);
  });
  it("gateways diferentes: Pagar.me em centavos e AustPay em centavos", () => {
    const pg = normalizePagarmeCharge({ id: "ch_1", status: "paid", amount: 20000, paid_amount: 20000, canceled_amount: 5000, payment_method: "credit_card", last_transaction: { card: { last_four_digits: "4321" }, installments: 3 } }, "id_gravado");
    expect(pg).toMatchObject({ valor_aprovado: 200, valor_estornado: 50, cartao_final: "4321", parcelas: 3 });
    const au = normalizeAustpayTx({ id: "t1", status: "REFUNDED", approved_amount: 20000, refunded_amount: 20000, refunds: [{ id: "r1", amount: 20000, status: "COMPLETED" }] }, "id_gravado")!;
    expect(au).toMatchObject({ valor_aprovado: 200, valor_estornado: 200 });
    expect(summarize([mp(1), pg], 200).possivel_duplicidade).toBe(true);
  });
  it("Appmax estornado parcialmente sem valor informado fica como desconhecido", () => {
    const a = normalizeAppmaxOrder("77", { data: { id: 77, status: "estornado_parcialmente", total_paid: 20000 } }, "id_gravado", "nova")!;
    expect(a.valor_estornado).toBeNull();
    expect(summarize([a], 200).estorno_com_valor_desconhecido).toBe(true);
  });
  it("só o final do cartão sai, nunca o número", () => {
    const p = normalizeMpPayment({ id: 1, status: "approved", card: { last_four_digits: "9876", first_six_digits: "411111", cardholder: { name: "X" } } }, "c", "x");
    expect(JSON.stringify(p)).not.toContain("411111");
    expect(p.cartao_final).toBe("9876");
  });
});
