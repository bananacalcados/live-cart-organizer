ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS late_exchange_fee numeric NOT NULL DEFAULT 30;
ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS late_exchange_max_days integer NOT NULL DEFAULT 14;
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'registrado';
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS photo_path text;
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS reviewed_by uuid;
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
UPDATE public.product_defect_reports SET status = 'historico' WHERE source <> 'suporte_ia' AND status = 'registrado';
ALTER TABLE public.product_defect_reports ADD CONSTRAINT product_defect_reports_status_chk CHECK (status IN ('historico','registrado','aguardando_aprovacao','aprovado','recusado'));
CREATE INDEX IF NOT EXISTS product_defect_reports_sale_approved_idx ON public.product_defect_reports (sale_id) WHERE status = 'aprovado';
CREATE INDEX IF NOT EXISTS product_defect_reports_pending_idx ON public.product_defect_reports (occurred_at DESC) WHERE status = 'aguardando_aprovacao';
CREATE TABLE public.exchange_late_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL,
  fee_sale_id uuid NOT NULL UNIQUE,
  amount numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.exchange_late_fees TO authenticated;
GRANT ALL ON public.exchange_late_fees TO service_role;
ALTER TABLE public.exchange_late_fees ENABLE ROW LEVEL SECURITY;
CREATE POLICY "equipe lê frete de troca fora do prazo" ON public.exchange_late_fees FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));
CREATE INDEX exchange_late_fees_sale_idx ON public.exchange_late_fees (sale_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.check_exchange_eligibility(p_order_ref text, p_request_type text, p_customer_reported_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r text := trim(coalesce(p_order_ref,''));
  v_sale uuid; v_channel text; v_join text; v_sim record; v_days int; v_deadline timestamptz;
  v_deliv timestamptz; v_src text; v_track text; v_shipped timestamptz; v_pickup jsonb;
  v_defect_days int; v_late_days int; v_fee numeric; v_approved boolean := false; v_fee_paid boolean := false;
  v_defect boolean := lower(coalesce(p_reason,'')) IN ('defeito','defeito_avaria'); v_out jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_request_type NOT IN ('troca','devolucao') THEN RAISE EXCEPTION 'request_type inválido'; END IF;
  SELECT CASE WHEN p_request_type='troca' THEN exchange_window_days ELSE return_window_days END,
         coalesce(defect_window_days,90), coalesce(late_exchange_max_days,14), coalesce(late_exchange_fee,30)
    INTO v_days, v_defect_days, v_late_days, v_fee FROM support_settings LIMIT 1;
  v_days := coalesce(v_days, 7); v_defect_days := coalesce(v_defect_days,90); v_late_days := coalesce(v_late_days,14); v_fee := coalesce(v_fee,30);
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
    v_deliv := v_sim.delivered_at; v_src := v_sim.delivered_source;
  ELSIF p_customer_reported_date IS NOT NULL THEN
    v_deliv := (p_customer_reported_date::timestamp AT TIME ZONE 'America/Sao_Paulo');
    IF NOT (v_shipped IS NOT NULL AND now() > v_shipped + interval '7 days'
      AND p_customer_reported_date >= (v_shipped AT TIME ZONE 'America/Sao_Paulo')::date
      AND p_customer_reported_date <= ((v_shipped + interval '10 days') AT TIME ZONE 'America/Sao_Paulo')::date
      AND p_customer_reported_date <= (now() AT TIME ZONE 'America/Sao_Paulo')::date) THEN
      RETURN jsonb_build_object('eligible','needs_human','reason','data_informada_invalida','delivered_at',v_deliv,'delivered_source','customer_informed',
        'deadline_at',v_deliv + make_interval(days => v_days),'window_days',v_days,'carrier',v_sim.real_carrier,'join_used',v_join,'sale_id',v_sale,'shipped_at',v_shipped);
    END IF;
    v_src := 'customer_informed';
  ELSE
    RETURN jsonb_build_object('eligible','needs_human','reason','sem_data_de_entrega','delivered_at',NULL,'delivered_source',NULL,
      'deadline_at',NULL,'window_days',v_days,'carrier',v_sim.real_carrier,'join_used',v_join,'sale_id',v_sale,'shipped_at',v_shipped);
  END IF;
  v_out := jsonb_build_object('delivered_at',v_deliv,'delivered_source',v_src,'carrier',v_sim.real_carrier,'join_used',v_join,'sale_id',v_sale,'shipped_at',v_shipped);
  -- 1) Prazo normal.
  IF now() <= v_deliv + make_interval(days => v_days) THEN
    RETURN v_out || jsonb_build_object('eligible','eligible','reason',CASE WHEN v_src='customer_informed' THEN 'data_informada_pelo_cliente' ELSE 'dentro_do_prazo' END,
      'deadline_at',v_deliv + make_interval(days => v_days),'window_days',v_days);
  END IF;
  -- 2) Defeito: 90 dias só com caso aprovado pela equipe (foto conferida). "defeito" dito sozinho não libera.
  SELECT EXISTS(SELECT 1 FROM product_defect_reports d WHERE d.sale_id = v_sale AND d.status = 'aprovado') INTO v_approved;
  IF v_approved AND now() <= v_deliv + make_interval(days => v_defect_days) THEN
    RETURN v_out || jsonb_build_object('eligible','eligible','reason','defeito_aprovado','deadline_at',v_deliv + make_interval(days => v_defect_days),'window_days',v_defect_days);
  END IF;
  IF v_defect AND NOT v_approved
     AND NOT EXISTS(SELECT 1 FROM product_defect_reports d WHERE d.sale_id = v_sale AND d.status = 'recusado')
     AND now() <= v_deliv + make_interval(days => v_defect_days) THEN
    RETURN v_out || jsonb_build_object('eligible','needs_human','reason','defeito_aguardando_aprovacao','defect_review_possible',true,
      'deadline_at',v_deliv + make_interval(days => v_days),'window_days',v_days);
  END IF;
  -- 3) Troca do 8º ao 14º dia com frete pago pela cliente. Pago dentro do prazo, a Central fica aberta por mais 7 dias do pagamento.
  IF p_request_type = 'troca' THEN
    SELECT max(f.created_at) INTO v_track FROM exchange_late_fees f JOIN pos_sales fs ON fs.id = f.fee_sale_id
     WHERE f.sale_id = v_sale AND fs.status NOT IN ('online_pending','pending','payment_failed','cancelled');
    v_fee_paid := v_track IS NOT NULL;
    IF v_fee_paid AND now() <= greatest(v_deliv + make_interval(days => v_late_days), v_track::timestamptz + interval '7 days') THEN
      RETURN v_out || jsonb_build_object('eligible','eligible','reason','troca_frete_pago',
        'deadline_at',greatest(v_deliv + make_interval(days => v_late_days), v_track::timestamptz + interval '7 days'),'window_days',v_late_days);
    END IF;
    IF NOT v_fee_paid AND now() <= v_deliv + make_interval(days => v_late_days) THEN
      RETURN v_out || jsonb_build_object('eligible','paid_shipping','reason','troca_frete_cliente','fee',v_fee,
        'deadline_at',v_deliv + make_interval(days => v_late_days),'window_days',v_late_days);
    END IF;
  END IF;
  RETURN v_out || jsonb_build_object('eligible','needs_human',
    'reason',CASE WHEN p_request_type='troca' THEN 'fora_do_prazo_14d' ELSE 'fora_do_prazo' END,
    'deadline_at',v_deliv + make_interval(days => v_days),'window_days',v_days);
END $function$;
REVOKE ALL ON FUNCTION public.check_exchange_eligibility(text,text,date,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_exchange_eligibility(text,text,date,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.exchange_late_fee_link(p_sale uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e jsonb; o record; f record; v_fee numeric; v_new uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('exchange_late_fee:'||p_sale::text));
  e := public.check_exchange_eligibility(p_sale::text, 'troca');
  IF e->>'eligible' = 'eligible' AND e->>'reason' = 'troca_frete_pago' THEN RETURN jsonb_build_object('ok',true,'paid',true); END IF;
  IF e->>'eligible' <> 'paid_shipping' THEN RETURN jsonb_build_object('ok',false,'reason',e->>'reason'); END IF;
  SELECT lf.fee_sale_id, fs.store_id, fs.total, fs.status INTO f FROM exchange_late_fees lf JOIN pos_sales fs ON fs.id = lf.fee_sale_id
   WHERE lf.sale_id = p_sale ORDER BY lf.created_at DESC LIMIT 1;
  IF f.fee_sale_id IS NOT NULL AND f.status IN ('online_pending','pending','payment_failed') THEN
    RETURN jsonb_build_object('ok',true,'paid',false,'sale_id',f.fee_sale_id,'store_id',f.store_id,'total',f.total,'reused',true);
  END IF;
  v_fee := round((e->>'fee')::numeric, 2);
  IF v_fee IS NULL OR v_fee <= 0 OR v_fee > 200 THEN RETURN jsonb_build_object('ok',false,'reason','valor_frete_invalido'); END IF;
  SELECT * INTO o FROM pos_sales WHERE id = p_sale;
  INSERT INTO pos_sales(store_id, stock_source_store_id, seller_id, customer_id, customer_unified_id,
    customer_name, customer_phone, customer_cpf, customer_email, customer_cep, customer_city, customer_state,
    shipping_address, subtotal, discount, total, shipping_cost, status, sale_type, expedition_stage, payment_gateway, notes, payment_details)
  VALUES (o.store_id, o.store_id, o.seller_id, o.customer_id, o.customer_unified_id,
    o.customer_name, o.customer_phone, o.customer_cpf, o.customer_email, o.customer_cep, o.customer_city, o.customer_state,
    o.shipping_address, 0, 0, v_fee, v_fee, 'online_pending', 'online', 'nao_aplica', 'store-checkout',
    '🔁 Frete da troca fora do prazo (8º ao 14º dia)',
    jsonb_build_object('link_origin','troca_frete_fora_prazo','is_custom_amount',true,'original_sale_id',p_sale,'frete_troca',v_fee,
      'description','Frete da troca','customer_name',o.customer_name,'customer_phone',o.customer_phone,'customer_cpf',o.customer_cpf,'customer_email',o.customer_email))
  RETURNING id INTO v_new;
  INSERT INTO pos_sale_items(sale_id, sku, product_name, quantity, unit_price, total_price) VALUES (v_new, '', 'Frete da troca (reversa + novo envio)', 1, v_fee, v_fee);
  INSERT INTO exchange_late_fees(sale_id, fee_sale_id, amount) VALUES (p_sale, v_new, v_fee);
  RETURN jsonb_build_object('ok',true,'paid',false,'sale_id',v_new,'store_id',o.store_id,'total',v_fee,'reused',false);
END $$;
REVOKE ALL ON FUNCTION public.exchange_late_fee_link(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_late_fee_link(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.product_defect_review(p_id uuid, p_approve boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d record;
BEGIN
  IF auth.uid() IS NULL OR NOT public._exchange_desk_staff(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  SELECT * INTO d FROM product_defect_reports WHERE id = p_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'Caso não encontrado'; END IF;
  IF d.status <> 'aguardando_aprovacao' THEN RAISE EXCEPTION 'Esse caso não está aguardando aprovação'; END IF;
  IF p_approve AND (coalesce(d.photo_path,'') = '' OR d.sale_id IS NULL) THEN RAISE EXCEPTION 'Sem foto ou sem pedido: não dá para aprovar'; END IF;
  UPDATE product_defect_reports SET status = CASE WHEN p_approve THEN 'aprovado' ELSE 'recusado' END, reviewed_by = auth.uid(), reviewed_at = now() WHERE id = p_id;
  RETURN jsonb_build_object('ok',true,'status',CASE WHEN p_approve THEN 'aprovado' ELSE 'recusado' END);
END $$;
REVOKE ALL ON FUNCTION public.product_defect_review(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_defect_review(uuid,boolean) TO authenticated, service_role;

CREATE POLICY "equipe vê fotos de defeito" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'defect-photos' AND (select public.is_team_member((select auth.uid()))));