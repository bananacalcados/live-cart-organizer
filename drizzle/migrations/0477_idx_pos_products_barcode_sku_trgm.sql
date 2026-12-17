SET LOCAL lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS idx_pos_products_barcode_trgm ON public.pos_products USING gin (barcode public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pos_products_sku_trgm ON public.pos_products USING gin (sku public.gin_trgm_ops);