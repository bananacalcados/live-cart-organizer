DO $$ DECLARE d text; BEGIN
 d:=pg_get_functiondef('public.purchase_ban_resolve(jsonb,uuid,uuid)'::regprocedure);
 d:=replace(d,'id::text=p->>''pos_customer_id''','id=nullif(p->>''pos_customer_id'','''')::uuid');
 d:=replace(d,'id::text=p->>''legacy_id''','id=nullif(p->>''legacy_id'','''')::uuid');
 d:=replace(d,'id::text=coalesce(p->>''unified_id'',p->>''customer_unified_id'')','id=nullif(coalesce(p->>''unified_id'',p->>''customer_unified_id''),'''')::uuid'); EXECUTE d;
 d:=pg_get_functiondef('public.purchase_ban_collect(jsonb)'::regprocedure);
 d:=replace(d,'u.id::text=coalesce(p->>''unified_id'',p->>''customer_unified_id'')','u.id=nullif(coalesce(p->>''unified_id'',p->>''customer_unified_id''),'''')::uuid');
 d:=replace(d,'c.id::text=p->>''legacy_id''','c.id=nullif(p->>''legacy_id'','''')::uuid'); d:=replace(d,'c.id::text=p->>''pos_customer_id''','c.id=nullif(p->>''pos_customer_id'','''')::uuid');
 d:=replace(d,'regexp_replace(coalesce(c.cpf,''''),''\D'','''',''g'')=cp','c.cpf IS NOT NULL AND regexp_replace(c.cpf,''\D'','''',''g'')=cp');
 d:=replace(d,'lower(regexp_replace(u.instagram_handle,''^@'',''''))=ig','u.instagram_handle IS NOT NULL AND lower(u.instagram_handle) IN (ig,''@''||ig)'); EXECUTE d;
END $$;
CREATE INDEX IF NOT EXISTS purchase_ban_pos_customer_phone ON public.pos_customers(right(regexp_replace(coalesce(whatsapp,''),'\D','','g'),8));
CREATE FUNCTION public.purchase_ban_postsale(p_sale_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM public.trocas_devolucoes t JOIN public.pos_sales o ON o.id=t.pedido_original_id WHERE (t.pedido_novo_id=p_sale_id OR t.diferenca_venda_id=p_sale_id) AND t.status::text<>'cancelada' AND (o.status='completed' OR o.paid_at IS NOT NULL));
$$;
REVOKE ALL ON FUNCTION public.purchase_ban_postsale(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_postsale(uuid) TO service_role;
CREATE FUNCTION public.purchase_ban_assert(p_identity jsonb DEFAULT '{}'::jsonb,p_order_id uuid DEFAULT NULL,p_sale_id uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE bid uuid; b record;
BEGIN
 IF p_sale_id IS NOT NULL AND public.purchase_ban_postsale(p_sale_id) THEN RETURN; END IF;
 bid:=public.purchase_ban_find(public.purchase_ban_resolve(p_identity,p_order_id,p_sale_id)); IF bid IS NULL THEN RETURN; END IF;
 IF public.is_team_member(auth.uid()) THEN SELECT * INTO b FROM public.customer_purchase_bans WHERE id=bid;
 RAISE EXCEPTION 'Cliente BANIDO de compras — motivo: % (banido por % em %)',b.reason,b.banned_by_name,to_char(b.banned_at AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY') USING ERRCODE='P0001'; END IF;
 RAISE EXCEPTION 'Não foi possível concluir este pedido. Fale com a loja.' USING ERRCODE='P0001';
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_assert(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_assert(jsonb,uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.orders_block_banned_customer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN PERFORM public.purchase_ban_assert(jsonb_build_object('legacy_id',NEW.customer_id,'unified_id',NEW.customer_unified_id)); RETURN NEW; END $$;
CREATE FUNCTION public.purchase_ban_order_commercial_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT (coalesce(OLD.is_paid,false) OR coalesce(OLD.paid_externally,false)) THEN
 PERFORM public.purchase_ban_assert(jsonb_build_object('legacy_id',OLD.customer_id,'unified_id',OLD.customer_unified_id),OLD.id);
 PERFORM public.purchase_ban_assert(jsonb_build_object('legacy_id',NEW.customer_id,'unified_id',NEW.customer_unified_id)); END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_order_commercial_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_order_commercial_guard() TO service_role;
CREATE TRIGGER purchase_ban_order_commercial BEFORE UPDATE OF products,customer_unified_id,voucher_id,cashback_id ON public.orders FOR EACH ROW WHEN(OLD.products IS DISTINCT FROM NEW.products OR OLD.customer_unified_id IS DISTINCT FROM NEW.customer_unified_id OR OLD.voucher_id IS DISTINCT FROM NEW.voucher_id OR OLD.cashback_id IS DISTINCT FROM NEW.cashback_id) EXECUTE FUNCTION public.purchase_ban_order_commercial_guard();
CREATE FUNCTION public.purchase_ban_sale_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE t record; o record; ident jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (OLD.status='completed' OR OLD.paid_at IS NOT NULL) THEN RETURN NEW; END IF;
 IF public.purchase_ban_postsale(NEW.id) THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND NEW.total=0 AND NEW.payment_details->>'exchange_replacement'='true' AND coalesce(NEW.payment_details->>'troca_id','') ~ '^[0-9a-f-]{36}$' THEN
 SELECT * INTO t FROM public.trocas_devolucoes WHERE id=(NEW.payment_details->>'troca_id')::uuid;
 IF FOUND AND t.pedido_novo_id IS NULL AND t.tipo::text='troca' AND t.status::text IN ('iniciada','aguardando_retorno','recebido_conferencia') THEN
 SELECT * INTO o FROM public.pos_sales WHERE id=t.pedido_original_id;
 IF FOUND AND (o.status='completed' OR o.paid_at IS NOT NULL) AND o.customer_id IS NOT DISTINCT FROM NEW.customer_id AND o.customer_unified_id IS NOT DISTINCT FROM NEW.customer_unified_id AND o.customer_phone IS NOT DISTINCT FROM NEW.customer_phone THEN RETURN NEW; END IF; END IF; END IF;
 IF TG_OP='INSERT' AND NEW.source_order_id IS NOT NULL THEN SELECT * INTO o FROM public.orders WHERE id=NEW.source_order_id;
 IF FOUND AND (o.is_paid OR o.paid_externally) THEN RETURN NEW; END IF; END IF;
 ident:=to_jsonb(NEW)||jsonb_build_object('pos_customer_id',NEW.customer_id,'unified_id',NEW.customer_unified_id);
 PERFORM public.purchase_ban_assert(ident,NULL,CASE WHEN TG_OP='UPDATE' THEN NEW.id ELSE NULL END);
 IF TG_OP='UPDATE' THEN PERFORM public.purchase_ban_assert(to_jsonb(OLD)||jsonb_build_object('pos_customer_id',OLD.customer_id,'unified_id',OLD.customer_unified_id),NULL,OLD.id); END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_sale_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_sale_guard() TO service_role;
CREATE TRIGGER purchase_ban_sale_insert BEFORE INSERT ON public.pos_sales FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_sale_guard();
CREATE TRIGGER purchase_ban_sale_commercial BEFORE UPDATE OF customer_id,customer_unified_id,customer_phone,customer_cpf,customer_email,total,voucher_id,cashback_id ON public.pos_sales FOR EACH ROW WHEN(OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.customer_unified_id IS DISTINCT FROM NEW.customer_unified_id OR OLD.customer_phone IS DISTINCT FROM NEW.customer_phone OR OLD.customer_cpf IS DISTINCT FROM NEW.customer_cpf OR OLD.customer_email IS DISTINCT FROM NEW.customer_email OR NEW.total>OLD.total OR OLD.voucher_id IS DISTINCT FROM NEW.voucher_id OR OLD.cashback_id IS DISTINCT FROM NEW.cashback_id) EXECUTE FUNCTION public.purchase_ban_sale_guard();
CREATE FUNCTION public.purchase_ban_item_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s record;
BEGIN SELECT * INTO s FROM public.pos_sales WHERE id=NEW.sale_id;
 IF FOUND AND s.status<>'completed' AND s.paid_at IS NULL AND NOT public.purchase_ban_postsale(s.id) THEN PERFORM public.purchase_ban_assert('{}',NULL,s.id); END IF; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_item_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_item_guard() TO service_role;
CREATE TRIGGER purchase_ban_item_insert BEFORE INSERT ON public.pos_sale_items FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_item_guard();
CREATE TRIGGER purchase_ban_item_increase BEFORE UPDATE OF sale_id,quantity,unit_price ON public.pos_sale_items FOR EACH ROW WHEN(OLD.sale_id IS DISTINCT FROM NEW.sale_id OR NEW.quantity>OLD.quantity OR NEW.unit_price>OLD.unit_price) EXECUTE FUNCTION public.purchase_ban_item_guard();
CREATE FUNCTION public.purchase_ban_capture_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=to_jsonb(NEW); oid uuid; sid uuid;
BEGIN oid:=nullif(p->>'order_id','')::uuid; sid:=nullif(p->>'sale_id','')::uuid;
 IF oid IS NOT NULL OR sid IS NOT NULL THEN PERFORM public.purchase_ban_assert('{}',oid,sid); END IF; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_capture_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_capture_guard() TO service_role;
CREATE TRIGGER purchase_ban_split_insert BEFORE INSERT ON public.payment_splits FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_capture_guard();
CREATE TRIGGER purchase_ban_point_insert BEFORE INSERT ON public.point_payment_intents FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_capture_guard();
CREATE TRIGGER purchase_ban_paypal_insert BEFORE INSERT ON public.paypal_payments FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_capture_guard();
CREATE TRIGGER purchase_ban_attempt_insert BEFORE INSERT ON public.pos_checkout_attempts FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_capture_guard();
CREATE FUNCTION public.purchase_ban_selfservice_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN PERFORM public.purchase_ban_assert(to_jsonb(NEW)); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_selfservice_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_selfservice_guard() TO service_role;
CREATE TRIGGER purchase_ban_access_insert BEFORE INSERT ON public.live_selfservice_accesses FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_selfservice_guard();
CREATE TRIGGER purchase_ban_access_identity BEFORE UPDATE OF entered_phone,confirmed_phone,instagram ON public.live_selfservice_accesses FOR EACH ROW WHEN(OLD.entered_phone IS DISTINCT FROM NEW.entered_phone OR OLD.confirmed_phone IS DISTINCT FROM NEW.confirmed_phone OR OLD.instagram IS DISTINCT FROM NEW.instagram) EXECUTE FUNCTION public.purchase_ban_selfservice_guard();
