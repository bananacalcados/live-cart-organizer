-- 1) _support_response_equivalent: não bloquear quando o motivo/assunto mudou (ex.: troca em andamento vs pedido novo)
CREATE OR REPLACE FUNCTION public._support_response_equivalent(a jsonb, b jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE ta text; tb text; fa jsonb; fb jsonb; overlap numeric; n1 int; n2 int; facts1 text[]; facts2 text[];
BEGIN
 IF b IS NULL THEN RETURN false; END IF;
 IF coalesce(a->>'intent','')<>coalesce(b->>'intent','') OR a->'sale_id' IS DISTINCT FROM b->'sale_id'
   OR a->'link_type' IS DISTINCT FROM b->'link_type' OR coalesce(a->'link_groups','null'::jsonb)<>coalesce(b->'link_groups','null'::jsonb) THEN RETURN false; END IF;
 IF nullif(coalesce(a->>'reason',''),'') IS NOT NULL AND nullif(coalesce(b->>'reason',''),'') IS NOT NULL
   AND (a->>'reason') IS DISTINCT FROM (b->>'reason')
   AND NOT (a->>'decision'='enviar_link' AND b->>'decision'='enviar_link') THEN
   RETURN false;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('acao',x->>'acao','pedido',x->'pedido','resultado',x->'resultado') ORDER BY x->>'acao',(x->'pedido')::text),'[]'::jsonb) INTO fa
 FROM jsonb_array_elements(coalesce(nullif(a->'agent_actions','null'::jsonb),'[]'::jsonb)) x WHERE x->>'acao' IN ('checar_elegibilidade','consultar_rastreio','consultar_reversa_mais_recente','consultar_numeracoes','consultar_estorno','troca_em_andamento');
 SELECT coalesce(jsonb_agg(jsonb_build_object('acao',x->>'acao','pedido',x->'pedido','resultado',x->'resultado') ORDER BY x->>'acao',(x->'pedido')::text),'[]'::jsonb) INTO fb
 FROM jsonb_array_elements(coalesce(nullif(b->'agent_actions','null'::jsonb),'[]'::jsonb)) x WHERE x->>'acao' IN ('checar_elegibilidade','consultar_rastreio','consultar_reversa_mais_recente','consultar_numeracoes','consultar_estorno','troca_em_andamento');
 IF fa<>fb OR coalesce(a->'tracking_info','null'::jsonb)<>coalesce(b->'tracking_info','null'::jsonb) THEN RETURN false; END IF;
 ta:=public._erp_fold(regexp_replace(coalesce(a->>'suggested_text',''),E'\\n\\n🤖 Aqui é o atendimento automático por IA.*$','','s'));
 tb:=public._erp_fold(regexp_replace(coalesce(b->>'suggested_text',''),E'\\n\\n🤖 Aqui é o atendimento automático por IA.*$','','s'));
 ta:=regexp_replace(ta,'[^a-z0-9{}:/?=._-]+',' ','g'); tb:=regexp_replace(tb,'[^a-z0-9{}:/?=._-]+',' ','g');
 SELECT array_agg(m[1] ORDER BY m[1]) INTO facts1 FROM regexp_matches(ta,'(https?://[^ ]+|[0-9]+)','g') m;
 SELECT array_agg(m[1] ORDER BY m[1]) INTO facts2 FROM regexp_matches(tb,'(https?://[^ ]+|[0-9]+)','g') m;
 IF facts1 IS DISTINCT FROM facts2 THEN RETURN false; END IF;
 IF btrim(ta)=btrim(tb) THEN RETURN true; END IF;
 IF a->>'decision'='enviar_link' AND b->>'decision'='enviar_link' THEN RETURN true; END IF;
 IF a->'tracking_info' IS NOT NULL AND a->'tracking_info'<>'null'::jsonb THEN RETURN true; END IF;
 WITH aa AS (SELECT DISTINCT w FROM regexp_split_to_table(ta,' +') w WHERE length(w)>1),
 bb AS (SELECT DISTINCT w FROM regexp_split_to_table(tb,' +') w WHERE length(w)>1)
 SELECT (SELECT count(*) FROM aa),(SELECT count(*) FROM bb),(SELECT count(*)::numeric FROM aa JOIN bb USING(w)) INTO n1,n2,overlap;
 RETURN least(n1,n2)>=4 AND overlap/greatest(n1,n2,1)>=0.85;
END $function$;

-- 2) support_suggestion_auto_enqueue: não copiar campos de s no fallback de v_prev e aceitar p_min_available_at opcional
CREATE OR REPLACE FUNCTION public.support_suggestion_auto_enqueue(p_id uuid, p_min_available_at timestamptz DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.support_auto_suggestions%ROWTYPE; st public.support_settings%ROWTYPE; l jsonb; v_text text; v_url text; v_link uuid; v_id uuid; v_last timestamptz; v_base timestamptz; v_delay integer; v_available timestamptz; g_i integer; g_ids uuid[]; v_active boolean; v_prev record; v_day timestamptz; v_count integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO st FROM public.support_settings WHERE id=true;
  SELECT * INTO s FROM public.support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'nova' OR s.mode_at_creation<>'auto' OR st.auto_reply_mode<>'auto' OR NOT(s.whatsapp_number_id=ANY(st.auto_reply_instance_ids)) THEN RETURN jsonb_build_object('queued',false,'reason','modo_ou_status'); END IF;
  IF s.decision NOT IN ('enviar_link','conversa') OR length(trim(coalesce(s.suggested_text,'')))<1 THEN RETURN jsonb_build_object('queued',false,'reason','decisao_sem_envio'); END IF;
  IF s.decision='enviar_link' AND (NOT st.central_public_enabled OR s.sale_id IS NULL OR s.link_type NOT IN ('troca','devolucao')) THEN RETURN jsonb_build_object('queued',false,'reason','central_fechada_ou_sem_pedido'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('support_auto_customer:'||public._support_auto_customer_key(s.phone),0));
  SELECT id INTO v_id FROM public.support_outbox WHERE idempotency_key='assistant-'||s.id::text;
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('queued',false,'reason','ja_na_fila'); END IF;
  IF s.reason='pediu_humano' THEN RETURN public._support_hold_to_team(s.id,'pediu_humano'); END IF;
  v_day:=date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  SELECT count(*) INTO v_count FROM public.support_outbox o WHERE o.requested_by='assistant_auto'
    AND public._support_auto_customer_key(o.phone)=public._support_auto_customer_key(s.phone)
    AND (o.status='sent' AND o.sent_at>=v_day OR o.status='pending');
  v_count:=v_count-(SELECT count(*) FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending' AND o.claimed_at IS NULL);
  IF v_count>=4 THEN RETURN public._support_hold_to_team(s.id,'limite_4_respostas_dia'); END IF;
  SELECT coalesce(to_jsonb(p),jsonb_build_object('suggested_text',o.text)) payload INTO v_prev FROM public.support_outbox o LEFT JOIN public.support_auto_suggestions p ON p.id=o.suggestion_id
    WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '24 hours' ORDER BY o.sent_at DESC LIMIT 1;
  IF public._support_response_equivalent(to_jsonb(s),v_prev.payload) THEN RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo'); END IF;
  v_active := s.return_flow_continuation
    OR EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending')
    OR EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '2 hours');
  IF v_active THEN
    IF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending' AND o.claimed_at IS NOT NULL) THEN
      RETURN public._support_hold_to_team(s.id,'envio_anterior_em_andamento');
    END IF;
    WITH cancelled AS (
      UPDATE public.support_outbox SET status='cancelled',error='Substituída pela resposta mais recente da cliente'
      WHERE requested_by='assistant_auto' AND phone=s.phone AND whatsapp_number_id=s.whatsapp_number_id AND status='pending' AND claimed_at IS NULL
      RETURNING suggestion_id
    )
    UPDATE public.support_auto_suggestions SET status='ignorada',reason='substituida_por_continuidade'
    WHERE id IN (SELECT suggestion_id FROM cancelled WHERE suggestion_id IS NOT NULL) AND status='nova';
  END IF;
  IF s.decision<>'enviar_link' AND EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '7 days' AND trim(o.text)=trim(s.suggested_text) AND public._support_response_equivalent(to_jsonb(s),(SELECT to_jsonb(p) FROM public.support_auto_suggestions p WHERE p.id=o.suggestion_id))) THEN
    RETURN public._support_hold_to_team(s.id,'resposta_repetida');
  END IF;
  v_text:=trim(s.suggested_text);
  IF s.decision='enviar_link' THEN
    IF s.link_groups IS NOT NULL AND jsonb_typeof(s.link_groups)='array' AND jsonb_array_length(s.link_groups) BETWEEN 1 AND 4 THEN
      FOR g_i IN 0..jsonb_array_length(s.link_groups)-1 LOOP
        SELECT array_agg(x::uuid) INTO g_ids FROM jsonb_array_elements_text(s.link_groups->g_i) x;
        IF coalesce(array_length(g_ids,1),0)=0 THEN RETURN jsonb_build_object('queued',false,'reason','texto_ou_link_invalido'); END IF;
        l:=CASE WHEN array_length(g_ids,1)>1 THEN public.create_support_group_link(g_ids,s.link_type,'ai',s.phone) ELSE public.create_support_link(g_ids[1]::text,s.link_type,'ai',s.phone) END;
        IF g_i=0 THEN v_link:=(l->>'id')::uuid; END IF;
        v_url:='https://checkout.bananacalcados.com.br/central/'||s.link_type||'/'||(l->>'token');
        v_text:=replace(v_text,'{{link'||(g_i+1)::text||'}}',v_url);
        IF g_i=0 THEN v_text:=replace(v_text,'{{link}}',v_url); END IF;
      END LOOP;
    ELSE
      l:=public.create_support_link(s.sale_id::text,s.link_type,'ai',s.phone);
      v_link:=(l->>'id')::uuid;
      v_url:='https://checkout.bananacalcados.com.br/central/'||s.link_type||'/'||(l->>'token');
      v_text:=replace(v_text,'{{link}}',v_url);
    END IF;
  END IF;
  IF v_text ~ '\{\{[^}]+\}\}' OR char_length(v_text)<1 OR char_length(v_text)>1000 THEN RETURN jsonb_build_object('queued',false,'reason','texto_ou_link_invalido'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('support_auto_instance:'||s.whatsapp_number_id::text,0));
  SELECT max(o.available_at) FILTER (WHERE o.status='pending'),max(o.sent_at) FILTER (WHERE o.status='sent') INTO v_last,v_base FROM public.support_outbox o WHERE o.whatsapp_number_id=s.whatsapp_number_id AND o.requested_by='assistant_auto' AND (o.status='pending' OR o.status='sent' AND o.sent_at>=now()-interval '24 hours');
  v_base:=greatest(now(),coalesce(p_min_available_at,now()),coalesce(v_last,v_base,now()));
  v_delay:=floor(random()*(greatest(5,least(coalesce(st.auto_reply_max_delay_s,60),300))-greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300))+1)+greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300)))::integer;
  v_available:=v_base+make_interval(secs=>v_delay);
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,available_at,suggestion_id,link_id)
  VALUES(s.phone,s.whatsapp_number_id,v_text,'assistant_auto','assistant-'||s.id::text,v_available,s.id,v_link)
  ON CONFLICT(idempotency_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('queued',false,'reason','ja_na_fila'); END IF;
  UPDATE public.support_auto_suggestions SET auto_send_after=v_available,sent_link_id=v_link WHERE id=s.id;
  RETURN jsonb_build_object('queued',true,'outbox_id',v_id,'available_at',v_available,'delay_s',v_delay);
END $function$;

REVOKE EXECUTE ON FUNCTION public.support_suggestion_auto_enqueue(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_suggestion_auto_enqueue(uuid, timestamptz) TO service_role;

-- 3) _check_exchange_eligibility_core: seguir merged_into_id até o envio pai e aceitar evidência de recebimento da cliente em retirada_nao_confirmada (fora_mg)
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
END $function$;

-- 4) support_delivery_eligibility: aceitar retirada_nao_confirmada:* e fallback para expedition_finished_at/created_at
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
END $function$;

-- 5) vip_link_get_or_create: nunca gravar [object Object] como nome de grupo
CREATE OR REPLACE FUNCTION public.vip_link_get_or_create(p_dispatch_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_job group_campaign_block_dispatches%ROWTYPE;
  v_block group_campaign_scheduled_messages%ROWTYPE;
  v_code text; v_title text; v_text text; v_try int := 0;
  v_alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_group text; v_raw_group text;
BEGIN
  SELECT code INTO v_code FROM vip_links WHERE dispatch_id = p_dispatch_id;
  IF v_code IS NOT NULL THEN RETURN v_code; END IF;
  SELECT * INTO v_job FROM group_campaign_block_dispatches WHERE id = p_dispatch_id;
  IF v_job.id IS NULL THEN RETURN NULL; END IF;
  IF v_job.message_group_id IS NOT NULL THEN
    SELECT * INTO v_block FROM group_campaign_scheduled_messages
     WHERE message_group_id = v_job.message_group_id AND block_order = v_job.block_order LIMIT 1;
  ELSE
    SELECT * INTO v_block FROM group_campaign_scheduled_messages WHERE id = v_job.scheduled_message_id;
  END IF;
  IF v_block.id IS NULL OR coalesce(v_block.vip_link_mode,'none') NOT IN ('product','general') THEN RETURN NULL; END IF;
  v_raw_group := nullif(btrim(coalesce(v_job.group_name, '')), '');
  IF v_raw_group IS NULL OR v_raw_group ILIKE '%[object Object]%' THEN
    SELECT nullif(btrim(g.name), '') INTO v_raw_group
      FROM whatsapp_groups g
     WHERE g.id = v_job.group_db_id AND g.name IS NOT NULL AND g.name NOT ILIKE '%[object Object]%'
     LIMIT 1;
  END IF;
  IF v_raw_group IS NULL OR v_raw_group ILIKE '%[object Object]%' THEN
    v_raw_group := 'VIP';
  END IF;
  v_group := replace(v_raw_group, '#', '');
  v_title := nullif(btrim(replace(coalesce(v_block.vip_link_product->>'title',''), '#', '')), '');
  LOOP
    v_try := v_try + 1;
    v_code := '';
    FOR i IN 1..6 LOOP
      v_code := v_code || substr(v_alpha, 1 + floor(random()*32)::int, 1);
    END LOOP;
    IF v_block.vip_link_mode = 'product' AND v_title IS NOT NULL THEN
      v_text := 'Oi! Quero este produto: ' || v_title || ' 🛍️ (Grupo: ' || v_group || ') VIP-' || v_code;
    ELSE
      v_text := 'Oi! Vim do grupo ' || v_group || ' e quero atendimento 😊 VIP-' || v_code;
    END IF;
    BEGIN
      INSERT INTO vip_links(code, dispatch_id, scheduled_message_id, campaign_id, group_db_id, group_name, mode, product, product_title, dest_day, message_text)
      VALUES (v_code, p_dispatch_id, v_block.id, v_job.campaign_id, v_job.group_db_id, v_raw_group,
              CASE WHEN v_block.vip_link_mode = 'product' AND v_title IS NOT NULL THEN 'product' ELSE 'general' END,
              v_block.vip_link_product, v_title, (now() AT TIME ZONE 'America/Sao_Paulo')::date, v_text);
      RETURN v_code;
    EXCEPTION WHEN unique_violation THEN
      SELECT code INTO v_code FROM vip_links WHERE dispatch_id = p_dispatch_id;
      IF v_code IS NOT NULL THEN RETURN v_code; END IF;
      IF v_try > 8 THEN RAISE; END IF;
    END;
  END LOOP;
END $function$;
