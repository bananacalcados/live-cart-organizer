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
UPDATE public.pos_sale_items i SET expedition_legacy_completed_qty = i.expedition_completed_qty
FROM public.pos_sales s WHERE s.id = i.sale_id AND coalesce(i.expedition_completed_qty,0) > 0
  AND s.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia');
ALTER TABLE public.expedition_scan_log DROP CONSTRAINT IF EXISTS expedition_scan_log_method_check;
ALTER TABLE public.expedition_scan_log ADD CONSTRAINT expedition_scan_log_method_check CHECK (method IN ('etiqueta_nova','codigo_antigo','manual','vincular','desfeito','leitura','liberacao_admin','falta_estoque','falta_estoque_resolvida'));

CREATE OR REPLACE FUNCTION public._exp_norm(p text) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = public AS $$ SELECT lower(regexp_replace(btrim(coalesce(p,'')), '\s+', '', 'g')) $$;

CREATE OR REPLACE FUNCTION public._exp_item_codes(p_sku text, p_barcode text) RETURNS text[]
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

CREATE OR REPLACE FUNCTION public._exp_scan_keys(p_code text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT c) FILTER (WHERE c <> ''), '{}') FROM (
    SELECT public._exp_norm(p_code) c
    UNION ALL SELECT public._exp_norm(p.sku) FROM public.pos_products p WHERE p.barcode = btrim(p_code)
    UNION ALL SELECT public._exp_norm(v.sku) FROM public.product_variants v WHERE v.gtin = btrim(p_code)
    UNION ALL SELECT public._exp_norm(v.sku) FROM public.product_variant_codes pc JOIN public.product_variants v ON v.id = pc.variant_id WHERE upper(pc.code) = upper(public._exp_norm(p_code))
    UNION ALL SELECT public._exp_norm(v.gtin) FROM public.product_variant_codes pc JOIN public.product_variants v ON v.id = pc.variant_id WHERE upper(pc.code) = upper(public._exp_norm(p_code))
  ) x $$;

CREATE OR REPLACE FUNCTION public._exp_code_known(p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.pos_products p WHERE p.barcode = btrim(p_code) OR p.sku = btrim(p_code))
      OR EXISTS (SELECT 1 FROM public.product_variants v WHERE v.gtin = btrim(p_code) OR v.sku = btrim(p_code))
      OR EXISTS (SELECT 1 FROM public.product_variant_codes pc WHERE upper(pc.code) = upper(public._exp_norm(p_code))) $$;

CREATE OR REPLACE FUNCTION public._exp_read_name(p_code text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(
    (SELECT p.name || coalesce(' ' || nullif(p.variant,''), '') FROM public.pos_products p WHERE p.barcode = btrim(p_code) OR p.sku = btrim(p_code) LIMIT 1),
    (SELECT v.sku FROM public.product_variants v WHERE v.gtin = btrim(p_code) LIMIT 1),
    (SELECT v.sku FROM public.product_variant_codes pc JOIN public.product_variants v ON v.id = pc.variant_id WHERE upper(pc.code) = upper(public._exp_norm(p_code)) LIMIT 1)) $$;

CREATE OR REPLACE FUNCTION public._exp_item_valid_units(p_item uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(0, coalesce(sum(CASE WHEN validation IN ('ok','liberado') THEN quantity WHEN validation = 'desfeito' THEN -quantity ELSE 0 END), 0))
  FROM public.expedition_scan_log WHERE sale_item_id = p_item $$;

CREATE OR REPLACE FUNCTION public._exp_item_needed(i public.pos_sale_items) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(0, coalesce(i.quantity,0) - coalesce(i.expedition_legacy_completed_qty,0)) $$;

CREATE OR REPLACE FUNCTION public.expedition_register_scan(p_sale_ids uuid[], p_code text, p_input_kind text DEFAULT 'leitor', p_operator_name text DEFAULT NULL, p_stage text DEFAULT 'conferencia')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE keys text[]; it public.pos_sale_items; hit public.pos_sale_items; any_match boolean := false; v numeric; s public.pos_sales;
  expected text; expected_sku text; read_name text;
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
    VALUES ('pos', p_stage, 'leitura', left(p_code,255), hit.sale_id, hit.id, hit.product_name, hit.variant_name, hit.sku, hit.barcode, 1, s.store_id, p_operator_name, 'ok', p_input_kind, hit.sku, hit.product_name);
    v := public._exp_item_valid_units(hit.id);
    RETURN jsonb_build_object('status','ok','sale_item_id',hit.id,'product_name',hit.product_name,'valid',v,'needed',public._exp_item_needed(hit));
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
END $$;

CREATE OR REPLACE FUNCTION public.expedition_release_unit(p_sale_item_id uuid, p_password text, p_reason text, p_operator_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE roles text[]; it public.pos_sale_items; chk jsonb; s public.pos_sales;
BEGIN
  SELECT coalesce(array(SELECT jsonb_array_elements_text(value->'roles')), ARRAY['admin']) INTO roles FROM public.app_settings WHERE key = 'expedition_scan_release';
  roles := coalesce(roles, ARRAY['admin']);
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role::text = ANY(roles)) THEN RAISE EXCEPTION 'Só quem tem permissão de liberação pode liberar sem bipar'; END IF;
  IF length(btrim(coalesce(p_reason,''))) < 5 THEN RAISE EXCEPTION 'Informe o motivo da liberação'; END IF;
  chk := public.verify_area_password('expedicao', p_password);
  IF coalesce((chk->>'ok')::boolean, false) IS NOT TRUE THEN
    -- Sem exceção: a tentativa errada precisa ficar gravada para o bloqueio de 5 tentativas.
    RETURN jsonb_build_object('status', CASE WHEN chk ? 'locked_until' THEN 'bloqueado' ELSE 'senha_incorreta' END, 'locked_until', chk->'locked_until', 'remaining', chk->'remaining');
  END IF;
  SELECT * INTO it FROM public.pos_sale_items WHERE id = p_sale_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado'; END IF;
  IF public._exp_item_valid_units(it.id) >= public._exp_item_needed(it) THEN RETURN jsonb_build_object('status','ja_completo'); END IF;
  SELECT * INTO s FROM public.pos_sales WHERE id = it.sale_id;
  INSERT INTO public.expedition_scan_log(flow, stage, method, sale_id, sale_item_id, product_name, variant_name, sku, barcode, quantity, store_id, operator_name, validation, input_kind, release_reason, expected_sku, expected_product)
  VALUES ('pos', 'conferencia', 'liberacao_admin', it.sale_id, it.id, it.product_name, it.variant_name, it.sku, it.barcode, 1, s.store_id, p_operator_name, 'liberado', 'liberacao', left(btrim(p_reason),500), it.sku, it.product_name);
  RETURN jsonb_build_object('status','liberado','valid',public._exp_item_valid_units(it.id),'needed',public._exp_item_needed(it));
END $$;

CREATE OR REPLACE FUNCTION public.expedition_mark_stock_missing(p_sale_id uuid, p_sale_item_id uuid, p_note text DEFAULT NULL, p_operator_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE it public.pos_sale_items; s public.pos_sales;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  SELECT * INTO it FROM public.pos_sale_items WHERE id = p_sale_item_id AND sale_id = p_sale_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não pertence ao pedido'; END IF;
  UPDATE public.pos_sales SET expedition_stock_missing = true, expedition_stock_missing_at = now(),
    expedition_stock_missing_note = left(coalesce(nullif(btrim(p_note),''), it.product_name || coalesce(' ' || it.variant_name,'')), 500)
  WHERE id = p_sale_id RETURNING * INTO s;
  INSERT INTO public.expedition_scan_log(flow, stage, method, sale_id, sale_item_id, product_name, variant_name, sku, barcode, quantity, store_id, operator_name, validation, input_kind, release_reason)
  VALUES ('pos', 'conferencia', 'falta_estoque', p_sale_id, it.id, it.product_name, it.variant_name, it.sku, it.barcode, 1, s.store_id, p_operator_name, 'falta_estoque', 'botao', left(p_note,500));
  RETURN jsonb_build_object('status','travado');
END $$;

CREATE OR REPLACE FUNCTION public.expedition_clear_stock_missing(p_sale_id uuid, p_note text, p_operator_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.pos_sales;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF length(btrim(coalesce(p_note,''))) < 5 THEN RAISE EXCEPTION 'Conte o que foi combinado com a cliente'; END IF;
  PERFORM set_config('app.exp_stock_clear', '1', true);
  UPDATE public.pos_sales SET expedition_stock_missing = false, expedition_stock_missing_note = left(btrim(p_note),500)
  WHERE id = p_sale_id AND expedition_stock_missing RETURNING * INTO s;
  PERFORM set_config('app.exp_stock_clear', '', true);
  IF s.id IS NULL THEN RETURN jsonb_build_object('status','sem_trava'); END IF;
  INSERT INTO public.expedition_scan_log(flow, stage, method, sale_id, quantity, store_id, operator_name, validation, input_kind, release_reason)
  VALUES ('pos', 'conferencia', 'falta_estoque_resolvida', p_sale_id, 1, s.store_id, p_operator_name, 'falta_resolvida', 'botao', left(btrim(p_note),500));
  RETURN jsonb_build_object('status','liberado');
END $$;

CREATE OR REPLACE FUNCTION public.guard_pos_sale_item_box_scan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v numeric;
BEGIN
  IF coalesce(NEW.expedition_legacy_completed_qty,0) > coalesce(OLD.expedition_legacy_completed_qty,0) THEN
    RAISE EXCEPTION 'Quantidade antiga da expedição não pode ser aumentada' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(NEW.expedition_completed_qty,0) > coalesce(OLD.expedition_completed_qty,0) THEN
    v := public._exp_item_valid_units(NEW.id);
    IF coalesce(NEW.expedition_completed_qty,0) > coalesce(NEW.expedition_legacy_completed_qty,0) + v THEN
      RAISE EXCEPTION 'Bipe a caixa de "%": % de % unidade(s) com leitura válida', NEW.product_name, v, public._exp_item_needed(NEW) USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.guard_pos_sale_box_scan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pend text;
BEGIN
  IF OLD.expedition_stock_missing AND NOT NEW.expedition_stock_missing AND coalesce(current_setting('app.exp_stock_clear', true),'') <> '1' THEN
    RAISE EXCEPTION 'Use "Resolver falta de estoque" para destravar o pedido' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.expedition_stage = 'concluido' AND OLD.expedition_stage IS DISTINCT FROM 'concluido'
     AND OLD.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia') THEN
    IF NEW.expedition_stock_missing THEN
      RAISE EXCEPTION 'Pedido travado por falta de estoque: fale com a cliente antes de concluir' USING ERRCODE = 'P0001';
    END IF;
    SELECT string_agg(i.product_name, ', ') INTO pend FROM public.pos_sale_items i
      WHERE i.sale_id = NEW.id AND coalesce(i.quantity,0) > 0
        AND coalesce(i.expedition_legacy_completed_qty,0) + public._exp_item_valid_units(i.id) < coalesce(i.quantity,0);
    IF pend IS NOT NULL THEN
      RAISE EXCEPTION 'Falta bipar a caixa: %', pend USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.expedition_scan_pending(p_sale_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'stock_missing', EXISTS (SELECT 1 FROM public.pos_sales WHERE id = ANY(p_sale_ids) AND expedition_stock_missing),
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_name', i.product_name,
        'valid', public._exp_item_valid_units(i.id), 'needed', public._exp_item_needed(i),
        'has_real_code', cardinality(array_remove(public._exp_item_codes(i.sku, i.barcode), public._exp_norm(i.barcode))) > 0 OR public._exp_code_known(i.barcode)))
      FROM public.pos_sale_items i WHERE i.sale_id = ANY(p_sale_ids) AND coalesce(i.quantity,0) > 0 AND cardinality(p_sale_ids) <= 50
        AND public.is_team_member(auth.uid())), '[]'::jsonb)) $$;

CREATE OR REPLACE FUNCTION public.expedition_divergence_report(p_from date, p_to date, p_limit int DEFAULT 200, p_offset int DEFAULT 0)
RETURNS TABLE(dia date, expedidor text, leituras_ok bigint, divergencias bigint, liberacoes bigint, faltas_estoque bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (l.created_at AT TIME ZONE 'America/Sao_Paulo')::date, coalesce(nullif(l.operator_name,''), l.operator_id::text, '—'),
    count(*) FILTER (WHERE validation = 'ok'), count(*) FILTER (WHERE validation = 'divergencia'),
    count(*) FILTER (WHERE validation = 'liberado'), count(*) FILTER (WHERE validation = 'falta_estoque')
  FROM public.expedition_scan_log l
  WHERE public.is_team_member(auth.uid()) AND l.validation IS NOT NULL
    AND l.created_at >= (p_from::timestamp AT TIME ZONE 'America/Sao_Paulo') AND l.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
  GROUP BY 1, 2 ORDER BY 1 DESC, 4 DESC LIMIT least(greatest(coalesce(p_limit,200),1),200) OFFSET greatest(coalesce(p_offset,0),0) $$;

CREATE OR REPLACE FUNCTION public.fill_pos_sale_item_size() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_size text; v_code text;
BEGIN
  IF coalesce(trim(NEW.size),'') = '' THEN
    SELECT p.size INTO v_size FROM pos_products p
    WHERE coalesce(p.size,'') <> ''
      AND ((coalesce(NEW.sku,'') <> '' AND (p.sku = NEW.sku OR p.barcode = NEW.sku))
        OR (coalesce(NEW.barcode,'') <> '' AND p.barcode = NEW.barcode))
    LIMIT 1;
    IF v_size IS NOT NULL THEN NEW.size := v_size; END IF;
  END IF;
  IF TG_OP = 'INSERT' AND coalesce(NEW.sku,'') <> '' AND coalesce(NEW.barcode,'') !~ '^[0-9]{8,14}$' THEN
    SELECT v.gtin INTO v_code FROM product_variants v WHERE v.sku = NEW.sku AND v.gtin ~ '^[0-9]{8,14}$' LIMIT 1;
    IF v_code IS NULL THEN
      SELECT p.barcode INTO v_code FROM pos_products p WHERE (p.sku = NEW.sku OR p.barcode = NEW.sku) AND p.barcode ~ '^[0-9]{8,14}$' LIMIT 1;
    END IF;
    IF v_code IS NOT NULL THEN NEW.barcode := v_code; END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_pos_sale_item_box_scan ON public.pos_sale_items;
CREATE TRIGGER trg_guard_pos_sale_item_box_scan BEFORE UPDATE OF expedition_completed_qty, expedition_legacy_completed_qty ON public.pos_sale_items
FOR EACH ROW WHEN (coalesce(NEW.expedition_completed_qty,0) > coalesce(OLD.expedition_completed_qty,0) OR coalesce(NEW.expedition_legacy_completed_qty,0) > coalesce(OLD.expedition_legacy_completed_qty,0))
EXECUTE FUNCTION public.guard_pos_sale_item_box_scan();
DROP TRIGGER IF EXISTS trg_guard_pos_sale_box_scan ON public.pos_sales;
CREATE TRIGGER trg_guard_pos_sale_box_scan BEFORE UPDATE OF expedition_stage, expedition_stock_missing ON public.pos_sales
FOR EACH ROW WHEN ((NEW.expedition_stage = 'concluido' AND OLD.expedition_stage IS DISTINCT FROM 'concluido') OR (OLD.expedition_stock_missing AND NOT NEW.expedition_stock_missing))
EXECUTE FUNCTION public.guard_pos_sale_box_scan();

DROP POLICY IF EXISTS esl_insert ON public.expedition_scan_log;
CREATE POLICY esl_insert ON public.expedition_scan_log FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) IS NOT NULL AND (operator_id IS NULL OR operator_id = (select auth.uid())) AND validation IS NULL);

CREATE OR REPLACE FUNCTION public.pos_expedition_scan_batch(p_entries jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$ DECLARE entry jsonb; ids uuid[]; it public.pos_sale_items; v text; BEGIN
IF NOT public.is_team_member((SELECT auth.uid())) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
IF jsonb_typeof(p_entries)<>'array' OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Lote inválido'; END IF;
FOR entry IN SELECT value FROM jsonb_array_elements(p_entries) LOOP
SELECT i.* INTO it FROM public.pos_sales s JOIN public.pos_sale_items i ON i.sale_id=s.id WHERE s.id=(entry->>'sale_id')::uuid AND i.id=(entry->>'sale_item_id')::uuid FOR UPDATE OF i;
IF NOT FOUND THEN RAISE EXCEPTION 'Item não pertence ao pedido'; END IF;
IF EXISTS(SELECT 1 FROM public.expedition_scan_log WHERE id=(entry->>'id')::uuid) THEN CONTINUE; END IF;
v := CASE WHEN entry->>'method'='desfeito' THEN 'desfeito'
  WHEN NOT (public._exp_item_codes(it.sku,it.barcode) && public._exp_scan_keys(entry->>'code_read')) THEN 'divergencia'
  WHEN public._exp_item_valid_units(it.id) >= public._exp_item_needed(it) THEN 'repetido' ELSE 'ok' END;
INSERT INTO public.expedition_scan_log(id,flow,stage,method,code_read,variant_code,variant_id,sale_id,sale_item_id,product_name,variant_name,sku,barcode,quantity,store_id,validation,input_kind,expected_sku,expected_product)
SELECT (entry->>'id')::uuid,'pos','conferencia',entry->>'method',left(entry->>'code_read',255),left(entry->>'variant_code',255),(entry->>'variant_id')::uuid,s.id,it.id,it.product_name,it.variant_name,it.sku,it.barcode,1,s.store_id,v,'camera',it.sku,it.product_name
FROM public.pos_sales s WHERE s.id=it.sale_id ON CONFLICT(id) DO NOTHING;
END LOOP;
SELECT array_agg((e->>'id')::uuid) INTO ids FROM jsonb_array_elements(p_entries) e;
RETURN coalesce((SELECT jsonb_agg(id) FROM public.expedition_scan_log WHERE id=ANY(ids) AND operator_id=(SELECT auth.uid())),'[]'::jsonb);
END; $function$;

DO $do$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['public.verify_area_password(text,text)','public.change_area_password(text,text,text)'] LOOP
    EXECUTE replace(pg_get_functiondef(f::regprocedure), $q$('fiscal','folha','rh')$q$, $q$('fiscal','folha','rh','expedicao')$q$);
  END LOOP;
END $do$;

INSERT INTO public.app_settings(key, value) SELECT 'expedition_scan_release', '{"roles":["admin"]}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'expedition_scan_release');

REVOKE ALL ON FUNCTION public._exp_norm(text), public._exp_item_codes(text,text), public._exp_scan_keys(text), public._exp_code_known(text), public._exp_read_name(text),
  public._exp_item_valid_units(uuid), public._exp_item_needed(public.pos_sale_items), public.guard_pos_sale_item_box_scan(), public.guard_pos_sale_box_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._exp_norm(text), public._exp_item_codes(text,text), public._exp_scan_keys(text), public._exp_code_known(text), public._exp_read_name(text),
  public._exp_item_valid_units(uuid), public._exp_item_needed(public.pos_sale_items) TO service_role;
REVOKE ALL ON FUNCTION public.expedition_register_scan(uuid[],text,text,text,text), public.expedition_release_unit(uuid,text,text,text), public.expedition_mark_stock_missing(uuid,uuid,text,text),
  public.expedition_clear_stock_missing(uuid,text,text), public.expedition_scan_pending(uuid[]), public.expedition_divergence_report(date,date,int,int), public.pos_expedition_scan_batch(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_register_scan(uuid[],text,text,text,text), public.expedition_release_unit(uuid,text,text,text), public.expedition_mark_stock_missing(uuid,uuid,text,text),
  public.expedition_clear_stock_missing(uuid,text,text), public.expedition_scan_pending(uuid[]), public.expedition_divergence_report(date,date,int,int), public.pos_expedition_scan_batch(jsonb) TO authenticated, service_role;