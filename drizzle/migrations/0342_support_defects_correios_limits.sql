ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS defect_window_days integer NOT NULL DEFAULT 90;
ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS correios_alert_last_at timestamptz;
UPDATE public.support_settings SET ai_max_calls_per_conversation_day = 40 WHERE coalesce(ai_max_calls_per_conversation_day,8) < 40;

DROP FUNCTION IF EXISTS public.check_exchange_eligibility(text, text, date);
CREATE OR REPLACE FUNCTION public.check_exchange_eligibility(p_order_ref text, p_request_type text, p_customer_reported_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r text := trim(coalesce(p_order_ref,''));
  v_sale uuid; v_channel text; v_join text; v_sim record; v_days int; v_deadline timestamptz;
  v_deliv timestamptz; v_track text; v_shipped timestamptz; v_reported_ok boolean; v_pickup jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_request_type NOT IN ('troca','devolucao') THEN RAISE EXCEPTION 'request_type inválido'; END IF;
  SELECT CASE WHEN p_request_type='troca' THEN exchange_window_days ELSE return_window_days END INTO v_days FROM support_settings LIMIT 1;
  v_days := coalesce(v_days, 7);
  IF lower(coalesce(p_reason,'')) IN ('defeito','defeito_avaria') THEN
    SELECT coalesce(defect_window_days, 90) INTO v_days FROM support_settings LIMIT 1; v_days := coalesce(v_days, 90);
  END IF;
  IF r ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO v_sale FROM pos_sales WHERE id = r::uuid;
    IF v_sale IS NOT NULL THEN v_join := 'pos_sales.id'; ELSE
      SELECT id INTO v_sale FROM pos_sales WHERE source_order_id = r::uuid ORDER BY created_at DESC LIMIT 1;
      IF v_sale IS NOT NULL THEN v_join := 'orders.id→pos_sales.source_order_id'; END IF;
    END IF;
  END IF;
  IF v_sale IS NULL AND r ~* '^[0-9a-f]{8}$' THEN
    SELECT sale_id INTO v_sale FROM shipment_simulations WHERE order_reference = upper(r) AND sale_id IS NOT NULL ORDER BY created_at DESC LIMIT 1;
    IF v_sale IS NOT NULL THEN v_join := 'shipment_simulations.order_reference'; END IF;
  END IF;
  IF v_sale IS NULL AND r <> '' THEN
    SELECT id INTO v_sale FROM pos_sales WHERE external_order_id = r OR tiny_order_number = r ORDER BY created_at DESC LIMIT 1;
    IF v_sale IS NOT NULL THEN v_join := 'pos_sales.external_order_id/tiny_order_number'; END IF;
  END IF;
  IF v_sale IS NULL AND r <> '' THEN
    SELECT ps.id INTO v_sale FROM orders o JOIN pos_sales ps ON ps.source_order_id = o.id
     WHERE o.shopify_order_id = r OR o.shopify_order_name IN (r, '#'||ltrim(r,'#')) ORDER BY ps.created_at DESC LIMIT 1;
    IF v_sale IS NOT NULL THEN v_join := 'orders.shopify_order→pos_sales.source_order_id'; END IF;
  END IF;
  IF v_sale IS NULL AND r <> '' THEN
    SELECT eo.freight_tracking_code INTO v_track FROM expedition_orders eo
     WHERE eo.shopify_order_id = r OR eo.shopify_order_number = ltrim(r,'#') OR eo.shopify_order_name IN (r, '#'||ltrim(r,'#'))
     ORDER BY eo.created_at DESC LIMIT 1;
    IF v_track IS NULL THEN v_track := r; END IF;
    SELECT sale_id INTO v_sale FROM shipment_simulations WHERE upper(real_tracking_code) = upper(v_track) AND sale_id IS NOT NULL ORDER BY created_at DESC LIMIT 1;
    IF v_sale IS NOT NULL THEN v_join := 'tracking_code→shipment_simulations'; END IF;
  END IF;
  IF v_sale IS NOT NULL THEN SELECT sales_channel, shipped_at INTO v_channel, v_shipped FROM pos_sales WHERE id = v_sale; END IF;
  IF v_sale IS NULL OR coalesce(v_channel,'presencial') NOT IN ('site','live','link_online','whatsapp') THEN
    RETURN jsonb_build_object('eligible','needs_human','reason','pedido_nao_encontrado_ou_fisico','delivered_at',NULL,'delivered_source',NULL,'deadline_at',NULL,'window_days',v_days,'carrier',NULL,'join_used',v_join,'sale_id',v_sale,'sales_channel',v_channel);
  END IF;
  SELECT id, delivered_at, delivered_source, real_carrier, real_tracking_code, posted_at INTO v_sim
    FROM shipment_simulations WHERE sale_id = v_sale AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;
  v_join := v_join || ' + shipment_simulations.sale_id';
  SELECT public.pickup_delivery_guard(p) INTO v_pickup FROM public.pos_sales p WHERE p.id=v_sale;
  IF coalesce((v_pickup->>'pickup')::boolean,false) AND NOT coalesce((v_pickup->>'allowed')::boolean,false) AND NOT (v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source='carrier') THEN
    RETURN jsonb_build_object('eligible','needs_human','reason','retirada_nao_confirmada:'||(v_pickup->>'reason'),'delivered_at',NULL,'delivered_source',NULL,'deadline_at',NULL,'window_days',v_days,'sale_id',v_sale);
  END IF;
  IF v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source IN ('carrier','retirada') THEN
    v_deadline := v_sim.delivered_at + make_interval(days => v_days);
    RETURN jsonb_build_object('eligible', CASE WHEN now() <= v_deadline THEN 'eligible' ELSE 'needs_human' END,
      'reason', CASE WHEN now() <= v_deadline THEN 'dentro_do_prazo' ELSE 'fora_do_prazo' END,
      'delivered_at', v_sim.delivered_at, 'delivered_source', v_sim.delivered_source, 'deadline_at', v_deadline,
      'window_days', v_days, 'carrier', v_sim.real_carrier, 'join_used', v_join, 'sale_id', v_sale);
  END IF;
  IF p_customer_reported_date IS NOT NULL THEN
    v_deliv := (p_customer_reported_date::timestamp AT TIME ZONE 'America/Sao_Paulo');
    v_deadline := v_deliv + make_interval(days => v_days);
    v_reported_ok := v_shipped IS NOT NULL AND now() > v_shipped + interval '7 days'
      AND p_customer_reported_date >= (v_shipped AT TIME ZONE 'America/Sao_Paulo')::date
      AND p_customer_reported_date <= ((v_shipped + interval '10 days') AT TIME ZONE 'America/Sao_Paulo')::date
      AND p_customer_reported_date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date
      AND now() <= v_deadline;
    RETURN jsonb_build_object('eligible',CASE WHEN v_reported_ok THEN 'eligible' ELSE 'needs_human' END,
      'reason',CASE WHEN v_reported_ok THEN 'data_informada_pelo_cliente' ELSE 'data_informada_invalida' END,
      'delivered_at',v_deliv,'delivered_source','customer_informed','deadline_at',v_deadline,
      'window_days',v_days,'carrier',v_sim.real_carrier,'join_used',v_join,'sale_id',v_sale,'shipped_at',v_shipped);
  END IF;
  RETURN jsonb_build_object('eligible','needs_human','reason','sem_data_de_entrega','delivered_at',NULL,'delivered_source',NULL,
    'deadline_at',NULL,'window_days',v_days,'carrier',v_sim.real_carrier,'join_used',v_join,'sale_id',v_sale,'shipped_at',v_shipped);
END $function$;
REVOKE ALL ON FUNCTION public.check_exchange_eligibility(text,text,date,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_exchange_eligibility(text,text,date,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.support_correios_alert_claim()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE ok boolean; n integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.support_settings SET correios_alert_last_at = now()
   WHERE correios_alert_last_at IS NULL OR correios_alert_last_at < now() - interval '2 hours' RETURNING true INTO ok;
  IF NOT coalesce(ok,false) THEN RETURN NULL; END IF;
  SELECT count(DISTINCT phone) INTO n FROM public.support_auto_suggestions
   WHERE created_at >= now() - interval '24 hours' AND reason = 'ia_escalou:correios_recusou_codigo';
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.support_correios_alert_claim() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_correios_alert_claim() TO service_role;

CREATE TABLE public.product_defect_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  source_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  customer_name text, phone text,
  product_name text, color text, size text, sku text, supplier text,
  description text, photo_url text, sale_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, source_id)
);
GRANT SELECT ON public.product_defect_reports TO authenticated;
GRANT ALL ON public.product_defect_reports TO service_role;
ALTER TABLE public.product_defect_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "equipe lê defeitos" ON public.product_defect_reports FOR SELECT TO authenticated USING (public.is_team_member(auth.uid()));
CREATE INDEX product_defect_reports_occurred_idx ON public.product_defect_reports (occurred_at DESC);

CREATE OR REPLACE FUNCTION public.product_defect_ranking(p_from timestamptz, p_to timestamptz, p_group text DEFAULT 'produto', p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS TABLE(chave text, casos bigint, ultimo timestamptz, numeracoes text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT CASE WHEN p_group = 'fornecedor' THEN coalesce(nullif(supplier,''),'Sem fornecedor')
              ELSE coalesce(nullif(product_name,''),'Produto não identificado') || coalesce(' · '||nullif(color,''),'') END,
         count(*), max(occurred_at), string_agg(DISTINCT size, ', ')
    FROM public.product_defect_reports
   WHERE occurred_at >= p_from AND occurred_at < p_to
   GROUP BY 1 ORDER BY 2 DESC, 3 DESC
   LIMIT least(greatest(coalesce(p_limit,50),1),200) OFFSET greatest(coalesce(p_offset,0),0);
$$;
REVOKE ALL ON FUNCTION public.product_defect_ranking(timestamptz,timestamptz,text,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_defect_ranking(timestamptz,timestamptz,text,integer,integer) TO authenticated, service_role;

INSERT INTO public.product_defect_reports (source, source_id, occurred_at, customer_name, phone, product_name, size, sku, supplier, description, sale_id)
SELECT 'central', er.id::text, er.created_at, er.customer_name, er.phone, er.product_name, er.product_size, er.product_sku,
       (SELECT nullif(pp.brand,'') FROM public.pos_products pp WHERE pp.sku = er.product_sku AND er.product_sku IS NOT NULL LIMIT 1),
       left(coalesce(er.customer_verbatim, er.reason_subcategory), 300), er.sale_id
  FROM public.exchange_requests er
 WHERE er.reason_category = 'defeito' AND er.created_at >= '2026-07-01' AND NOT coalesce(er.is_test,false)
ON CONFLICT DO NOTHING;
INSERT INTO public.product_defect_reports (source, source_id, occurred_at, customer_name, product_name, color, size, sku, supplier, description)
SELECT 'troca_devolucao', i.id::text, td.created_at,
       (SELECT c.name FROM public.pos_customers c WHERE c.id = td.cliente_id LIMIT 1),
       coalesce(i.produto_nome, pp.name), pp.color, coalesce(i.tamanho, pp.size), coalesce(i.sku, pp.sku), nullif(pp.brand,''),
       'Troca/devolução ' || coalesce(td.codigo_devolucao,'') || ' por defeito/avaria'
  FROM public.trocas_devolucoes td
  JOIN public.trocas_devolucoes_itens i ON i.troca_devolucao_id = td.id AND i.direcao = 'devolvido'
  LEFT JOIN public.pos_products pp ON pp.id = i.produto_id
 WHERE td.motivo = 'defeito_avaria' AND td.created_at >= '2026-07-01'
ON CONFLICT DO NOTHING;