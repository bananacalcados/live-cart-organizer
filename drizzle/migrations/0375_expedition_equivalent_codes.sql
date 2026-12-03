CREATE OR REPLACE FUNCTION public._exp_attr_norm(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT lower(regexp_replace(btrim(translate(coalesce(p,''),
    'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
    'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn')), '\s+', ' ', 'g')) $$;

-- Códigos idênticos (regra anterior, sem mudança).
CREATE OR REPLACE FUNCTION public._exp_item_exact_codes(p_sku text, p_barcode text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT c) FILTER (WHERE c <> ''), '{}') FROM (
    SELECT public._exp_norm(p_sku) c
    UNION ALL SELECT public._exp_norm(p_barcode)
    UNION ALL SELECT public._exp_norm(p.barcode) FROM public.pos_products p WHERE nullif(btrim(p_sku),'') IS NOT NULL AND (p.sku = btrim(p_sku) OR p.barcode = btrim(p_sku))
    UNION ALL SELECT public._exp_norm(p.sku) FROM public.pos_products p WHERE nullif(btrim(p_sku),'') IS NOT NULL AND (p.sku = btrim(p_sku) OR p.barcode = btrim(p_sku))
    UNION ALL SELECT public._exp_norm(p.sku) FROM public.pos_products p WHERE btrim(coalesce(p_barcode,'')) ~ '^[0-9]{8,14}$' AND p.barcode = btrim(p_barcode)
    UNION ALL SELECT public._exp_norm(v.gtin) FROM public.product_variants v WHERE nullif(btrim(p_sku),'') IS NOT NULL AND (v.sku = btrim(p_sku) OR v.gtin = btrim(p_sku))
    UNION ALL SELECT public._exp_norm(v.sku) FROM public.product_variants v WHERE nullif(btrim(p_sku),'') IS NOT NULL AND (v.sku = btrim(p_sku) OR v.gtin = btrim(p_sku))
    UNION ALL SELECT public._exp_norm(pc.code) FROM public.product_variant_codes pc JOIN public.product_variants v ON v.id = pc.variant_id
      WHERE nullif(btrim(p_sku),'') IS NOT NULL AND (v.sku = btrim(p_sku) OR v.gtin = btrim(p_sku))
  ) x $$;

-- Códigos de cadastros equivalentes: mesmo parent_sku + mesma cor + mesmo tamanho (normalizados). Nunca só parent_sku.
CREATE OR REPLACE FUNCTION public._exp_item_equiv_codes(p_sku text, p_barcode text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH src AS (
    SELECT DISTINCT btrim(p.parent_sku) ps, public._exp_attr_norm(p.color) co, public._exp_attr_norm(p.size) sz
    FROM public.pos_products p
    WHERE (nullif(btrim(p_sku),'') IS NOT NULL AND (p.sku = btrim(p_sku) OR p.barcode = btrim(p_sku)))
       OR (nullif(btrim(p_barcode),'') IS NOT NULL AND (p.barcode = btrim(p_barcode) OR p.sku = btrim(p_barcode)))
  ), src_ok AS (
    SELECT * FROM src WHERE ps <> '' AND co <> '' AND sz <> ''
  ), eq AS (
    SELECT p.sku, p.barcode FROM public.pos_products p JOIN src_ok s ON btrim(p.parent_sku) = s.ps
    WHERE p.parent_sku = s.ps AND public._exp_attr_norm(p.color) = s.co AND public._exp_attr_norm(p.size) = s.sz
  ), vars AS (
    SELECT DISTINCT v.id, v.sku, v.gtin FROM public.product_variants v JOIN eq ON
      (nullif(eq.barcode,'') IS NOT NULL AND (v.gtin = eq.barcode OR v.sku = eq.barcode)) OR (nullif(eq.sku,'') IS NOT NULL AND (v.sku = eq.sku OR v.gtin = eq.sku))
  )
  SELECT coalesce(array_agg(DISTINCT c) FILTER (WHERE c <> ''), '{}') FROM (
    SELECT public._exp_norm(sku) c FROM eq
    UNION ALL SELECT public._exp_norm(barcode) FROM eq
    UNION ALL SELECT public._exp_norm(sku) FROM vars
    UNION ALL SELECT public._exp_norm(gtin) FROM vars
    UNION ALL SELECT public._exp_norm(pc.code) FROM public.product_variant_codes pc JOIN vars ON vars.id = pc.variant_id
  ) x $$;

CREATE OR REPLACE FUNCTION public._exp_item_codes(p_sku text, p_barcode text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ARRAY(SELECT DISTINCT unnest(public._exp_item_exact_codes(p_sku, p_barcode) || public._exp_item_equiv_codes(p_sku, p_barcode))) $$;

ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS matched_equivalent boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.expedition_scan_log.matched_equivalent IS 'Leitura aceita por cadastro equivalente (mesmo parent_sku/cor/tamanho), não por código idêntico.';

CREATE OR REPLACE FUNCTION public.expedition_scan_log_mark_equivalent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE it public.pos_sale_items;
BEGIN
  IF NEW.validation = 'ok' AND NEW.sale_item_id IS NOT NULL AND nullif(btrim(coalesce(NEW.code_read,'')),'') IS NOT NULL THEN
    SELECT * INTO it FROM public.pos_sale_items WHERE id = NEW.sale_item_id;
    IF FOUND AND NOT (public._exp_item_exact_codes(it.sku, it.barcode) && public._exp_scan_keys(NEW.code_read)) THEN
      NEW.matched_equivalent := true;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zz_expedition_scan_log_mark_equivalent ON public.expedition_scan_log;
CREATE TRIGGER zz_expedition_scan_log_mark_equivalent BEFORE INSERT ON public.expedition_scan_log
  FOR EACH ROW EXECUTE FUNCTION public.expedition_scan_log_mark_equivalent();

CREATE OR REPLACE FUNCTION public.expedition_register_scan(p_sale_ids uuid[], p_code text, p_input_kind text DEFAULT 'leitor'::text, p_operator_name text DEFAULT NULL::text, p_stage text DEFAULT 'conferencia'::text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE keys text[]; it public.pos_sale_items; hit public.pos_sale_items; any_match boolean := false; v numeric; s public.pos_sales;
  expected text; expected_sku text; read_name text; eqv boolean;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF p_input_kind NOT IN ('leitor','camera') THEN RAISE EXCEPTION 'Só vale leitura do leitor ou da câmera'; END IF;
  IF cardinality(p_sale_ids) NOT BETWEEN 1 AND 50 OR nullif(btrim(p_code),'') IS NULL THEN RAISE EXCEPTION 'Leitura inválida'; END IF;
  SELECT * INTO s FROM public.pos_sales WHERE id = p_sale_ids[1];
  keys := public._exp_scan_keys(p_code);
  FOR it IN SELECT * FROM public.pos_sale_items WHERE sale_id = ANY(p_sale_ids) AND coalesce(quantity,0) > 0 ORDER BY created_at, id FOR UPDATE LOOP
    IF public._exp_item_codes(it.sku, it.barcode) && keys THEN
      any_match := true;
      IF public._exp_item_valid_units(it.id) < public._exp_item_needed(it) THEN hit := it; EXIT; END IF;
    END IF;
  END LOOP;
  IF hit.id IS NOT NULL THEN
    INSERT INTO public.expedition_scan_log(flow, stage, method, code_read, sale_id, sale_item_id, product_name, variant_name, sku, barcode, quantity, store_id, operator_name, validation, input_kind, expected_sku, expected_product)
    VALUES ('pos', p_stage, 'leitura', left(p_code,255), hit.sale_id, hit.id, hit.product_name, hit.variant_name, hit.sku, hit.barcode, 1, s.store_id, p_operator_name, 'ok', p_input_kind, hit.sku, hit.product_name)
    RETURNING matched_equivalent INTO eqv;
    v := public._exp_item_valid_units(hit.id);
    RETURN jsonb_build_object('status','ok','sale_item_id',hit.id,'product_name',hit.product_name,'valid',v,'needed',public._exp_item_needed(hit),'equivalent',coalesce(eqv,false));
  END IF;
  IF any_match THEN
    INSERT INTO public.expedition_scan_log(flow, stage, method, code_read, sale_id, quantity, store_id, operator_name, validation, input_kind)
    VALUES ('pos', p_stage, 'leitura', left(p_code,255), p_sale_ids[1], 1, s.store_id, p_operator_name, 'repetido', p_input_kind);
    RETURN jsonb_build_object('status','repetido');
  END IF;
  SELECT string_agg(i.product_name || coalesce(' ' || i.variant_name, ''), ' / '), string_agg(coalesce(i.sku, i.barcode, '?'), ' / ')
    INTO expected, expected_sku FROM public.pos_sale_items i WHERE i.sale_id = ANY(p_sale_ids) AND coalesce(i.quantity,0) > 0
      AND public._exp_item_valid_units(i.id) < public._exp_item_needed(i);
  read_name := public._exp_read_name(p_code);
  INSERT INTO public.expedition_scan_log(flow, stage, method, code_read, sale_id, product_name, quantity, store_id, operator_name, validation, input_kind, expected_sku, expected_product)
  VALUES ('pos', p_stage, 'leitura', left(p_code,255), p_sale_ids[1], read_name, 1, s.store_id, p_operator_name, 'divergencia', p_input_kind, left(expected_sku,500), left(expected,1000));
  RETURN jsonb_build_object('status', CASE WHEN public._exp_code_known(p_code) THEN 'divergencia' ELSE 'desconhecido' END, 'read_name', read_name, 'expected', expected);
END $function$;

REVOKE ALL ON FUNCTION public._exp_attr_norm(text), public._exp_item_exact_codes(text,text), public._exp_item_equiv_codes(text,text), public._exp_item_codes(text,text), public.expedition_scan_log_mark_equivalent() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._exp_attr_norm(text), public._exp_item_exact_codes(text,text), public._exp_item_equiv_codes(text,text), public._exp_item_codes(text,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.expedition_register_scan(uuid[], text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_register_scan(uuid[], text, text, text, text) TO authenticated, service_role;