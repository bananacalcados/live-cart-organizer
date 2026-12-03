export const PURCHASE_BAN_PUBLIC_MESSAGE = 'Não foi possível concluir este pedido. Fale com a loja.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const text = (v: unknown) => typeof v === 'string' ? v : undefined;
const uuid = (v: unknown) => typeof v === 'string' && UUID.test(v) ? v : null;

/** Whitelisted identity only: no card, secret, or arbitrary request data reaches the ban query. */
export function purchaseRequestIdentity(input: unknown) {
  const b = object(input), c = object(b.customer), p = object(b.payer), h = object(b.holder), r = object(b.registration), o = object(b.order), patch = object(b.patch);
  const id = uuid(b.orderId ?? b.order_id ?? r.order_id ?? o.id);
  const legacyCustomer = uuid(o.customer_id ?? r.customer_id);
  return {
    p_order_id: id,
    // Existing gateway endpoints accept either an order UUID or a POS sale UUID in orderId.
    p_sale_id: uuid(b.saleId ?? b.sale_id ?? b.posSaleId) ?? id,
    p_identity: {
      phone: text(b.phone ?? b.customer_phone ?? b.whatsapp ?? c.phone ?? c.whatsapp ?? p.phone ?? r.whatsapp ?? patch.customer_phone),
      cpf: text(b.cpf ?? b.customer_cpf ?? c.cpf ?? p.cpf ?? h.cpf ?? r.cpf ?? patch.customer_cpf),
      email: text(b.email ?? b.customer_email ?? c.email ?? p.email ?? h.email ?? r.email ?? patch.customer_email),
      instagram: text(b.instagram ?? b.instagram_handle ?? c.instagram_handle ?? r.instagram ?? o.instagram),
      instagram_user_id: text(b.instagram_user_id ?? b.igsid ?? c.instagram_user_id),
      legacy_id: legacyCustomer,
      unified_id: uuid(b.customer_unified_id ?? b.unifiedId ?? c.unifiedId),
      pos_customer_id: uuid(b.customer_id ?? b.customerId ?? c.id),
    },
  };
}

export function isPurchaseOperation(body: unknown, surface: 'payment' | 'point' | 'split' | 'checkout' = 'payment') {
  const action = String(object(body).action ?? '');
  if (surface === 'point') return !action || action === 'create';
  if (surface === 'split') return ['setup', 'create_pix', 'charge_card', 'confirm_vps', 'pay_pix', 'pay_card'].includes(action);
  if (surface === 'checkout') return ['create_pickup_sale', 'complete_sale', 'order_create', 'order_update', 'registration_upsert', 'update_sale'].includes(action);
  return true;
}

export function bannedPurchaseQuestion(textValue: string): boolean {
  const t = textValue.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\b(comprar|compra nova|quero comprar|catalogo|cupom|link de compra|tem para vender|voces vendem)\b/.test(t)) return true;
  if (/\b(troca|trocar|devolucao|devolver|estorno|reembolso|nota fiscal|rastreio|postagem|frete)\b/.test(t)) return false;
  return /\blink de pagamento\b/.test(t);
}