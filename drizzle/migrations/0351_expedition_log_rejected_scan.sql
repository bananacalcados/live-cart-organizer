ALTER TABLE public.expedition_scan_log ADD COLUMN IF NOT EXISTS scan_timing jsonb;
CREATE OR REPLACE FUNCTION public.expedition_log_rejected_scan(p_sale_ids uuid[], p_code text, p_timing jsonb, p_operator_name text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_sale uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Faça login'; END IF;
  v_sale := p_sale_ids[1];
  IF v_sale IS NULL OR NOT public.can_access_pos_sale(v_sale) THEN RAISE EXCEPTION 'Sem acesso a esta venda'; END IF;
  INSERT INTO public.expedition_scan_log(flow, stage, method, code_read, sale_id, operator_id, operator_name, input_kind, scan_timing, quantity)
  VALUES ('pos','conferencia','leitura', left(coalesce(p_code,''),80), v_sale, auth.uid(), p_operator_name, 'recusado_digitacao', p_timing, 0);
END $$;
REVOKE ALL ON FUNCTION public.expedition_log_rejected_scan(uuid[],text,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_log_rejected_scan(uuid[],text,jsonb,text) TO authenticated, service_role;