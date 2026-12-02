DO $$ DECLARE d text; BEGIN
 d:=pg_get_functiondef('public.purchase_ban_keys(jsonb)'::regprocedure);
 d:=replace(d,'''instagram_user_id'',''ig_user_id'',''igsid''','''instagram_user_id'',''ig_user_id'',''igsid''');
 d:=replace(d,'UNION ALL SELECT ''unified_id''','UNION ALL SELECT ''instagram_id'',jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->''previous_ig_user_ids'')=''array'' THEN p->''previous_ig_user_ids'' ELSE ''[]''::jsonb END) UNION ALL SELECT ''unified_id'''); EXECUTE d;
 d:=pg_get_functiondef('public.purchase_ban_collect(jsonb)'::regprocedure);
 d:=replace(d,') all_rows;', 'UNION ALL SELECT to_jsonb(l) FROM public.instagram_user_links l WHERE lower(l.username) IN (SELECT k.value FROM jsonb_array_elements(coalesce(result,''[]''::jsonb)) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k WHERE k.kind=''instagram'') ) all_rows;');
 -- Existing rows are enriched below from the actual collected identities, not an uninitialized accumulator.
END $$;
CREATE FUNCTION public.purchase_ban_inherit_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=to_jsonb(NEW); prev jsonb:='{}'; bid uuid; b record; added int;
BEGIN
 IF pg_trigger_depth()>3 THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='customers' THEN p:=p||jsonb_build_object('legacy_id',NEW.id); END IF;
 IF TG_TABLE_NAME='customers_unified' THEN p:=p||jsonb_build_object('unified_id',NEW.id); END IF;
 IF TG_TABLE_NAME='pos_customers' THEN p:=p||jsonb_build_object('pos_customer_id',NEW.id); END IF;
 IF TG_TABLE_NAME='customer_registrations' THEN p:=public.purchase_ban_resolve(p,NULL, NULL)||jsonb_build_object('legacy_id',NEW.customer_id); END IF;
 IF TG_OP='UPDATE' THEN prev:=to_jsonb(OLD); END IF;
 bid:=coalesce(public.purchase_ban_find(p),public.purchase_ban_find(prev)); IF bid IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO b FROM public.customer_purchase_bans WHERE id=bid;
 INSERT INTO public.customer_purchase_ban_identifiers(ban_id,kind,value) SELECT bid,k.kind,k.value FROM public.purchase_ban_keys(p) k ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS added=ROW_COUNT;
 IF added>0 THEN INSERT INTO public.customer_purchase_ban_log(ban_id,action,reason,details) VALUES(bid,'identifier_inherited',b.reason,jsonb_build_object('source',TG_TABLE_NAME,'row_id',p->>'id','count',added)); END IF;
 IF TG_TABLE_NAME='customers' THEN UPDATE public.customers SET is_banned=true,ban_reason=b.reason WHERE id=NEW.id AND (is_banned IS DISTINCT FROM true OR ban_reason IS DISTINCT FROM b.reason); END IF;
 IF TG_TABLE_NAME='customers_unified' THEN UPDATE public.customers_unified SET is_banned=true,ban_reason=b.reason WHERE id=NEW.id AND (is_banned IS DISTINCT FROM true OR ban_reason IS DISTINCT FROM b.reason); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_inherit_identity() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_inherit_identity() TO service_role;
CREATE TRIGGER purchase_ban_customer_identity_insert AFTER INSERT ON public.customers FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_customer_identity_update AFTER UPDATE OF whatsapp,instagram_handle,is_banned ON public.customers FOR EACH ROW WHEN(OLD.whatsapp IS DISTINCT FROM NEW.whatsapp OR OLD.instagram_handle IS DISTINCT FROM NEW.instagram_handle OR OLD.is_banned IS DISTINCT FROM NEW.is_banned) EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_unified_identity_insert AFTER INSERT ON public.customers_unified FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_unified_identity_update AFTER UPDATE OF phone_e164,previous_phones,cpf,email,instagram_handle,instagram_user_id,merged_into_id,is_banned ON public.customers_unified FOR EACH ROW WHEN(OLD.phone_e164 IS DISTINCT FROM NEW.phone_e164 OR OLD.previous_phones IS DISTINCT FROM NEW.previous_phones OR OLD.cpf IS DISTINCT FROM NEW.cpf OR OLD.email IS DISTINCT FROM NEW.email OR OLD.instagram_handle IS DISTINCT FROM NEW.instagram_handle OR OLD.instagram_user_id IS DISTINCT FROM NEW.instagram_user_id OR OLD.merged_into_id IS DISTINCT FROM NEW.merged_into_id OR OLD.is_banned IS DISTINCT FROM NEW.is_banned) EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_pos_identity_insert AFTER INSERT ON public.pos_customers FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_pos_identity_update AFTER UPDATE OF whatsapp,previous_whatsapp_numbers,cpf,email ON public.pos_customers FOR EACH ROW WHEN(OLD.whatsapp IS DISTINCT FROM NEW.whatsapp OR OLD.previous_whatsapp_numbers IS DISTINCT FROM NEW.previous_whatsapp_numbers OR OLD.cpf IS DISTINCT FROM NEW.cpf OR OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_ig_identity_insert AFTER INSERT ON public.instagram_user_links FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_ig_identity_update AFTER UPDATE OF username,ig_user_id,previous_ig_user_ids ON public.instagram_user_links FOR EACH ROW WHEN(OLD.username IS DISTINCT FROM NEW.username OR OLD.ig_user_id IS DISTINCT FROM NEW.ig_user_id OR OLD.previous_ig_user_ids IS DISTINCT FROM NEW.previous_ig_user_ids) EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_registration_insert AFTER INSERT ON public.customer_registrations FOR EACH ROW EXECUTE FUNCTION public.purchase_ban_inherit_identity();
CREATE TRIGGER purchase_ban_registration_update AFTER UPDATE OF customer_id,whatsapp,cpf,email ON public.customer_registrations FOR EACH ROW WHEN(OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.whatsapp IS DISTINCT FROM NEW.whatsapp OR OLD.cpf IS DISTINCT FROM NEW.cpf OR OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION public.purchase_ban_inherit_identity();

CREATE FUNCTION public.purchase_ban_credit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=to_jsonb(NEW); sid uuid; oid uuid;
BEGIN
 sid:=nullif(p->>'used_sale_id','')::uuid; oid:=nullif(p->>'used_order_id','')::uuid;
 IF TG_TABLE_NAME='vouchers' AND p->>'used_exchange_id' IS NOT NULL THEN RETURN NEW; END IF;
 IF sid IS NOT NULL OR oid IS NOT NULL THEN PERFORM public.purchase_ban_assert('{}',oid,sid);
 ELSE PERFORM public.purchase_ban_assert(p); END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_credit_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_credit_guard() TO service_role;
CREATE TRIGGER purchase_ban_cashback_consume BEFORE UPDATE OF is_used,used_sale_id ON public.internal_cashback FOR EACH ROW WHEN((NEW.is_used AND NOT OLD.is_used) OR (NEW.used_sale_id IS NOT NULL AND OLD.used_sale_id IS DISTINCT FROM NEW.used_sale_id)) EXECUTE FUNCTION public.purchase_ban_credit_guard();
CREATE TRIGGER purchase_ban_voucher_consume BEFORE UPDATE OF saldo,used_sale_id,used_order_id ON public.vouchers FOR EACH ROW WHEN(NEW.saldo<OLD.saldo OR (NEW.used_sale_id IS NOT NULL AND OLD.used_sale_id IS DISTINCT FROM NEW.used_sale_id) OR (NEW.used_order_id IS NOT NULL AND OLD.used_order_id IS DISTINCT FROM NEW.used_order_id)) EXECUTE FUNCTION public.purchase_ban_credit_guard();

CREATE FUNCTION public.customer_purchase_ban_open_work(p_ban_id uuid,p_limit integer DEFAULT 50,p_offset integer DEFAULT 0) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') INTO result FROM (
 SELECT 'order' kind,o.id::text id,o.created_at,o.stage status FROM public.orders o WHERE NOT(o.is_paid OR o.paid_externally) AND o.stage NOT IN ('cancelado','cancelled') AND (o.customer_id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='legacy_id') OR o.customer_unified_id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='unified_id'))
 UNION ALL SELECT 'sale',s.id::text,s.created_at,s.status FROM public.pos_sales s WHERE s.status NOT IN ('completed','cancelled') AND s.paid_at IS NULL AND (s.customer_id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='pos_customer_id') OR s.customer_unified_id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='unified_id') OR s.phone_suffix8 IN (SELECT value FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='phone'))
 UNION ALL SELECT 'vip_group',g.group_id,g.joined_at,g.instance_id FROM public.whatsapp_group_members g WHERE g.left_at IS NULL AND right(g.phone,8) IN (SELECT value FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='phone')
 ORDER BY created_at DESC,id LIMIT greatest(1,least(p_limit,200)) OFFSET greatest(p_offset,0)
 ) a; RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.customer_purchase_ban_open_work(uuid,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.customer_purchase_ban_open_work(uuid,integer,integer) TO authenticated,service_role;
CREATE FUNCTION public.purchase_ban_marketing_keys(p_limit integer DEFAULT 200,p_offset integer DEFAULT 0) RETURNS TABLE(phone_suffix8 text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT DISTINCT i.value FROM public.customer_purchase_ban_identifiers i JOIN public.customer_purchase_bans b ON b.id=i.ban_id WHERE b.active AND i.kind='phone' ORDER BY i.value LIMIT greatest(1,least(p_limit,200)) OFFSET greatest(p_offset,0);
$$;
REVOKE ALL ON FUNCTION public.purchase_ban_marketing_keys(integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_marketing_keys(integer,integer) TO service_role;
