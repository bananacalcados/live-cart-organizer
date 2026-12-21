CREATE OR REPLACE FUNCTION public._central_group_context(p_link uuid, p_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE l record; d record; items jsonb; progress jsonb; fname text; gk text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO l FROM support_links WHERE id=p_link;
  gk:='lnk-'||l.id::text;
  SELECT * INTO d FROM public._central_group_delivery(l.group_sale_ids);
  SELECT split_part(trim(coalesce(customer_name,'Cliente')),' ',1) INTO fname FROM pos_sales WHERE id=l.group_sale_ids[1];
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'item_id',r.original_item_id,'item_name',r.product_name,'item_size',r.product_size,'status',r.status,'type',r.request_type,'reason',r.escalated_reason,'created_at',r.created_at,
    'reverse_code',coalesce(nullif(r.reverse_shipping_code,''),rv.codigo_objeto),'reverse_valid_until',rv.valid_until) ORDER BY r.created_at,r.id),'[]') INTO progress
  FROM exchange_requests r LEFT JOIN correios_reverse_shipments rv ON rv.id=r.reverse_shipment_id AND coalesce(rv.status,'') NOT IN ('cancelada','cancelado','erro')
  WHERE r.sale_id=ANY(l.group_sale_ids) AND (r.group_key=gk OR r.status NOT IN ('concluido','cancelado','recusado'));
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.product_name,'size',i.size,'quantity',i.quantity,
    'order_label',to_char(s.created_at AT TIME ZONE 'America/Sao_Paulo','DD/MM HH24:MI'),
    'open',EXISTS(SELECT 1 FROM exchange_requests x WHERE x.sale_id=s.id AND x.status NOT IN ('concluido','cancelado','recusado') AND (x.original_item_id=i.id OR x.original_item_id IS NULL AND x.product_sku=i.sku))
    OR EXISTS(SELECT 1 FROM trocas_devolucoes t JOIN trocas_devolucoes_itens ti ON ti.troca_devolucao_id=t.id AND ti.direcao='devolvido' WHERE t.pedido_original_id=s.id AND t.status NOT IN ('concluida','cancelada') AND (ti.sku=i.sku OR ti.barcode IS NOT NULL AND ti.barcode=i.barcode)))
    ORDER BY s.created_at,i.created_at,i.id),'[]') INTO items
  FROM pos_sale_items i JOIN pos_sales s ON s.id=i.sale_id WHERE i.sale_id=ANY(l.group_sale_ids);
  RETURN jsonb_build_object('group',true,'orders_count',array_length(l.group_sale_ids,1),'first_name',fname,'items',items,
    'delivered_at',d.delivered_at,'deadline_at',d.delivered_at+interval '7 days',
    'eligibility',CASE WHEN d.delivered_at IS NOT NULL AND now()<=d.delivered_at+interval '7 days' THEN 'eligible' ELSE 'needs_human' END,
    'requires_received_date',false,'used',l.used_at IS NOT NULL,'progress',progress,'type',p_type,'require_product_choice',false,'is_test',l.is_test,'test_simulation',NULL);
END $function$
;
CREATE OR REPLACE FUNCTION public._check_exchange_eligibility_core(p_order_ref text, p_request_type text, p_customer_reported_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r text := trim(coalesce(p_order_ref,''));
  v_sale uuid; v_channel text; v_join text; v_sim record; v_days int; v_deadline timestamptz;
  v_deliv timestamptz; v_src text; v_track text; v_shipped timestamptz; v_exp_fin timestamptz; v_created timestamptz; v_pickup jsonb;
  v_defect_days int; v_late_days int; v_fee numeric; v_approved boolean := false; v_fee_paid boolean := false;
  v_support jsonb; v_defect boolean := lower(coalesce(p_reason,'')) IN ('defeito','defeito_avaria'); v_out jsonb;
  v_ref_shipped timestamptz;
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
  IF v_sale IS NOT NULL THEN SELECT sales_channel, shipped_at, expedition_finished_at, created_at INTO v_channel, v_shipped, v_exp_fin, v_created FROM pos_sales WHERE id = v_sale; END IF;
  IF v_sale IS NULL OR coalesce(v_channel,'presencial') NOT IN ('site','live','link_online','whatsapp') THEN
    RETURN jsonb_build_object('eligible','needs_human','reason','pedido_nao_encontrado_ou_fisico','delivered_at',NULL,'delivered_source',NULL,'deadline_at',NULL,'window_days',v_days,'carrier',NULL,'join_used',v_join,'sale_id',v_sale,'sales_channel',v_channel);
  END IF;
  -- Segue envio unificado (merged_into_id) até o pacote principal quando existir.
  SELECT coalesce(p.id, s.id) AS id,
         coalesce(p.delivered_at, s.delivered_at) AS delivered_at,
         coalesce(p.delivered_source, s.delivered_source) AS delivered_source,
         coalesce(p.real_carrier, s.real_carrier) AS real_carrier,
         coalesce(p.real_tracking_code, s.real_tracking_code) AS real_tracking_code,
         coalesce(p.posted_at, s.posted_at) AS posted_at
    INTO v_sim
    FROM shipment_simulations s
    LEFT JOIN shipment_simulations p ON p.id = s.merged_into_id
   WHERE s.sale_id = v_sale
   ORDER BY (s.merged_into_id IS NULL) DESC, s.created_at DESC
   LIMIT 1;
  v_join := v_join || ' + shipment_simulations.sale_id';
  v_ref_shipped := coalesce(v_shipped, v_exp_fin, v_sim.posted_at, v_created);
  v_support := CASE WHEN auth.role()='service_role' THEN nullif(current_setting('app.support_delivery_evidence',true),'')::jsonb ELSE NULL END;
  IF v_support IS NULL OR v_support->>'sale_id' IS DISTINCT FROM v_sale::text THEN
    SELECT delivery_evidence->v_sale::text INTO v_support FROM public.support_auto_suggestions
    WHERE delivery_evidence <> '{}'::jsonb AND delivery_evidence ? v_sale::text
    ORDER BY (delivery_evidence->v_sale::text->>'source'='carrier') DESC,(delivery_evidence->v_sale::text->>'at')::timestamptz LIMIT 1;
  END IF;
  SELECT public.pickup_delivery_guard(p) INTO v_pickup FROM public.pos_sales p WHERE p.id=v_sale;
  IF coalesce((v_pickup->>'pickup')::boolean,false) AND NOT coalesce((v_pickup->>'allowed')::boolean,false)
     AND NOT (v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source='carrier')
     AND NOT (
       (v_pickup->>'reason') IN ('fora_mg','cep_fora_mg_ou_invalido','distante_ou_localizacao_nao_confirmada','localizacao_nao_confirmada')
       AND v_support->>'source' IN ('carrier','customer_informed')
       AND (v_support->>'at')::timestamptz <= now()
       AND (v_support->>'source'='carrier' OR (v_ref_shipped IS NOT NULL AND (v_support->>'message_at')::timestamptz >= v_ref_shipped))
     ) THEN
    RETURN jsonb_build_object('eligible','needs_human','reason','retirada_nao_confirmada:'||(v_pickup->>'reason'),'delivered_at',NULL,'delivered_source',NULL,'deadline_at',NULL,'window_days',v_days,'sale_id',v_sale);
  END IF;
  IF v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source IN ('carrier','retirada') THEN
    v_deliv := v_sim.delivered_at; v_src := v_sim.delivered_source;
  ELSIF v_support->>'source' IN ('carrier','customer_informed') AND (v_support->>'at')::timestamptz<=now()
    AND (v_support->>'source'='carrier' OR (v_ref_shipped IS NOT NULL AND (v_support->>'message_at')::timestamptz>=v_ref_shipped)) THEN
    v_deliv := (v_support->>'at')::timestamptz; v_src := v_support->>'source';
  ELSIF p_customer_reported_date IS NOT NULL THEN
    v_deliv := (p_customer_reported_date::timestamp AT TIME ZONE 'America/Sao_Paulo');
    IF NOT (v_ref_shipped IS NOT NULL
      AND p_customer_reported_date >= (v_ref_shipped AT TIME ZONE 'America/Sao_Paulo')::date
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
  -- 3) Troca do 8º ao 14º dia com frete pago pela cliente.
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
END $function$
;
CREATE OR REPLACE FUNCTION public.central_submit_group_atomic(p_hash text, p_type text, p_items jsonb, p_reason text, p_detail text, p_unused boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE l record; d record; gk text; it jsonb; i record; s record; qty integer; within boolean; approved boolean; why text; rid uuid; ids uuid[]:='{}'; seen uuid[]:='{}';
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type NOT IN ('troca','devolucao') OR p_reason NOT IN ('tamanho','defeito','nao_gostou','produto_errado','outro') OR length(trim(coalesce(p_detail,'')))<3 OR length(p_detail)>1000
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 20 THEN RETURN jsonb_build_object('error','Confira os dados da solicitação.'); END IF;
  SELECT * INTO l FROM support_links WHERE token_hash=p_hash AND request_type=p_type AND revoked_at IS NULL AND expires_at>now() AND group_sale_ids IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  gk:='lnk-'||l.id::text;
  SELECT array_agg(id ORDER BY created_at) INTO ids FROM exchange_requests WHERE group_key=gk;
  IF ids IS NOT NULL THEN RETURN jsonb_build_object('id',ids[1],'ids',to_jsonb(ids),'group_key',gk,'existing',true); END IF;
  ids:='{}';
  SELECT * INTO d FROM public._central_group_delivery(l.group_sale_ids);
  within:=d.delivered_at IS NOT NULL AND now()<=d.delivered_at+interval '7 days';
  why:=CASE WHEN d.delivered_at IS NULL THEN 'A entrega ainda não foi confirmada pela transportadora; um atendente vai analisar.'
    WHEN NOT within THEN 'O prazo de 7 dias desde a entrega precisa ser analisado por um atendente.'
    WHEN p_type='troca' THEN 'Um atendente ajudará a escolher os produtos da troca.'
    WHEN NOT p_unused THEN 'Um atendente precisa conferir as condições do produto.' END;
  approved:=why IS NULL;
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN qty:=(it->>'quantity')::integer; EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('error','Confira o item e a quantidade.'); END;
    SELECT * INTO i FROM pos_sale_items WHERE id=(it->>'item_id')::uuid AND sale_id=ANY(l.group_sale_ids);
    IF NOT FOUND OR qty IS NULL OR qty<1 OR qty>i.quantity OR i.id=ANY(seen) THEN RETURN jsonb_build_object('error','Confira o item e a quantidade.'); END IF;
    seen:=seen||i.id;
    SELECT * INTO s FROM pos_sales WHERE id=i.sale_id FOR UPDATE;
    IF s.status IN ('cancelled','refunded') OR s.status_cancelamento='cancelado' THEN RETURN jsonb_build_object('error','Um dos pedidos não está mais ativo. Fale com a equipe.'); END IF;
    IF EXISTS(SELECT 1 FROM exchange_requests x WHERE x.sale_id=s.id AND x.status NOT IN ('concluido','cancelado','recusado') AND (x.original_item_id=i.id OR x.original_item_id IS NULL AND x.product_sku=i.sku))
      OR EXISTS(SELECT 1 FROM trocas_devolucoes t JOIN trocas_devolucoes_itens ti ON ti.troca_devolucao_id=t.id AND ti.direcao='devolvido' WHERE t.pedido_original_id=s.id AND t.status NOT IN ('concluida','cancelada') AND (ti.sku=i.sku OR ti.barcode IS NOT NULL AND ti.barcode=i.barcode)) THEN
      RETURN jsonb_build_object('error','Um dos itens já tem uma solicitação em andamento.');
    END IF;
    INSERT INTO exchange_requests(phone,customer_name,order_ref,sale_id,request_type,channel_origin,original_item_id,requested_quantity,product_name,product_sku,product_size,reason_category,customer_verbatim,status,auto_approved,requires_human_review,escalated_reason,eligibility,eligibility_reason,delivered_at_used,delivered_source,deadline_at,replacement_reserved_quantity,group_key,is_test)
    VALUES(coalesce(s.customer_phone,l.customer_phone,''),s.customer_name,s.id::text,s.id,p_type,'site',i.id,qty,i.product_name,i.sku,i.size,p_reason::exchange_reason_category,p_detail,
      CASE WHEN approved THEN 'aprovado'::exchange_status ELSE 'escalado'::exchange_status END,approved,NOT approved,why,
      CASE WHEN approved THEN 'eligible' ELSE 'needs_human' END,coalesce(why,'Envio agrupado: 7 dias corridos da entrega do pacote'),
      d.delivered_at,d.delivered_source,d.delivered_at+interval '7 days',0,gk,coalesce(l.is_test,false)) RETURNING id INTO rid;
    ids:=ids||rid;
  END LOOP;
  UPDATE support_links SET used_at=coalesce(used_at,now()),submitted_request_id=coalesce(submitted_request_id,ids[1]) WHERE id=l.id;
  RETURN jsonb_build_object('id',ids[1],'ids',to_jsonb(ids),'group_key',gk,'status',CASE WHEN approved THEN 'aprovado' ELSE 'escalado' END,'reason',why,'existing',false);
END $function$
;
CREATE OR REPLACE FUNCTION public.check_exchange_eligibility(p_order_ref text, p_request_type text, p_customer_reported_date date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE e jsonb;
BEGIN
  e := public._check_exchange_eligibility_core(p_order_ref, p_request_type, p_customer_reported_date, p_reason);
  RETURN e || jsonb_build_object('faixa', CASE e->>'reason'
    WHEN 'dentro_do_prazo' THEN 'normal' WHEN 'data_informada_pelo_cliente' THEN 'normal'
    WHEN 'troca_frete_cliente' THEN 'fora_prazo_frete_cliente' WHEN 'troca_frete_pago' THEN 'fora_prazo_frete_cliente'
    WHEN 'defeito_aguardando_aprovacao' THEN 'defeito_pendente_aprovacao' WHEN 'defeito_aprovado' THEN 'defeito_aprovado'
    WHEN 'fora_do_prazo_14d' THEN 'encerrado' WHEN 'fora_do_prazo' THEN 'encerrado' ELSE NULL END);
END $function$
;
CREATE OR REPLACE FUNCTION public.support_delivery_eligibility(p_sale uuid, p_type text, p_reason text, p_at timestamp with time zone, p_source text, p_message_at timestamp with time zone, p_persist boolean DEFAULT false, p_suggestion uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE sale record; e jsonb; ev jsonb; prev text; stored jsonb; v_ref timestamptz;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
 SELECT id, shipped_at, expedition_finished_at, created_at INTO sale FROM public.pos_sales WHERE id=p_sale;
 IF NOT FOUND OR p_source IS NULL OR p_source NOT IN ('carrier','customer_informed') OR p_at IS NULL OR p_at>now() THEN RAISE EXCEPTION 'evidencia_entrega_invalida'; END IF;
 v_ref := coalesce(sale.shipped_at, sale.expedition_finished_at, sale.created_at);
 IF p_source='customer_informed' AND (v_ref IS NULL OR p_message_at IS NULL OR p_message_at<v_ref OR p_message_at>now()
   OR (p_at AT TIME ZONE 'America/Sao_Paulo')::date<(v_ref AT TIME ZONE 'America/Sao_Paulo')::date OR p_at>p_message_at) THEN RAISE EXCEPTION 'declaracao_recebimento_invalida'; END IF;
 e:=public.check_exchange_eligibility(p_sale::text,p_type,NULL,p_reason);
 IF e->>'reason'<>'sem_data_de_entrega'
   AND NOT (coalesce(e->>'reason','') LIKE 'retirada_nao_confirmada:%')
   AND NOT (e->>'delivered_source'='customer_informed' AND p_source='carrier') THEN RETURN e; END IF;
 ev:=jsonb_build_object('sale_id',p_sale,'at',p_at,'source',p_source,'message_at',p_message_at);
 IF p_persist THEN
   IF p_suggestion IS NULL THEN RAISE EXCEPTION 'sugestao_obrigatoria'; END IF;
   SELECT delivery_evidence->p_sale::text INTO stored FROM public.support_auto_suggestions WHERE id=p_suggestion FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'sugestao_inexistente'; END IF;
   IF stored IS NULL OR stored->>'source'='customer_informed' AND p_source='carrier' THEN
     UPDATE public.support_auto_suggestions SET delivery_evidence=delivery_evidence||jsonb_build_object(p_sale::text,ev) WHERE id=p_suggestion;
   ELSE ev:=stored; END IF;
 END IF;
 prev:=current_setting('app.support_delivery_evidence',true);
 PERFORM set_config('app.support_delivery_evidence',ev::text,true);
 e:=public.check_exchange_eligibility(p_sale::text,p_type,NULL,p_reason);
 PERFORM set_config('app.support_delivery_evidence',coalesce(prev,''),true);
 RETURN e;
END $function$
;
