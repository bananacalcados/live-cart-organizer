-- Leituras gravadas sem validação (telas antigas em cache, bipes do celular) passam a ser
-- validadas no próprio banco pela variante/SKU: código da etiqueta nova, EAN ou código antigo.
CREATE OR REPLACE FUNCTION public.expedition_scan_log_fill_validation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE it public.pos_sale_items;
BEGIN
  IF NEW.validation IS NOT NULL OR NEW.sale_item_id IS NULL OR nullif(btrim(coalesce(NEW.code_read,'')),'') IS NULL
     OR NEW.method NOT IN ('etiqueta_nova','codigo_antigo','leitura') THEN RETURN NEW; END IF;
  SELECT * INTO it FROM public.pos_sale_items WHERE id = NEW.sale_item_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  NEW.input_kind := coalesce(NEW.input_kind, 'tela_antiga');
  NEW.expected_sku := coalesce(NEW.expected_sku, it.sku);
  NEW.expected_product := coalesce(NEW.expected_product, it.product_name);
  NEW.validation := CASE
    WHEN NOT (public._exp_item_codes(it.sku, it.barcode) && public._exp_scan_keys(NEW.code_read)) THEN 'divergencia'
    WHEN public._exp_item_valid_units(it.id) >= public._exp_item_needed(it) THEN 'repetido'
    ELSE 'ok' END;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.expedition_scan_log_fill_validation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_expedition_scan_log_fill_validation ON public.expedition_scan_log;
CREATE TRIGGER trg_expedition_scan_log_fill_validation BEFORE INSERT ON public.expedition_scan_log
  FOR EACH ROW WHEN (NEW.validation IS NULL) EXECUTE FUNCTION public.expedition_scan_log_fill_validation();
