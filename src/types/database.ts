export interface DbEvent {
  id: string;
  name: string;
  description?: string;
  is_active: boolean;
  default_shipping_cost?: number;
  free_shipping_threshold?: number | null;
  installment_min_value?: number | null;
  installment_max?: number | null;
  setup_completed?: boolean;
  catalog_lead_page_id?: string;
  active_product_delay_seconds?: number;
  automation_enabled?: boolean;
  channel?: 'site' | 'pos_perola' | 'pos_centro';
  default_store_id?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbCustomer {
  id: string;
  instagram_handle: string;
  whatsapp?: string;
  phone_last4?: string | null;
  phone_last4_updated_at?: string | null;
  /** Outros números guardados da cliente na live: [{ phone, source, at }]. */
  other_phones?: any;
  /** Nome completo — identidade alternativa ao telefone (pedidos criados na live). */
  full_name?: string | null;
  is_banned: boolean;
  ban_reason?: string;
  tags?: string[];
  created_at: string;
  updated_at: string;
}

export interface DbOrderProduct {
  id: string;
  shopifyId: string;
  sku?: string;
  /** Exceção de produto sem reposição aberta pela equipe; quem e quando são carimbados pelo servidor. */
  stockException?: { confirmed: boolean; id?: string; name?: string; by?: string; at?: string };
  /** Variação/produto do ERP (gravados quando o item vem da fonte do ERP). */
  erp_variant_id?: string;
  erp_master_id?: string;
  title: string;
  variant: string;
  price: number;
  compareAtPrice?: number;
  quantity: number;
  image?: string;
  /** Preço de tabela antes das condições da live (oferta/promoção). */
  basePrice?: number;
  /** Nome da promoção da live aplicada a este item. */
  promotion?: string;
}

export type DiscountType = 'fixed' | 'percentage';

export interface DbOrder {
  id: string;
  event_id: string;
  customer_id: string;
  latest_comment_id?: string | null;
  cart_link?: string;
  checkout_token?: string;
  notes?: string;
  stage: string;
  products: DbOrderProduct[];
  has_unread_messages: boolean;
  last_customer_message_at?: string;
  last_sent_message_at?: string;
  is_paid: boolean;
  paid_at?: string;
  paid_externally?: boolean;
  /** Pedido da live finalizado pela cliente no site: conta como pago, mas não vai para o PDV/Expedição. */
  paid_on_site?: boolean;
  /** Pedido marcado como SEDEX: prioridade de embalagem/envio na Expedição. */
  is_sedex?: boolean;

  discount_type?: DiscountType;
  discount_value?: number;
  voucher_id?: string | null;
  voucher_amount?: number;
  free_shipping?: boolean;
  shipping_cost?: number;
  has_gift?: boolean;
  gift_description?: string | null;
  coupon_code?: string;
  checkout_started_at?: string;
  eligible_for_prize?: boolean;
  created_at: string;
  updated_at: string;
  // Payment gateway IDs
  pagarme_order_id?: string | null;
  mercadopago_payment_id?: string | null;
  appmax_order_id?: string | null;
  vindi_transaction_id?: string | null;
  austpay_transaction_id?: string | null;
  gateway_snapshot?: unknown;
  phone_last4?: string | null;
  pos_sale_id?: string | null;
  // Payment details
  payment_method_label?: string | null;
  installments?: number | null;
  // AI pause
  ai_paused?: boolean;
  ai_paused_at?: string | null;
  // Delivery method
  delivery_method?: string | null;
  // Unificação de pedidos (envio único p/ mesmo cliente no mesmo evento)
  merged_into_order_id?: string | null;
  merged_at?: string | null;
  merged_by?: string | null;
  // Joined data
  customer?: DbCustomer;
  /** Display-only phone from the public first step, not yet verified by WhatsApp. */
  initialPhoneUnconfirmed?: boolean;
  /** When the contact typed the phone in the public link (click time), display-only. */
  initialContactAt?: string;
}

export interface PromotionTier {
  quantity: number;
  price: number;
}

export interface EventPromotion {
  id: string;
  event_id: string;
  name: string;
  shopify_collection_handle?: string;
  shopify_product_ids?: string[];
  tiers: PromotionTier[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}
