-- Prazo de troca/devolução pela data do PRIMEIRO pedido da cliente (regra do dono, 21/12/2026):
-- quem pediu dentro do prazo continua dentro do prazo mesmo que a resposta saia depois.
-- A data fica em support_auto_suggestions.request_evidence (por venda) e o núcleo do prazo a usa no lugar de now().
ALTER TABLE public.support_auto_suggestions ADD COLUMN IF NOT EXISTS request_evidence jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS support_request_evidence_idx ON public.support_auto_suggestions USING gin (request_evidence) WHERE (request_evidence <> '{}'::jsonb);

-- Primeira data válida em que a cliente pediu troca/devolução: depois da entrega, não futura e com no máximo 30 dias.
CREATE OR REPLACE FUNCTION public._support_request_anchor(p_sales uuid[], p_delivered timestamptz)
 RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE g jsonb; t timestamptz; s timestamptz; keys text[];
BEGIN
  IF p_delivered IS NULL OR p_sales IS NULL OR cardinality(p_sales) = 0 THEN RETURN NULL; END IF;
  IF auth.role() = 'service_role' THEN g := nullif(current_setting('app.support_request_evidence', true), '')::jsonb; END IF;
  IF g IS NOT NULL AND (g->>'sale_id')::uuid = ANY(p_sales) THEN
    t := (g->>'at')::timestamptz;
    IF t IS NULL OR t < p_delivered OR t > now() OR now() > t + interval '30 days' THEN t := NULL; END IF;
  END IF;
  keys := ARRAY(SELECT x::text FROM unnest(p_sales) x);
  SELECT min((v.value->>'at')::timestamptz) INTO s
    FROM public.support_auto_suggestions a, jsonb_each(a.request_evidence) v
   WHERE a.request_evidence <> '{}'::jsonb AND a.request_evidence ?| keys AND v.key = ANY(keys)
     AND (v.value->>'at')::timestamptz >= p_delivered AND (v.value->>'at')::timestamptz <= now()
     AND now() <= (v.value->>'at')::timestamptz + interval '30 days';
  RETURN least(t, s);
END $function$;
REVOKE ALL ON FUNCTION public._support_request_anchor(uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._support_request_anchor(uuid[], timestamptz) TO service_role;

-- Aplica a âncora nas funções atuais sem reescrever o resto da regra; falha se o trecho esperado não existir.
DO $patch$
DECLARE d text; n text;
BEGIN
  -- Núcleo: prazo normal (7 dias) e faixa do frete pago (8º–14º) passam a comparar a data do pedido da cliente.
  SELECT pg_get_functiondef(p.oid) INTO d FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = '_check_exchange_eligibility_core';
  IF d IS NULL THEN RAISE EXCEPTION 'núcleo do prazo não encontrado'; END IF;
  IF position('v_req_at' in d) = 0 THEN
    n := replace(d, E'  v_ref_shipped timestamptz;\nBEGIN', E'  v_ref_shipped timestamptz; v_req_at timestamptz; v_now timestamptz := now();\nBEGIN');
    IF n = d THEN RAISE EXCEPTION 'núcleo: declaração não encontrada'; END IF; d := n;
    n := replace(d, E'  -- 1) Prazo normal.\n  IF now() <= v_deliv + make_interval(days => v_days) THEN',
      E'  v_req_at := public._support_request_anchor(ARRAY[v_sale], v_deliv);\n'
      || E'  IF v_req_at IS NOT NULL THEN v_now := v_req_at; v_out := v_out || jsonb_build_object(''requested_at'', v_req_at, ''deadline_basis'', ''customer_request''); END IF;\n'
      || E'  -- 1) Prazo normal.\n  IF v_now <= v_deliv + make_interval(days => v_days) THEN');
    IF n = d THEN RAISE EXCEPTION 'núcleo: prazo normal não encontrado'; END IF; d := n;
    n := replace(d, 'IF v_fee_paid AND now() <= greatest(', 'IF v_fee_paid AND v_now <= greatest(');
    IF n = d THEN RAISE EXCEPTION 'núcleo: frete pago não encontrado'; END IF; d := n;
    n := replace(d, 'IF NOT v_fee_paid AND now() <= v_deliv + make_interval(days => v_late_days) THEN', 'IF NOT v_fee_paid AND v_now <= v_deliv + make_interval(days => v_late_days) THEN');
    IF n = d THEN RAISE EXCEPTION 'núcleo: frete da cliente não encontrado'; END IF; d := n;
    EXECUTE d;
  END IF;
  -- Envio agrupado (um link por pacote): mesma regra.
  FOR d IN SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
            WHERE ns.nspname = 'public' AND p.proname IN ('_central_group_context', 'central_submit_group_atomic') LOOP
    IF position('_support_request_anchor' in d) > 0 THEN CONTINUE; END IF;
    n := replace(d, E'now()<=d.delivered_at+interval ''7 days''',
      E'coalesce(public._support_request_anchor(l.group_sale_ids,d.delivered_at),now())<=d.delivered_at+interval ''7 days''');
    IF n = d THEN RAISE EXCEPTION 'envio agrupado: prazo não encontrado'; END IF;
    EXECUTE n;
  END LOOP;
END $patch$;

-- Confere o prazo usando a data do primeiro pedido da cliente; só grava quando p_persist (envio real).
CREATE OR REPLACE FUNCTION public.support_request_eligibility(p_sale uuid, p_type text, p_reason text, p_request_at timestamptz,
  p_reported date DEFAULT NULL, p_delivery jsonb DEFAULT NULL, p_persist boolean DEFAULT false, p_suggestion uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE e jsonb; prev_r text; prev_d text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_sale IS NULL OR p_request_at IS NULL OR p_request_at > now() THEN RAISE EXCEPTION 'pedido_da_cliente_invalido'; END IF;
  prev_r := current_setting('app.support_request_evidence', true);
  prev_d := current_setting('app.support_delivery_evidence', true);
  PERFORM set_config('app.support_request_evidence', jsonb_build_object('sale_id', p_sale, 'at', p_request_at)::text, true);
  IF p_delivery IS NOT NULL AND p_delivery->>'sale_id' = p_sale::text THEN PERFORM set_config('app.support_delivery_evidence', p_delivery::text, true); END IF;
  e := public.check_exchange_eligibility(p_sale::text, p_type, p_reported, p_reason);
  PERFORM set_config('app.support_request_evidence', coalesce(prev_r, ''), true);
  PERFORM set_config('app.support_delivery_evidence', coalesce(prev_d, ''), true);
  IF p_persist AND e ? 'requested_at' AND e->>'eligible' IN ('eligible', 'paid_shipping') THEN
    IF p_suggestion IS NULL THEN RAISE EXCEPTION 'sugestao_obrigatoria'; END IF;
    UPDATE public.support_auto_suggestions
       SET request_evidence = request_evidence || jsonb_build_object(p_sale::text, jsonb_build_object('at', e->'requested_at', 'saved_at', now()))
     WHERE id = p_suggestion AND NOT (request_evidence ? p_sale::text);
  END IF;
  RETURN e;
END $function$;
REVOKE ALL ON FUNCTION public.support_request_eligibility(uuid, text, text, timestamptz, date, jsonb, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_eligibility(uuid, text, text, timestamptz, date, jsonb, boolean, uuid) TO service_role;

-- Mensagens recebidas da cliente em um período, em todas as instâncias do mesmo telefone (últimos 8 dígitos), das mais antigas para as novas.
CREATE OR REPLACE FUNCTION public.support_customer_messages_window(p_phone text, p_from timestamptz, p_to timestamptz)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE k text; r jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  k := right(regexp_replace(p_phone, '\D', '', 'g'), 8);
  IF length(k) <> 8 OR p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN RETURN '[]'::jsonb; END IF;
  WITH contacts AS (
    SELECT c.phone, c.whatsapp_number_id FROM public.whatsapp_conversations c
     WHERE NOT c.is_group AND c.channel = 'whatsapp' AND c.phone LIKE '%' || k ORDER BY c.last_message_at DESC LIMIT 30),
  found AS (
    SELECT m.* FROM contacts c CROSS JOIN LATERAL (
      SELECT x.message, x.created_at FROM public.whatsapp_messages x
       WHERE x.phone = c.phone AND x.whatsapp_number_id IS NOT DISTINCT FROM c.whatsapp_number_id AND x.direction = 'incoming'
         AND x.created_at >= p_from AND x.created_at <= p_to ORDER BY x.created_at LIMIT 80) m
    UNION ALL
    SELECT m.* FROM contacts c CROSS JOIN LATERAL (
      SELECT x.message, x.created_at FROM public.whatsapp_messages_archive x
       WHERE x.phone = c.phone AND x.whatsapp_number_id IS NOT DISTINCT FROM c.whatsapp_number_id AND x.direction = 'incoming'
         AND x.created_at >= p_from AND x.created_at <= p_to ORDER BY x.created_at LIMIT 80) m),
  bounded AS (SELECT DISTINCT message, created_at FROM found WHERE message IS NOT NULL ORDER BY created_at LIMIT 200)
  SELECT coalesce(jsonb_agg(jsonb_build_object('text', message, 'at', created_at) ORDER BY created_at), '[]'::jsonb) INTO r FROM bounded;
  RETURN r;
END $function$;
REVOKE ALL ON FUNCTION public.support_customer_messages_window(text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_customer_messages_window(text, timestamptz, timestamptz) TO service_role;
