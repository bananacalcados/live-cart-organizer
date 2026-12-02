ALTER TABLE public.support_links ADD COLUMN IF NOT EXISTS group_sale_ids uuid[];
ALTER TABLE public.exchange_requests ADD COLUMN IF NOT EXISTS group_key text;
CREATE INDEX IF NOT EXISTS exchange_requests_group_key_idx ON public.exchange_requests(group_key) WHERE group_key IS NOT NULL;
ALTER TABLE public.correios_reverse_shipments ADD COLUMN IF NOT EXISTS group_parent_id uuid;
CREATE INDEX IF NOT EXISTS correios_reverse_group_parent_idx ON public.correios_reverse_shipments(group_parent_id) WHERE group_parent_id IS NOT NULL;
ALTER TABLE public.support_auto_suggestions ADD COLUMN IF NOT EXISTS link_groups jsonb;
COMMENT ON COLUMN public.support_links.group_sale_ids IS 'Pedidos do mesmo envio (mesmo pacote) atendidos por um único link da Central';
COMMENT ON COLUMN public.correios_reverse_shipments.group_parent_id IS 'Reversa agrupada: linha de outra venda que compartilha o código da reversa principal (tem a própria nota de devolução)';

CREATE OR REPLACE FUNCTION public.support_shipment_group(p_sale uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT array_agg(x.id ORDER BY x.created_at, x.id)
  FROM public.pos_sales s JOIN public.pos_sales x ON x.phone_suffix8=s.phone_suffix8
   AND ((s.expedition_group_id IS NOT NULL AND x.expedition_group_id=s.expedition_group_id) OR (nullif(s.tracking_code,'') IS NOT NULL AND x.tracking_code=s.tracking_code) OR x.id=s.id)
  WHERE s.id=p_sale AND s.phone_suffix8 IS NOT NULL AND coalesce(x.sales_channel,'') IN ('site','live','link_online','whatsapp')
    AND x.status NOT IN ('cancelled','refunded') AND x.status_cancelamento IS DISTINCT FROM 'cancelado'
$$;
REVOKE ALL ON FUNCTION public.support_shipment_group(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_shipment_group(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._central_group_delivery(p_sales uuid[])
RETURNS TABLE(delivered_at timestamptz, delivered_source text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT ss.delivered_at, ss.delivered_source FROM public.shipment_simulations ss
  WHERE ss.sale_id=ANY(p_sales) AND ss.delivered_source IN ('carrier','retirada') AND ss.delivered_at<=now()
  ORDER BY ss.delivered_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public._central_group_delivery(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._central_group_delivery(uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.create_support_group_link(p_sale_ids uuid[], p_request_type text, p_created_by_kind text, p_customer_phone text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','extensions' AS $$
DECLARE v_group uuid[]; v_sales uuid[]; v_token text; v_id uuid; v_exp timestamptz; v_test boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT (has_role(auth.uid(),'admin') OR has_module_access(auth.uid(),'pos') OR has_module_access(auth.uid(),'expedition')) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_request_type NOT IN ('troca','devolucao') OR p_created_by_kind NOT IN ('ai','agent','system') OR coalesce(array_length(p_sale_ids,1),0) NOT BETWEEN 2 AND 10 THEN RAISE EXCEPTION 'invalid'; END IF;
  v_group:=public.support_shipment_group(p_sale_ids[1]);
  IF v_group IS NULL OR NOT (p_sale_ids <@ v_group) THEN RAISE EXCEPTION 'pedidos de envios diferentes'; END IF;
  SELECT array_agg(x ORDER BY array_position(v_group,x)) INTO v_sales FROM (SELECT DISTINCT unnest(p_sale_ids) x) d;
  v_test:=NOT coalesce((SELECT central_public_enabled FROM public.support_settings WHERE id=true),false);
  v_token:=translate(encode(extensions.gen_random_bytes(32),'base64'),'+/=','-_');
  INSERT INTO support_links(token_hash,order_ref,request_type,created_by_kind,created_by_user,is_test,group_sale_ids,customer_phone)
  VALUES(encode(extensions.digest(v_token,'sha256'),'hex'),v_sales[1]::text,p_request_type,p_created_by_kind,auth.uid(),v_test,v_sales,p_customer_phone)
  RETURNING id,expires_at INTO v_id,v_exp;
  RETURN jsonb_build_object('id',v_id,'token',v_token,'expires_at',v_exp,'is_test',v_test,'group_sale_ids',to_jsonb(v_sales),'url','https://checkout.bananacalcados.com.br/central/'||p_request_type||'/'||v_token);
END $$;
REVOKE ALL ON FUNCTION public.create_support_group_link(uuid[],text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_support_group_link(uuid[],text,text,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._central_group_context(p_link uuid, p_type text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public._central_group_context(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._central_group_context(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.central_submit_group_atomic(p_hash text, p_type text, p_items jsonb, p_reason text, p_detail text, p_unused boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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
    WHEN NOT p_unused OR p_reason NOT IN ('tamanho','nao_gostou') THEN 'Um atendente precisa conferir o motivo e as condições do produto.' END;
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
END $$;
REVOKE ALL ON FUNCTION public.central_submit_group_atomic(text,text,jsonb,text,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.central_submit_group_atomic(text,text,jsonb,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.central_group_reverse_prepare(p_group_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; s record; pc record; sale_ids uuid[]; lead uuid; td uuid; original_key text; sales jsonb:='[]'; d record; sa jsonb; n integer; code text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM 1 FROM exchange_requests WHERE group_key=p_group_key FOR UPDATE;
  SELECT count(*), max(reverse_shipping_code) INTO n, code FROM exchange_requests WHERE group_key=p_group_key;
  IF n=0 THEN RETURN jsonb_build_object('ok',false,'error','Solicitação não encontrada'); END IF;
  IF code IS NOT NULL THEN RETURN jsonb_build_object('ok',true,'existing',true,'reverse_code',code); END IF;
  IF EXISTS(SELECT 1 FROM exchange_requests WHERE group_key=p_group_key AND is_test) THEN RETURN jsonb_build_object('ok',false,'skipped',true); END IF;
  IF NOT coalesce((SELECT central_auto_reverse FROM support_settings WHERE id=true),false) THEN RETURN jsonb_build_object('ok',false,'skipped',true); END IF;
  IF EXISTS(SELECT 1 FROM exchange_requests WHERE group_key=p_group_key AND (status<>'aprovado' OR reverse_shipment_id IS NOT NULL)) THEN RETURN jsonb_build_object('ok',false,'pending',true); END IF;
  SELECT array_agg(DISTINCT sale_id) INTO sale_ids FROM exchange_requests WHERE group_key=p_group_key;
  SELECT * INTO d FROM public._central_group_delivery(public.support_shipment_group(sale_ids[1]));
  IF d.delivered_at IS NULL OR now()>d.delivered_at+interval '7 days' THEN RETURN jsonb_build_object('ok',false,'error','Prazo de entrega do pacote não confirmado'); END IF;
  FOR s IN SELECT p.* FROM pos_sales p WHERE p.id=ANY(sale_ids) ORDER BY p.created_at LOOP
    IF lead IS NULL THEN lead:=s.id; END IF;
    td:=NULL;
    SELECT trocas_devolucoes_id INTO td FROM exchange_requests WHERE group_key=p_group_key AND sale_id=s.id AND trocas_devolucoes_id IS NOT NULL LIMIT 1;
    IF td IS NULL THEN
      original_key:=NULL;
      SELECT f.chave_acesso INTO original_key FROM fiscal_documents f WHERE f.pos_sale_id=s.id AND f.status='authorized' AND f.chave_acesso IS NOT NULL AND f.modelo IN (55,65) AND f.tipo_operacao='saida' ORDER BY f.created_at DESC LIMIT 1;
      SELECT * INTO r FROM exchange_requests WHERE group_key=p_group_key AND sale_id=s.id ORDER BY created_at LIMIT 1;
      INSERT INTO trocas_devolucoes(tipo,loja_origem_id,pedido_original_id,chave_acesso_original,cliente_id,motivo,status,modo_expedicao,origem_canal)
      VALUES(r.request_type::td_tipo,s.store_id,s.id,original_key,s.customer_id,
        CASE r.reason_category::text WHEN 'tamanho' THEN 'tamanho' WHEN 'defeito' THEN 'defeito_avaria' WHEN 'nao_gostou' THEN 'arrependimento' WHEN 'produto_errado' THEN 'erro_expedicao' ELSE 'outro' END::td_motivo,
        'iniciada','aguarda_retorno','site') RETURNING id INTO td;
      INSERT INTO trocas_devolucoes_itens(troca_devolucao_id,direcao,sku,tamanho,barcode,produto_nome,quantidade,valor_unitario,repoe_estoque,estado_estoque)
      SELECT td,'devolvido',i.sku,i.size,i.barcode,i.product_name,e.requested_quantity,coalesce(i.fiscal_unit_price,i.unit_price),true,NULL
      FROM exchange_requests e JOIN pos_sale_items i ON i.id=e.original_item_id WHERE e.group_key=p_group_key AND e.sale_id=s.id;
      UPDATE exchange_requests SET trocas_devolucoes_id=td,updated_at=now() WHERE group_key=p_group_key AND sale_id=s.id;
    END IF;
    sales:=sales||jsonb_build_array(jsonb_build_object('sale_id',s.id,'return_items',
      (SELECT jsonb_agg(jsonb_build_object('sale_item_id',e.original_item_id,'quantidade',e.requested_quantity) ORDER BY e.created_at) FROM exchange_requests e WHERE e.group_key=p_group_key AND e.sale_id=s.id)));
  END LOOP;
  SELECT * INTO s FROM pos_sales WHERE id=lead;
  SELECT * INTO pc FROM pos_customers WHERE id=s.customer_id;
  sa:=coalesce(s.shipping_address,'{}'::jsonb);
  SELECT * INTO r FROM exchange_requests WHERE group_key=p_group_key ORDER BY created_at LIMIT 1;
  RETURN jsonb_build_object('ok',true,'idempotency_key','central-'||p_group_key,'service_code','03301','reason',left(coalesce(r.reason_category::text,'outro'),200),
    'sale_id',lead,'return_items',sales->0->'return_items','extra_sales',coalesce((SELECT jsonb_agg(x ORDER BY o) FROM jsonb_array_elements(sales) WITH ORDINALITY t(x,o) WHERE o>1),'[]'),
    'customer',jsonb_build_object('nome',coalesce(s.customer_name,pc.name,''),'cpf',coalesce(nullif(s.customer_cpf,''),pc.cpf),'telefone',coalesce(s.customer_phone,pc.whatsapp,r.phone),'email',coalesce(s.customer_email,pc.email),
      'cep',coalesce(nullif(sa->>'zip',''),nullif(sa->>'cep',''),pc.cep,s.customer_cep,''),
      'logradouro',coalesce(nullif(sa->>'address1',''),nullif(sa->>'address',''),pc.address,''),
      'numero',coalesce(nullif(sa->>'number',''),pc.address_number,'S/N'),'complemento',coalesce(nullif(sa->>'complement',''),pc.complement),
      'bairro',coalesce(nullif(sa->>'neighborhood',''),nullif(sa->>'address2',''),pc.neighborhood,''),
      'cidade',coalesce(nullif(sa->>'city',''),pc.city,s.customer_city,''),'uf',coalesce(nullif(sa->>'province_code',''),nullif(sa->>'province',''),nullif(sa->>'state',''),pc.state,s.customer_state,'')));
END $$;
REVOKE ALL ON FUNCTION public.central_group_reverse_prepare(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.central_group_reverse_prepare(text) TO service_role;

CREATE OR REPLACE FUNCTION public.central_group_reverse_finish(p_group_key text, p_lead_reverse uuid, p_code text, p_valid_until date, p_error text, p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e record; rv uuid; first boolean:=true; res jsonb; outbox uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  FOR e IN SELECT * FROM exchange_requests WHERE group_key=p_group_key ORDER BY created_at,id LOOP
    rv:=NULL;
    IF p_lead_reverse IS NOT NULL THEN
      SELECT id INTO rv FROM correios_reverse_shipments WHERE (id=p_lead_reverse OR group_parent_id=p_lead_reverse) AND sale_id=e.sale_id ORDER BY (id=p_lead_reverse) DESC LIMIT 1;
    END IF;
    res:=public.central_reverse_finish(e.id,rv,p_code,p_valid_until,p_error,CASE WHEN first THEN p_message END);
    IF first THEN outbox:=nullif(res->>'outbox_id','')::uuid; END IF;
    first:=false;
  END LOOP;
  RETURN jsonb_build_object('ok',p_code IS NOT NULL AND p_error IS NULL,'status',CASE WHEN p_code IS NOT NULL AND p_error IS NULL THEN 'aguardando_postagem' ELSE 'escalado' END,'reverse_code',p_code,'reverse_valid_until',p_valid_until,'outbox_id',outbox);
END $$;
REVOKE ALL ON FUNCTION public.central_group_reverse_finish(text,uuid,text,date,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.central_group_reverse_finish(text,uuid,text,date,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public._support_hold_to_team(p_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s record; moved boolean:=false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO s FROM support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',false,'reason',p_reason); END IF;
  IF s.channel IN ('whatsapp','instagram') THEN moved:=coalesce(public._support_move_to_support_line(s.phone,s.whatsapp_number_id,NULL),false); END IF;
  UPDATE support_auto_suggestions SET reason=p_reason,would_route_support=true,routed_at=coalesce(routed_at,CASE WHEN moved THEN now() END),routed_auto=CASE WHEN moved THEN true ELSE routed_auto END,
    handoff_summary=left(coalesce(handoff_summary||' | ','')||CASE p_reason WHEN 'resposta_repetida' THEN 'A IA ia repetir a mesma resposta; cliente precisa de atendimento humano.' ELSE 'Cliente escreveu de novo e a trava de 1 resposta automática/24h segurou a IA.' END,1000)
  WHERE id=p_id;
  RETURN jsonb_build_object('queued',false,'reason',p_reason,'em_suporte',moved);
END $$;
REVOKE ALL ON FUNCTION public._support_hold_to_team(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._support_hold_to_team(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.central_context(p_hash text, p_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE l record; e jsonb; s record; items jsonb; progress jsonb; trusted boolean; req boolean; simulation jsonb; g timestamptz; needs_date boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO l FROM support_links WHERE token_hash=p_hash AND request_type=p_type AND revoked_at IS NULL AND expires_at>now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF l.group_sale_ids IS NOT NULL THEN RETURN public._central_group_context(l.id, p_type); END IF;
  e:=check_exchange_eligibility(l.order_ref,p_type);
  IF e->>'sale_id' IS NULL THEN RETURN NULL; END IF;
  SELECT id,customer_name,created_at,shipped_at INTO s FROM pos_sales WHERE id=(e->>'sale_id')::uuid;
  SELECT coalesce(delivered_source IN ('carrier','retirada') AND delivered_at<=now(),false) INTO trusted FROM shipment_simulations WHERE sale_id=s.id AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;
  SELECT coalesce((SELECT central_require_product_choice FROM support_settings WHERE id=true),true) INTO req;
  g:=public.central_ship_guarantee(s.id);
  needs_date:=e->>'reason'='sem_data_de_entrega' AND s.shipped_at IS NOT NULL AND now()>s.shipped_at+interval '7 days';
  SELECT test_simulation INTO simulation FROM exchange_requests WHERE id=l.submitted_request_id AND is_test;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'item_id',r.original_item_id,'item_name',r.product_name,'item_size',r.product_size,'status',r.status,'type',r.request_type,'reason',r.escalated_reason,'created_at',r.created_at,
    'reverse_code',coalesce(nullif(r.reverse_shipping_code,''),rv.codigo_objeto),'reverse_valid_until',rv.valid_until) ORDER BY r.created_at),'[]') INTO progress
  FROM exchange_requests r LEFT JOIN correios_reverse_shipments rv ON rv.id=r.reverse_shipment_id AND coalesce(rv.status,'') NOT IN ('cancelada','cancelado','erro')
  WHERE r.sale_id=s.id AND (r.id=l.submitted_request_id OR r.status NOT IN ('concluido','cancelado','recusado'));
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.product_name,'size',i.size,'quantity',i.quantity,
    'open',EXISTS(SELECT 1 FROM exchange_requests x WHERE x.sale_id=s.id AND x.status NOT IN ('concluido','cancelado','recusado') AND (x.original_item_id=i.id OR x.original_item_id IS NULL AND x.product_sku=i.sku))
    OR EXISTS(SELECT 1 FROM trocas_devolucoes t JOIN public.trocas_devolucoes_itens ti ON ti.troca_devolucao_id=t.id AND ti.direcao='devolvido' WHERE t.pedido_original_id=s.id AND t.status NOT IN ('concluida','cancelada') AND (ti.sku=i.sku OR ti.barcode IS NOT NULL AND ti.barcode=i.barcode))) ORDER BY i.created_at,i.id),'[]') INTO items
  FROM pos_sale_items i WHERE i.sale_id=s.id;
  RETURN jsonb_build_object('first_name',split_part(trim(coalesce(s.customer_name,'Cliente')),' ',1),'items',items,'purchased_at',s.created_at,
    'shipped_at',s.shipped_at,'delivered_at',e->'delivered_at','deadline_at',coalesce(e->'deadline_at',to_jsonb(g)),
    'eligibility',CASE WHEN e->>'eligible'='eligible' AND trusted IS TRUE OR g IS NOT NULL THEN 'eligible' ELSE 'needs_human' END,
    'requires_received_date',needs_date,'received_date_min',CASE WHEN needs_date THEN (s.shipped_at AT TIME ZONE 'America/Sao_Paulo')::date END,
    'received_date_max',CASE WHEN needs_date THEN least(((s.shipped_at+interval '10 days') AT TIME ZONE 'America/Sao_Paulo')::date,(now() AT TIME ZONE 'America/Sao_Paulo')::date) END,
    'used',l.used_at IS NOT NULL,'progress',progress,'type',p_type,'require_product_choice',CASE WHEN p_type='troca' THEN req ELSE false END,
    'is_test',l.is_test,'test_simulation',simulation);
END $function$;

CREATE OR REPLACE FUNCTION public.support_suggestion_auto_enqueue(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.support_auto_suggestions%ROWTYPE; st public.support_settings%ROWTYPE; l jsonb; v_text text; v_url text; v_link uuid; v_id uuid; v_last timestamptz; v_base timestamptz; v_delay integer; v_available timestamptz; g_i integer; g_ids uuid[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO st FROM public.support_settings WHERE id=true;
  SELECT * INTO s FROM public.support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'nova' OR s.mode_at_creation<>'auto' OR st.auto_reply_mode<>'auto' OR NOT(s.whatsapp_number_id=ANY(st.auto_reply_instance_ids)) THEN RETURN jsonb_build_object('queued',false,'reason','modo_ou_status'); END IF;
  IF s.decision NOT IN ('enviar_link','conversa') OR length(trim(coalesce(s.suggested_text,'')))<1 THEN RETURN jsonb_build_object('queued',false,'reason','decisao_sem_envio'); END IF;
  IF s.decision='enviar_link' AND (NOT st.central_public_enabled OR s.sale_id IS NULL OR s.link_type NOT IN ('troca','devolucao')) THEN RETURN jsonb_build_object('queued',false,'reason','central_fechada_ou_sem_pedido'); END IF;
  IF s.return_flow_continuation THEN
    IF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending' AND o.claimed_at IS NOT NULL) THEN
      RETURN jsonb_build_object('queued',false,'reason','envio_anterior_em_andamento');
    END IF;
    WITH cancelled AS (
      UPDATE public.support_outbox SET status='cancelled',error='Substituída pela resposta mais recente da cliente'
      WHERE requested_by='assistant_auto' AND phone=s.phone AND whatsapp_number_id=s.whatsapp_number_id AND status='pending' AND claimed_at IS NULL
      RETURNING suggestion_id
    )
    UPDATE public.support_auto_suggestions SET status='ignorada',reason='substituida_por_continuidade'
    WHERE id IN (SELECT suggestion_id FROM cancelled WHERE suggestion_id IS NOT NULL) AND status='nova';
  ELSIF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending') THEN
    RETURN jsonb_build_object('queued',false,'reason','limite_24h_ou_ja_na_fila');
  ELSIF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '24 hours') THEN
    RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo');
  END IF;
  IF s.decision<>'enviar_link' AND EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '7 days' AND trim(o.text)=trim(s.suggested_text)) THEN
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
  v_base:=greatest(now(),coalesce(v_last,v_base,now()));
  v_delay:=floor(random()*(greatest(5,least(coalesce(st.auto_reply_max_delay_s,60),300))-greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300))+1)+greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300)))::integer;
  v_available:=v_base+make_interval(secs=>v_delay);
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,available_at,suggestion_id,link_id)
  VALUES(s.phone,s.whatsapp_number_id,v_text,'assistant_auto','assistant-'||s.id::text,v_available,s.id,v_link)
  ON CONFLICT(idempotency_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('queued',false,'reason','ja_na_fila'); END IF;
  UPDATE public.support_auto_suggestions SET auto_send_after=v_available,sent_link_id=v_link WHERE id=s.id;
  RETURN jsonb_build_object('queued',true,'outbox_id',v_id,'available_at',v_available,'delay_s',v_delay);
END $function$;