-- Fase 2: índices para consultas reais (pg_stat_statements de 15-17/12) que faziam leitura completa. Só tabelas < 50 MB.
SET LOCAL lock_timeout = '800ms';

-- lp_leads: "ORDER BY created_at DESC LIMIT/OFFSET" (Marketing > Leads, Disparo em massa) e "ORDER BY created_at, id" (atribuição).
CREATE INDEX IF NOT EXISTS idx_lp_leads_created_at_id ON public.lp_leads (created_at, id);
-- lp_leads: "phone = $1 AND campaign_tag LIKE $2" e "campaign_tag = $1 AND phone = $2" (webhooks e captura de lead).
CREATE INDEX IF NOT EXISTS idx_lp_leads_phone ON public.lp_leads (phone) WHERE phone IS NOT NULL;

-- orders: "is_paid = true AND paid_at >= $2 ORDER BY paid_at DESC".
CREATE INDEX IF NOT EXISTS idx_orders_paid_at_paid ON public.orders (paid_at DESC) WHERE is_paid;
-- orders: "is_paid = false AND created_at >= $3 [AND stage = ANY / mercadopago_payment_id IS NOT NULL]".
CREATE INDEX IF NOT EXISTS idx_orders_created_at_unpaid ON public.orders (created_at) WHERE is_paid = false;
-- orders: "pos_sale_id = $1" / "pos_sale_id = ANY($1)" (o índice existente só cobre pedidos com pagamento Mercado Pago).
CREATE INDEX IF NOT EXISTS idx_orders_pos_sale_id ON public.orders (pos_sale_id) WHERE pos_sale_id IS NOT NULL;
-- orders: "appmax_order_id = $1" (webhook Appmax).
CREATE INDEX IF NOT EXISTS idx_orders_appmax_order_id ON public.orders (appmax_order_id) WHERE appmax_order_id IS NOT NULL;

-- event_leads: "phone LIKE '%<8 dígitos>'" (resumo do lead no chat).
CREATE INDEX IF NOT EXISTS idx_event_leads_phone_trgm ON public.event_leads USING gin (phone public.gin_trgm_ops);

-- zoppy_customers: "source = $1 ORDER BY zoppy_id LIMIT/OFFSET" (sync-pos-shopify-to-rfm).
CREATE INDEX IF NOT EXISTS idx_zoppy_customers_source_zoppy_id ON public.zoppy_customers (source, zoppy_id);

-- internal_cashback: funções que comparam right(regexp_replace(customer_phone,'\D','','g'),8) sem COALESCE
-- (available_cashbacks_for_phone, available_cashbacks_for_order, compute_live_order_conditions); o índice existente usa COALESCE e não casa.
CREATE INDEX IF NOT EXISTS idx_internal_cashback_suffix8_raw_active ON public.internal_cashback (right(regexp_replace(customer_phone, '\D', '', 'g'), 8)) WHERE is_used = false;

ANALYZE public.lp_leads; ANALYZE public.orders; ANALYZE public.event_leads; ANALYZE public.zoppy_customers; ANALYZE public.internal_cashback;