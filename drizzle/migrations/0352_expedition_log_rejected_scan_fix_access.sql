CREATE OR REPLACE FUNCTION public.expedition_log_rejected_scan(p_sale_ids uuid[], p_code text, p_timing jsonb, p_operator_name text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_sale uuid; v_store uuid;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF cardinality(p_sale_ids) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Leitura inválida'; END IF;
  v_sale := p_sale_ids[1];
  SELECT store_id INTO v_store FROM public.pos_sales WHERE id = v_sale;
  INSERT INTO public.expedition_scan_log(flow, stage, method, code_read, sale_id, store_id, operator_id, operator_name, input_kind, scan_timing, quantity)
  VALUES ('pos','conferencia','leitura', left(coalesce(p_code,''),80), v_sale, v_store, auth.uid(), p_operator_name, 'recusado_digitacao', p_timing, 0);
END $$;
REVOKE ALL ON FUNCTION public.expedition_log_rejected_scan(uuid[],text,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_log_rejected_scan(uuid[],text,jsonb,text) TO authenticated, service_role;