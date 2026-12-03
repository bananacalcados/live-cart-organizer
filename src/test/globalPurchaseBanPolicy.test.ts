import { describe, expect, it } from 'vitest';
import { bannedPurchaseQuestion, isPurchaseOperation, purchaseRequestIdentity, PURCHASE_BAN_PUBLIC_MESSAGE } from '../../supabase/functions/_shared/purchase-ban-policy';

describe('banimento global — início de compra', () => {
  const sale = 'dd7dfc01-4f08-40f7-bb3f-2c7aa3880c21';
  it('resolve sale UUID recebido como orderId pelos gateways', () => {
    expect(purchaseRequestIdentity({ orderId: sale }).p_sale_id).toBe(sale);
    expect(purchaseRequestIdentity({ orderId: sale }).p_order_id).toBe(sale);
  });
  it('consulta CPF/telefone/@ sem enviar cartão ou segredo', () => {
    const args = purchaseRequestIdentity({ customer: { cpf: '12345678901', phone: '5533999991234', instagram_handle: 'pessoa_teste' }, card: { cvv: '123' }, token: 'segredo' });
    expect(args.p_identity.cpf).toBe('12345678901'); expect(args.p_identity.phone).toBe('5533999991234');
    expect(JSON.stringify(args)).not.toContain('cvv'); expect(JSON.stringify(args)).not.toContain('segredo');
  });
  it('não bloqueia consulta e cancelamento de cobrança Point existente', () => {
    expect(isPurchaseOperation({ action: 'status' }, 'point')).toBe(false);
    expect(isPurchaseOperation({ action: 'cancel' }, 'point')).toBe(false);
    expect(isPurchaseOperation({ action: 'create' }, 'point')).toBe(true);
  });
  it('não bloqueia conciliação nem consulta de pagamento dividido', () => {
    expect(isPurchaseOperation({ action: 'get' }, 'split')).toBe(false);
    expect(isPurchaseOperation({ action: 'check' }, 'split')).toBe(false);
    expect(isPurchaseOperation({ action: 'pay_pix' }, 'split')).toBe(true);
    expect(isPurchaseOperation({ action: 'pay_card' }, 'split')).toBe(true);
  });
  it('pedido de compra vai para a equipe, mas pós-venda continua', () => {
    expect(bannedPurchaseQuestion('Quero comprar outro tênis')).toBe(true);
    expect(bannedPurchaseQuestion('Me manda o catálogo')).toBe(true);
    expect(bannedPurchaseQuestion('Quero trocar o meu tênis')).toBe(false);
    expect(bannedPurchaseQuestion('Quando recebo o reembolso?')).toBe(false);
  });
  it('mensagem pública não expõe o banimento', () => {
    expect(PURCHASE_BAN_PUBLIC_MESSAGE).toBe('Não foi possível concluir este pedido. Fale com a loja.');
    expect(PURCHASE_BAN_PUBLIC_MESSAGE).not.toMatch(/banid|fraude|motivo/i);
  });
  it('cadastro aninhado verifica pedido e cliente legado, sem confundir o cadastro PDV', () => {
    const args = purchaseRequestIdentity({ registration: { order_id: sale, customer_id: sale, whatsapp: '5533999991234' } });
    expect(args.p_order_id).toBe(sale);
    expect(args.p_identity.legacy_id).toBe(sale);
    expect(args.p_identity.pos_customer_id).toBeNull();
  });
  it('pedido misto de compra e pós-venda não contorna a supressão comercial', () => {
    expect(bannedPurchaseQuestion('Quero comprar outro tênis e saber do reembolso')).toBe(true);
    expect(bannedPurchaseQuestion('Link de pagamento do frete da troca')).toBe(false);
  });
});