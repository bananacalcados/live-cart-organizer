ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS validation text;
ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS input_kind text;
ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS expected_sku text;
ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS expected_product text;
ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS release_reason text;
ALTER TABLE public.expedition_scan_log ADD CONSTRAINT expedition_scan_log_validation_chk CHECK (validation IS NULL OR validation IN ('ok','divergencia','repetido','liberado','desfeito','falta_estoque','falta_resolvida'));
CREATE INDEX IF NOT EXISTS expedition_scan_log_item_valid_idx ON public.expedition_scan_log (sale_item_id) WHERE validation IS NOT NULL;
CREATE INDEX IF NOT EXISTS expedition_scan_log_validation_day_idx ON public.expedition_scan_log (created_at DESC) WHERE validation IS NOT NULL;
ALTER TABLE public.pos_sale_items ADD COLUMN IF NOT EXISTS expedition_legacy_completed_qty numeric NOT NULL DEFAULT 0;
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS expedition_stock_missing boolean NOT NULL DEFAULT false;
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS expedition_stock_missing_at timestamptz;
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS expedition_stock_missing_note text;
-- Unidades já concluídas antes da regra (pedidos ainda abertos) não exigem leitura retroativa.
UPDATE public.pos_sale_items i SET expedition_legacy_completed_qty = i.expedition_completed_qty
FROM public.pos_sales s WHERE s.id = i.sale_id AND coalesce(i.expedition_completed_qty,0) > 0
  AND s.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia');
ALTER TABLE public.expedition_scan_log DROP CONSTRAINT IF EXISTS expedition_scan_log_method_check;
ALTER TABLE public.expedition_scan_log ADD CONSTRAINT expedition_scan_log_method_check CHECK (method IN ('etiqueta_nova','codigo_antigo','manual','vincular','desfeito','leitura','liberacao_admin','falta_estoque','falta_estoque_resolvida'));
