CREATE OR REPLACE FUNCTION public.purchase_ban_blocked(p_identity jsonb DEFAULT '{}'::jsonb,p_order_id uuid DEFAULT NULL,p_sale_id uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT CASE WHEN p_sale_id IS NOT NULL AND public.purchase_ban_postsale(p_sale_id) THEN false ELSE public.purchase_ban_find(public.purchase_ban_resolve(p_identity,p_order_id,p_sale_id)) IS NOT NULL END;
$$;
DROP TRIGGER purchase_ban_attempt_insert ON public.pos_checkout_attempts;
CREATE OR REPLACE FUNCTION public.purchase_ban_capture_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=to_jsonb(NEW); oid uuid; sid uuid;
BEGIN
 IF coalesce(p->>'order_id','') ~ '^[0-9a-f-]{36}$' THEN oid:=(p->>'order_id')::uuid; END IF;
 IF coalesce(p->>'sale_id','') ~ '^[0-9a-f-]{36}$' THEN sid:=(p->>'sale_id')::uuid; END IF;
 IF oid IS NOT NULL OR sid IS NOT NULL THEN PERFORM public.purchase_ban_assert('{}',oid,sid); END IF; RETURN NEW;
END $$;
DO $$ DECLARE d text; BEGIN
 d:=pg_get_functiondef('public.purchase_ban_save_internal(jsonb,text,text,uuid,text,text)'::regprocedure);
 d:=replace(d,'SELECT b.id INTO bid', 'identities:=identities||coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM public.instagram_user_links l WHERE lower(l.username) IN (SELECT k.value FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k WHERE k.kind=''instagram'')),''[]''::jsonb); SELECT b.id INTO bid'); EXECUTE d;
 d:=pg_get_functiondef('public.purchase_ban_inherit_identity()'::regprocedure);
 d:=replace(d,'IF bid IS NULL THEN RETURN NEW; END IF;', 'IF bid IS NULL AND TG_TABLE_NAME=''customers'' AND p->>''is_banned''=''true'' THEN PERFORM public.purchase_ban_save_internal(p,''outro'',coalesce(nullif(p->>''ban_reason'',''''),''Banimento automático anterior''),auth.uid(),''Banimento automático'',''legacy_auto''); RETURN NEW; END IF; IF bid IS NULL THEN RETURN NEW; END IF;'); EXECUTE d;
 d:=pg_get_functiondef('public.pay_order_with_voucher(uuid)'::regprocedure);
 d:=replace(d,'if v_order.stage = ''cancelled''', 'perform public.purchase_ban_assert(''{}'',p_order_id,NULL); if v_order.stage = ''cancelled'''); EXECUTE d;
 d:=pg_get_functiondef('public.purchase_ban_sale_guard()'::regprocedure);
 d:=replace(d,'ident:=to_jsonb(NEW)', 'IF TG_OP=''INSERT'' AND NEW.payment_details->>''link_origin''=''troca_diferenca'' AND coalesce(NEW.payment_details->>''troca_id'','''') ~ ''^[0-9a-f-]{36}$'' THEN SELECT * INTO t FROM public.trocas_devolucoes WHERE id=(NEW.payment_details->>''troca_id'')::uuid; IF FOUND AND t.pedido_novo_id IS NOT NULL AND t.status::text IN (''iniciada'',''aguardando_retorno'',''recebido_conferencia'') THEN SELECT * INTO o FROM public.pos_sales WHERE id=t.pedido_original_id; IF FOUND AND (o.status=''completed'' OR o.paid_at IS NOT NULL) AND NEW.customer_id IS NOT DISTINCT FROM o.customer_id AND NEW.customer_unified_id IS NOT DISTINCT FROM o.customer_unified_id AND NEW.customer_phone IS NOT DISTINCT FROM o.customer_phone AND NEW.shipping_cost BETWEEN 0 AND 500 AND NEW.total = greatest(0,coalesce(t.valor_reposicao,0)-coalesce(t.valor_devolvido,0))+NEW.shipping_cost THEN RETURN NEW; END IF; END IF; END IF; ident:=to_jsonb(NEW)'); EXECUTE d;
END $$;
CREATE OR REPLACE FUNCTION public.purchase_ban_postsale(p_sale_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM public.pos_sales s JOIN public.trocas_devolucoes t ON (t.pedido_novo_id=s.id OR t.diferenca_venda_id=s.id OR (s.payment_details->>'troca_id'=t.id::text AND s.payment_details->>'link_origin'='troca_diferenca' AND t.pedido_novo_id IS NOT NULL AND s.total=greatest(0,coalesce(t.valor_reposicao,0)-coalesce(t.valor_devolvido,0))+coalesce(s.shipping_cost,0))) JOIN public.pos_sales o ON o.id=t.pedido_original_id WHERE s.id=p_sale_id AND t.status::text<>'cancelada' AND (o.status='completed' OR o.paid_at IS NOT NULL) AND s.customer_id IS NOT DISTINCT FROM o.customer_id AND s.customer_unified_id IS NOT DISTINCT FROM o.customer_unified_id);
$$;
CREATE OR REPLACE FUNCTION public.purchase_ban_credit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=to_jsonb(NEW); sid uuid; oid uuid;
BEGIN
 sid:=nullif(p->>'used_sale_id','')::uuid; oid:=nullif(p->>'used_order_id','')::uuid;
 -- Actual settlement consumes a previously reserved credit: never reject the provider observation.
 IF oid IS NOT NULL AND EXISTS(SELECT 1 FROM public.orders WHERE id=oid AND (is_paid OR paid_externally)) THEN RETURN NEW; END IF;
 IF sid IS NOT NULL AND EXISTS(SELECT 1 FROM public.pos_sales WHERE id=sid AND (status='completed' OR paid_at IS NOT NULL)) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='vouchers' AND p->>'used_exchange_id' IS NOT NULL AND EXISTS(SELECT 1 FROM public.trocas_devolucoes t JOIN public.pos_sales o ON o.id=t.pedido_original_id WHERE t.id::text=p->>'used_exchange_id' AND (o.status='completed' OR o.paid_at IS NOT NULL)) THEN RETURN NEW; END IF;
 IF sid IS NOT NULL OR oid IS NOT NULL THEN PERFORM public.purchase_ban_assert('{}',oid,sid); ELSE PERFORM public.purchase_ban_assert(p); END IF; RETURN NEW;
END $$;
