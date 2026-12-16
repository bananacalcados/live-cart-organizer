-- Central: o motivo escolhido não decide mais; dentro do prazo e sem uso, a reversa sai sozinha.
CREATE OR REPLACE FUNCTION public.central_submit_atomic(p_hash text, p_type text, p_item uuid, p_quantity integer, p_reason text, p_detail text, p_replacement uuid, p_unused boolean, p_desired text, p_received_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE l record; e jsonb; s record; i record; p record; found_id uuid; td record; qty numeric; approved boolean; trusted boolean; reported boolean; why text; rid uuid; newsku text; newsize text; req boolean; wish text; g timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  wish:=nullif(trim(coalesce(p_desired,'')),'');
  IF p_type NOT IN ('troca','devolucao') OR p_reason NOT IN ('tamanho','defeito','nao_gostou','produto_errado','outro') OR p_quantity IS NULL OR p_quantity<1 OR p_quantity>100 OR length(coalesce(p_detail,''))>1000 OR length(trim(coalesce(p_detail,'')))<3 OR p_type='devolucao' AND p_replacement IS NOT NULL OR length(coalesce(wish,''))>200 THEN RETURN jsonb_build_object('error','Confira os dados da solicitação.'); END IF;
  IF p_type='devolucao' THEN wish:=NULL; END IF;
  SELECT coalesce((SELECT central_require_product_choice FROM support_settings WHERE id=true),true) INTO req;
  IF p_type='troca' AND NOT req THEN p_replacement:=NULL; ELSE wish:=NULL; END IF;
  SELECT * INTO l FROM support_links WHERE token_hash=p_hash AND request_type=p_type AND revoked_at IS NULL AND expires_at>now() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  e:=check_exchange_eligibility(l.order_ref,p_type,p_received_date);
  IF e->>'sale_id' IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM pos_sales WHERE id=(e->>'sale_id')::uuid FOR UPDATE;
  SELECT * INTO i FROM pos_sale_items WHERE id=p_item AND sale_id=s.id;
  IF NOT FOUND OR p_quantity>i.quantity THEN RETURN jsonb_build_object('error','Confira o item e a quantidade.'); END IF;
  SELECT id INTO found_id FROM exchange_requests WHERE sale_id=s.id AND status NOT IN ('concluido','cancelado','recusado') AND (original_item_id=i.id OR original_item_id IS NULL AND product_sku=i.sku) ORDER BY created_at LIMIT 1;
  IF found_id IS NOT NULL THEN RETURN jsonb_build_object('id',found_id,'existing',true); END IF;
  SELECT t.id,t.codigo_devolucao INTO td FROM trocas_devolucoes t JOIN trocas_devolucoes_itens ti ON ti.troca_devolucao_id=t.id AND ti.direcao='devolvido' WHERE t.pedido_original_id=s.id AND t.status NOT IN ('concluida','cancelada') AND (ti.sku=i.sku OR ti.barcode IS NOT NULL AND ti.barcode=i.barcode) LIMIT 1;
  IF td.id IS NOT NULL THEN RETURN jsonb_build_object('existing',true,'legacy_code',td.codigo_devolucao,'status','em_andamento'); END IF;
  SELECT coalesce(delivered_source IN ('carrier','retirada') AND delivered_at<=now(),false) INTO trusted FROM shipment_simulations WHERE sale_id=s.id AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;
  reported:=e->>'eligible'='eligible' AND e->>'delivered_source'='customer_informed';
  g:=CASE WHEN trusted IS TRUE OR reported THEN NULL ELSE public.central_ship_guarantee(s.id) END;
  approved:=coalesce((e->>'eligible'='eligible' AND (trusted IS TRUE OR reported) OR g IS NOT NULL) AND p_unused IS TRUE AND s.status_cancelamento IS DISTINCT FROM 'cancelado' AND s.status NOT IN ('cancelled','refunded'),false);
  why:=CASE WHEN e->>'reason'='data_informada_invalida' THEN 'A data informada precisa ser analisada por um atendente.' WHEN trusted IS NOT TRUE AND NOT reported AND g IS NULL THEN 'Informe a data em que você recebeu o produto; fora do período aceito, um atendente vai analisar.' WHEN e->>'eligible'<>'eligible' AND g IS NULL THEN 'O prazo precisa ser analisado por um atendente.' WHEN NOT p_unused THEN 'Um atendente precisa conferir as condições do produto.' ELSE 'Precisamos conferir a situação do pedido.' END;
  IF p_type='troca' AND req THEN
    IF p_replacement IS NULL THEN approved:=false; why:='Um atendente ajudará a escolher o produto da troca.';
    ELSE
      SELECT * INTO p FROM pos_products WHERE id=p_replacement FOR UPDATE;
      IF NOT FOUND OR p.store_id IS DISTINCT FROM s.store_id THEN RETURN jsonb_build_object('error','Este produto não está disponível. Escolha novamente.'); END IF;
      SELECT coalesce(sum(replacement_reserved_quantity),0) INTO qty FROM exchange_requests WHERE replacement_product_id=p.id AND status NOT IN ('concluido','cancelado','recusado');
      IF p.stock-qty<p_quantity AND get_restock_mode(p.sku)='nao_oferecer' THEN RETURN jsonb_build_object('error','Este tamanho acabou. Escolha outra opção ou peça ajuda ao atendente.'); END IF;
      IF p.stock-qty<p_quantity OR p.price IS DISTINCT FROM i.unit_price THEN approved:=false; why:='A disponibilidade ou a diferença entre os produtos precisa de conferência da equipe.'; END IF;
      newsku:=p.sku; newsize:=p.size;
    END IF;
  END IF;
  INSERT INTO exchange_requests(phone,customer_name,order_ref,sale_id,request_type,channel_origin,original_item_id,requested_quantity,product_name,product_sku,product_size,reason_category,customer_verbatim,status,auto_approved,requires_human_review,escalated_reason,eligibility,eligibility_reason,delivered_at_used,delivered_source,deadline_at,replacement_product_id,new_sku,new_variant_id,desired_size,replacement_reserved_quantity,customer_product_request,customer_reported_received_at)
  VALUES(coalesce(s.customer_phone,l.customer_phone,''),s.customer_name,l.order_ref,s.id,p_type,'site',i.id,p_quantity,i.product_name,i.sku,i.size,p_reason::exchange_reason_category,p_detail,
    CASE WHEN approved THEN 'aprovado'::exchange_status ELSE 'escalado'::exchange_status END,approved,NOT approved,
    CASE WHEN approved AND p_type='troca' AND NOT req THEN 'Produto novo a separar' WHEN NOT approved THEN why END,
    CASE WHEN approved THEN 'eligible' ELSE 'needs_human' END,
    CASE WHEN reported THEN 'Data informada pela cliente' WHEN approved AND g IS NOT NULL THEN 'Prazo garantido pela data de envio (envio + 7 dias)' WHEN approved AND p_type='troca' AND NOT req THEN 'Produto novo a separar' ELSE why END,
    (e->>'delivered_at')::timestamptz,CASE WHEN trusted THEN e->>'delivered_source' WHEN reported THEN 'customer_informed' ELSE NULL END,coalesce((e->>'deadline_at')::timestamptz,g),
    p_replacement,newsku,p_replacement::text,newsize,CASE WHEN p_replacement IS NOT NULL THEN p_quantity ELSE 0 END,wish,
    CASE WHEN reported THEN (p_received_date::timestamp AT TIME ZONE 'America/Sao_Paulo') END) RETURNING id INTO rid;
  IF l.is_test THEN UPDATE exchange_requests SET is_test=true WHERE id=rid; END IF;
  UPDATE support_links SET used_at=coalesce(used_at,now()),submitted_request_id=coalesce(submitted_request_id,rid) WHERE id=l.id;
  RETURN jsonb_build_object('id',rid,'status',CASE WHEN approved THEN 'aprovado' ELSE 'escalado' END,'reason',CASE WHEN NOT approved THEN why WHEN p_type='troca' AND NOT req THEN 'Produto novo a separar' END,'existing',false);
END $function$;

CREATE OR REPLACE FUNCTION public.central_submit_atomic(p_hash text, p_type text, p_item uuid, p_quantity integer, p_reason text, p_detail text, p_replacement uuid, p_unused boolean, p_desired text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE l record; e jsonb; s record; i record; p record; found_id uuid; td record; qty numeric; approved boolean; trusted boolean; why text; rid uuid; newsku text; newsize text; req boolean; wish text; g timestamptz;
BEGIN
IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
wish:=nullif(trim(coalesce(p_desired,'')),'');
IF p_type NOT IN ('troca','devolucao') OR p_reason NOT IN ('tamanho','defeito','nao_gostou','produto_errado','outro') OR p_quantity IS NULL OR p_quantity<1 OR p_quantity>100 OR length(coalesce(p_detail,''))>1000 OR length(trim(coalesce(p_detail,'')))<3 OR p_type='devolucao' AND p_replacement IS NOT NULL OR length(coalesce(wish,''))>200 THEN RETURN jsonb_build_object('error','Confira os dados da solicitação.'); END IF;
IF p_type='devolucao' THEN wish:=NULL; END IF;
SELECT coalesce((SELECT central_require_product_choice FROM support_settings WHERE id=true),true) INTO req;
IF p_type='troca' AND NOT req THEN p_replacement:=NULL; ELSE wish:=NULL; END IF;
SELECT * INTO l FROM support_links WHERE token_hash=p_hash AND request_type=p_type AND revoked_at IS NULL AND expires_at>now() FOR UPDATE;
IF NOT FOUND THEN RETURN NULL; END IF;
e:=check_exchange_eligibility(l.order_ref,p_type);
IF e->>'sale_id' IS NULL THEN RETURN NULL; END IF;
SELECT * INTO s FROM pos_sales WHERE id=(e->>'sale_id')::uuid FOR UPDATE;
SELECT * INTO i FROM pos_sale_items WHERE id=p_item AND sale_id=s.id;
IF NOT FOUND OR p_quantity>i.quantity THEN RETURN jsonb_build_object('error','Confira o item e a quantidade.'); END IF;
SELECT id INTO found_id FROM exchange_requests WHERE sale_id=s.id AND status NOT IN ('concluido','cancelado','recusado') AND (original_item_id=i.id OR original_item_id IS NULL AND product_sku=i.sku) ORDER BY created_at LIMIT 1;
IF found_id IS NOT NULL THEN RETURN jsonb_build_object('id',found_id,'existing',true); END IF;
SELECT t.id,t.codigo_devolucao INTO td FROM trocas_devolucoes t JOIN trocas_devolucoes_itens ti ON ti.troca_devolucao_id=t.id AND ti.direcao='devolvido' WHERE t.pedido_original_id=s.id AND t.status NOT IN ('concluida','cancelada') AND (ti.sku=i.sku OR ti.barcode IS NOT NULL AND ti.barcode=i.barcode) LIMIT 1;
IF td.id IS NOT NULL THEN RETURN jsonb_build_object('existing',true,'legacy_code',td.codigo_devolucao,'status','em_andamento'); END IF;
SELECT coalesce(delivered_source IN ('carrier','retirada') AND delivered_at<=now(),false) INTO trusted FROM shipment_simulations WHERE sale_id=s.id AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;
g:=CASE WHEN trusted IS TRUE THEN NULL ELSE public.central_ship_guarantee(s.id) END;
approved:=coalesce((e->>'eligible'='eligible' AND trusted IS TRUE OR g IS NOT NULL) AND p_unused IS TRUE AND s.status_cancelamento IS DISTINCT FROM 'cancelado' AND s.status NOT IN ('cancelled','refunded'),false);
why:=CASE WHEN trusted IS NOT TRUE AND g IS NULL THEN 'Ainda precisamos confirmar a data de entrega com a transportadora.' WHEN e->>'eligible'<>'eligible' AND g IS NULL THEN 'O prazo precisa ser analisado por um atendente.' WHEN NOT p_unused THEN 'Um atendente precisa conferir as condições do produto.' ELSE 'Precisamos conferir a situação do pedido.' END;
IF p_type='troca' THEN
IF NOT req THEN
  IF approved THEN why:='Cliente não escolheu o produto: escolha e separe o produto'; END IF;
  approved:=false;
ELSIF p_replacement IS NULL THEN approved:=false; why:='Um atendente ajudará a escolher o produto da troca.';
ELSE
SELECT * INTO p FROM pos_products WHERE id=p_replacement FOR UPDATE;
IF NOT FOUND OR p.store_id IS DISTINCT FROM s.store_id THEN RETURN jsonb_build_object('error','Este produto não está disponível. Escolha novamente.'); END IF;
SELECT coalesce(sum(replacement_reserved_quantity),0) INTO qty FROM exchange_requests WHERE replacement_product_id=p.id AND status NOT IN ('concluido','cancelado','recusado');
IF p.stock-qty<p_quantity AND get_restock_mode(p.sku)='nao_oferecer' THEN RETURN jsonb_build_object('error','Este tamanho acabou. Escolha outra opção ou peça ajuda ao atendente.'); END IF;
IF p.stock-qty<p_quantity OR p.price IS DISTINCT FROM i.unit_price THEN approved:=false; why:='A disponibilidade ou a diferença entre os produtos precisa de conferência da equipe.'; END IF;
newsku:=p.sku; newsize:=p.size;
END IF; END IF;
INSERT INTO exchange_requests(phone,customer_name,order_ref,sale_id,request_type,channel_origin,original_item_id,requested_quantity,product_name,product_sku,product_size,reason_category,customer_verbatim,status,auto_approved,requires_human_review,escalated_reason,eligibility,eligibility_reason,delivered_at_used,delivered_source,deadline_at,replacement_product_id,new_sku,new_variant_id,desired_size,replacement_reserved_quantity,customer_product_request)
VALUES(coalesce(s.customer_phone,l.customer_phone,''),s.customer_name,l.order_ref,s.id,p_type,'site',i.id,p_quantity,i.product_name,i.sku,i.size,p_reason::exchange_reason_category,p_detail,CASE WHEN approved THEN 'aprovado'::exchange_status ELSE 'escalado'::exchange_status END,approved,NOT approved,CASE WHEN NOT approved THEN why END,CASE WHEN approved THEN 'eligible' ELSE 'needs_human' END,CASE WHEN approved AND g IS NOT NULL THEN 'Prazo garantido pela data de envio (envio + 7 dias)' ELSE why END,(e->>'delivered_at')::timestamptz,CASE WHEN trusted IS TRUE THEN e->>'delivered_source' ELSE NULL END,coalesce((e->>'deadline_at')::timestamptz,g),p_replacement,newsku,p_replacement::text,newsize,CASE WHEN p_replacement IS NOT NULL THEN p_quantity ELSE 0 END,wish) RETURNING id INTO rid;
IF l.is_test THEN UPDATE exchange_requests SET is_test=true WHERE id=rid; END IF;
UPDATE support_links SET used_at=coalesce(used_at,now()),submitted_request_id=coalesce(submitted_request_id,rid) WHERE id=l.id;
RETURN jsonb_build_object('id',rid,'status',CASE WHEN approved THEN 'aprovado' ELSE 'escalado' END,'reason',CASE WHEN NOT approved THEN why END,'existing',false);
END $function$;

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
END $function$;
