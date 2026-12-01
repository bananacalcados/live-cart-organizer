ALTER FUNCTION public.check_exchange_eligibility(text,text,date,text) RENAME TO _check_exchange_eligibility_core;
REVOKE ALL ON FUNCTION public._check_exchange_eligibility_core(text,text,date,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._check_exchange_eligibility_core(text,text,date,text) TO service_role;
CREATE OR REPLACE FUNCTION public.check_exchange_eligibility(p_order_ref text, p_request_type text, p_customer_reported_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e jsonb;
BEGIN
  e := public._check_exchange_eligibility_core(p_order_ref, p_request_type, p_customer_reported_date, p_reason);
  RETURN e || jsonb_build_object('faixa', CASE e->>'reason'
    WHEN 'dentro_do_prazo' THEN 'normal' WHEN 'data_informada_pelo_cliente' THEN 'normal'
    WHEN 'troca_frete_cliente' THEN 'fora_prazo_frete_cliente' WHEN 'troca_frete_pago' THEN 'fora_prazo_frete_cliente'
    WHEN 'defeito_aguardando_aprovacao' THEN 'defeito_pendente_aprovacao' WHEN 'defeito_aprovado' THEN 'defeito_aprovado'
    WHEN 'fora_do_prazo_14d' THEN 'encerrado' WHEN 'fora_do_prazo' THEN 'encerrado' ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.check_exchange_eligibility(text,text,date,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_exchange_eligibility(text,text,date,text) TO authenticated, service_role;