CREATE TABLE public.customer_purchase_bans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_unified_id uuid, reason_category text NOT NULL, reason text NOT NULL,
 active boolean NOT NULL DEFAULT true, banned_by uuid, banned_by_name text NOT NULL, banned_at timestamptz NOT NULL DEFAULT now(),
 unbanned_by uuid, unbanned_at timestamptz, unban_reason text, origin text NOT NULL DEFAULT 'staff',
 CONSTRAINT purchase_ban_reason_required CHECK (length(btrim(reason)) >= 3),
 CONSTRAINT purchase_ban_category CHECK(reason_category IN ('fraude','chargeback','cancelamentos','agressao','outro'))
);
GRANT SELECT ON public.customer_purchase_bans TO authenticated;
GRANT ALL ON public.customer_purchase_bans TO service_role;
ALTER TABLE public.customer_purchase_bans ENABLE ROW LEVEL SECURITY;
CREATE POLICY purchase_bans_staff_read ON public.customer_purchase_bans FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));
CREATE INDEX purchase_bans_unified_idx ON public.customer_purchase_bans(customer_unified_id, banned_at DESC);
CREATE TABLE public.customer_purchase_ban_identifiers (
 ban_id uuid NOT NULL REFERENCES public.customer_purchase_bans(id), kind text NOT NULL, value text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(ban_id,kind,value)
);
GRANT SELECT ON public.customer_purchase_ban_identifiers TO authenticated;
GRANT ALL ON public.customer_purchase_ban_identifiers TO service_role;
ALTER TABLE public.customer_purchase_ban_identifiers ENABLE ROW LEVEL SECURITY;
CREATE POLICY purchase_ban_identifiers_staff_read ON public.customer_purchase_ban_identifiers FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));
CREATE INDEX purchase_ban_identifier_lookup ON public.customer_purchase_ban_identifiers(kind,value,ban_id);
CREATE TABLE public.customer_purchase_ban_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ban_id uuid NOT NULL REFERENCES public.customer_purchase_bans(id),
 action text NOT NULL, actor_id uuid, actor_name text, reason text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.customer_purchase_ban_log TO authenticated;
GRANT ALL ON public.customer_purchase_ban_log TO service_role;
ALTER TABLE public.customer_purchase_ban_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY purchase_ban_log_staff_read ON public.customer_purchase_ban_log FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));
CREATE INDEX purchase_ban_log_history ON public.customer_purchase_ban_log(ban_id,created_at DESC);

CREATE FUNCTION public.purchase_ban_keys(p jsonb) RETURNS TABLE(kind text,value text)
LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT DISTINCT k,v FROM (
 SELECT 'phone' k,right(regexp_replace(s,'\D','','g'),8) v FROM (
 SELECT p->>f s FROM unnest(ARRAY['phone','whatsapp','phone_e164','customer_phone','entered_phone','confirmed_phone']) f
 UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->'previous_phones')='array' THEN p->'previous_phones' ELSE '[]'::jsonb END)
 UNION ALL SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(p->'previous_whatsapp_numbers')='array' THEN p->'previous_whatsapp_numbers' ELSE '[]'::jsonb END)
 ) ph WHERE length(regexp_replace(coalesce(s,''),'\D','','g')) BETWEEN 8 AND 13 AND coalesce(s,'') !~ '[@a-zA-Z]'
 UNION ALL SELECT 'cpf',regexp_replace(p->>f,'\D','','g') FROM unnest(ARRAY['cpf','customer_cpf']) f WHERE length(regexp_replace(coalesce(p->>f,''),'\D','','g'))=11
 UNION ALL SELECT 'email',lower(btrim(p->>f)) FROM unnest(ARRAY['email','customer_email']) f WHERE p->>f LIKE '%@%'
 UNION ALL SELECT 'instagram',lower(regexp_replace(btrim(p->>f),'^@','')) FROM unnest(ARRAY['instagram','instagram_handle','username']) f WHERE coalesce(p->>f,'')<>'' AND p->>f NOT LIKE '%@%.%'
 UNION ALL SELECT 'instagram_id',p->>f FROM unnest(ARRAY['instagram_user_id','ig_user_id','igsid']) f WHERE coalesce(p->>f,'')<>''
 UNION ALL SELECT 'unified_id',p->>f FROM unnest(ARRAY['unified_id','customer_unified_id','merged_into_id']) f WHERE coalesce(p->>f,'')<>''
 UNION ALL SELECT 'legacy_id',p->>'legacy_id' WHERE coalesce(p->>'legacy_id','')<>''
 UNION ALL SELECT 'pos_customer_id',p->>'pos_customer_id' WHERE coalesce(p->>'pos_customer_id','')<>''
 ) a WHERE coalesce(v,'')<>'';
$$;
REVOKE ALL ON FUNCTION public.purchase_ban_keys(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_keys(jsonb) TO service_role;

CREATE FUNCTION public.purchase_ban_find(p jsonb) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT b.id FROM public.purchase_ban_keys(p) k JOIN public.customer_purchase_ban_identifiers i ON i.kind=k.kind AND i.value=k.value
 JOIN public.customer_purchase_bans b ON b.id=i.ban_id WHERE b.active ORDER BY b.banned_at,b.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.purchase_ban_find(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_find(jsonb) TO service_role;

CREATE FUNCTION public.purchase_ban_collect(p_identity jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=coalesce(p_identity,'{}'::jsonb); uids uuid[]; cids uuid[]; pcids uuid[]; result jsonb; s8 text; cp text; ig text;
BEGIN
 s8:=right(regexp_replace(coalesce(p->>'phone',p->>'whatsapp',p->>'customer_phone',''),'\D','','g'),8);
 cp:=nullif(regexp_replace(coalesce(p->>'cpf',p->>'customer_cpf',''),'\D','','g'),''); ig:=lower(regexp_replace(coalesce(p->>'instagram',p->>'instagram_handle',''),'^@',''));
 SELECT array_agg(u.id) INTO uids FROM public.customers_unified u WHERE
 (u.id::text=coalesce(p->>'unified_id',p->>'customer_unified_id') OR (length(s8)=8 AND u.phone_suffix8=s8) OR (cp IS NOT NULL AND u.cpf=cp) OR (ig<>'' AND lower(regexp_replace(u.instagram_handle,'^@',''))=ig))
 AND (cp IS NULL OR nullif(u.cpf,'') IS NULL OR u.cpf=cp);
 SELECT array_agg(c.id) INTO cids FROM public.customers c WHERE c.id::text=p->>'legacy_id' OR
 (length(s8)=8 AND right(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),8)=s8) OR (ig<>'' AND lower(regexp_replace(c.instagram_handle,'^@',''))=ig) OR
 c.id IN (SELECT o.customer_id FROM public.orders o WHERE o.customer_unified_id=ANY(coalesce(uids,'{}'::uuid[])));
 SELECT array_agg(c.id) INTO pcids FROM public.pos_customers c WHERE
 (c.id::text=p->>'pos_customer_id' OR (cp IS NOT NULL AND regexp_replace(coalesce(c.cpf,''),'\D','','g')=cp) OR (length(s8)=8 AND right(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),8)=s8) OR c.id IN (SELECT s.customer_id FROM public.pos_sales s WHERE s.customer_unified_id=ANY(coalesce(uids,'{}'::uuid[]))))
 AND (cp IS NULL OR nullif(regexp_replace(coalesce(c.cpf,''),'\D','','g'),'') IS NULL OR regexp_replace(c.cpf,'\D','','g')=cp);
 SELECT jsonb_agg(x) INTO result FROM (
 SELECT p x
 UNION ALL SELECT to_jsonb(u)||jsonb_build_object('unified_id',u.id) FROM public.customers_unified u WHERE u.id=ANY(coalesce(uids,'{}'::uuid[]))
 UNION ALL SELECT to_jsonb(c)||jsonb_build_object('legacy_id',c.id) FROM public.customers c WHERE c.id=ANY(coalesce(cids,'{}'::uuid[]))
 UNION ALL SELECT to_jsonb(c)||jsonb_build_object('pos_customer_id',c.id) FROM public.pos_customers c WHERE c.id=ANY(coalesce(pcids,'{}'::uuid[]))
 UNION ALL SELECT to_jsonb(r) FROM public.customer_registrations r WHERE r.customer_id=ANY(coalesce(cids,'{}'::uuid[])) OR r.order_id IN (SELECT o.id FROM public.orders o WHERE o.customer_id=ANY(coalesce(cids,'{}'::uuid[])) OR o.customer_unified_id=ANY(coalesce(uids,'{}'::uuid[])))
 UNION ALL SELECT to_jsonb(s)||jsonb_build_object('pos_customer_id',s.customer_id) FROM public.pos_sales s WHERE s.customer_id=ANY(coalesce(pcids,'{}'::uuid[])) OR s.customer_unified_id=ANY(coalesce(uids,'{}'::uuid[]))
 ) all_rows;
 RETURN coalesce(result,jsonb_build_array(p));
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_collect(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_collect(jsonb) TO service_role;

CREATE FUNCTION public.purchase_ban_resolve(p_identity jsonb DEFAULT '{}'::jsonb,p_order_id uuid DEFAULT NULL,p_sale_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE p jsonb:=coalesce(p_identity,'{}'::jsonb); o record; s record; c record; r record;
BEGIN
 IF p_order_id IS NOT NULL THEN
 SELECT * INTO o FROM public.orders WHERE id=p_order_id;
 IF FOUND THEN
 p:=p||jsonb_build_object('legacy_id',o.customer_id,'unified_id',o.customer_unified_id);
 SELECT * INTO c FROM public.customers WHERE id=o.customer_id; IF FOUND THEN p:=p||to_jsonb(c); END IF;
 SELECT * INTO r FROM public.customer_registrations WHERE order_id=o.id; IF FOUND THEN p:=p||to_jsonb(r); END IF;
 END IF; END IF;
 IF p_sale_id IS NOT NULL THEN
 SELECT * INTO s FROM public.pos_sales WHERE id=p_sale_id; IF FOUND THEN
 p:=p||to_jsonb(s)||jsonb_build_object('pos_customer_id',s.customer_id,'unified_id',s.customer_unified_id);
 SELECT * INTO c FROM public.pos_customers WHERE id=s.customer_id; IF FOUND THEN p:=p||to_jsonb(c); END IF;
 END IF; END IF;
 IF coalesce(p->>'pos_customer_id','')<>'' THEN SELECT * INTO c FROM public.pos_customers WHERE id::text=p->>'pos_customer_id'; IF FOUND THEN p:=p||to_jsonb(c); END IF; END IF;
 IF coalesce(p->>'legacy_id','')<>'' THEN SELECT * INTO c FROM public.customers WHERE id::text=p->>'legacy_id'; IF FOUND THEN p:=p||to_jsonb(c); END IF; END IF;
 IF coalesce(p->>'unified_id',p->>'customer_unified_id','')<>'' THEN SELECT * INTO c FROM public.customers_unified WHERE id::text=coalesce(p->>'unified_id',p->>'customer_unified_id'); IF FOUND THEN p:=p||to_jsonb(c)||jsonb_build_object('unified_id',c.id); END IF; END IF;
 RETURN p;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_resolve(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_resolve(jsonb,uuid,uuid) TO service_role;

CREATE FUNCTION public.purchase_ban_blocked(p_identity jsonb DEFAULT '{}'::jsonb,p_order_id uuid DEFAULT NULL,p_sale_id uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT public.purchase_ban_find(public.purchase_ban_resolve(p_identity,p_order_id,p_sale_id)) IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.purchase_ban_blocked(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_blocked(jsonb,uuid,uuid) TO service_role;

CREATE FUNCTION public.customer_purchase_ban_status(p_identities jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 IF jsonb_typeof(p_identities)<>'array' OR jsonb_array_length(p_identities)>200 THEN RAISE EXCEPTION 'Consulta limitada a 200 clientes'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',e->>'key','ban',CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'reason',b.reason,'banned_by_name',b.banned_by_name,'banned_at',b.banned_at) END,'can_unban',public.has_role(auth.uid(),'admin'))),'[]'::jsonb) INTO result
 FROM jsonb_array_elements(p_identities) e LEFT JOIN public.customer_purchase_bans b ON b.id=public.purchase_ban_find(public.purchase_ban_resolve(e));
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.customer_purchase_ban_status(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.customer_purchase_ban_status(jsonb) TO authenticated,service_role;

CREATE FUNCTION public.customer_purchase_ban_preview(p_identity jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE identities jsonb; ids jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 identities:=public.purchase_ban_collect(public.purchase_ban_resolve(p_identity));
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'value',value)),'[]'::jsonb) INTO ids FROM (SELECT DISTINCT k.* FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k) a;
 RETURN jsonb_build_object('identifiers',ids);
END $$;
REVOKE ALL ON FUNCTION public.customer_purchase_ban_preview(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.customer_purchase_ban_preview(jsonb) TO authenticated,service_role;

CREATE FUNCTION public.purchase_ban_save_internal(p_identity jsonb,p_category text,p_reason text,p_actor uuid,p_actor_name text,p_origin text DEFAULT 'staff') RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE identities jsonb; bid uuid; uid uuid;
BEGIN
 identities:=public.purchase_ban_collect(public.purchase_ban_resolve(p_identity));
 SELECT b.id INTO bid FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k JOIN public.customer_purchase_ban_identifiers i ON i.kind=k.kind AND i.value=k.value JOIN public.customer_purchase_bans b ON b.id=i.ban_id WHERE b.active ORDER BY b.banned_at LIMIT 1;
 SELECT (value)::uuid INTO uid FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k WHERE kind='unified_id' LIMIT 1;
 IF bid IS NULL THEN
 INSERT INTO public.customer_purchase_bans(customer_unified_id,reason_category,reason,banned_by,banned_by_name,origin) VALUES(uid,p_category,p_reason,p_actor,p_actor_name,p_origin) RETURNING id INTO bid;
 INSERT INTO public.customer_purchase_ban_log(ban_id,action,actor_id,actor_name,reason) VALUES(bid,'ban',p_actor,p_actor_name,p_reason);
 END IF;
 INSERT INTO public.customer_purchase_ban_identifiers(ban_id,kind,value) SELECT DISTINCT bid,k.kind,k.value FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ON CONFLICT DO NOTHING;
 UPDATE public.customers c SET is_banned=true,ban_reason=p_reason WHERE c.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='legacy_id') AND (c.is_banned IS DISTINCT FROM true OR c.ban_reason IS DISTINCT FROM p_reason);
 UPDATE public.customers_unified u SET is_banned=true,ban_reason=p_reason WHERE u.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='unified_id') AND (u.is_banned IS DISTINCT FROM true OR u.ban_reason IS DISTINCT FROM p_reason);
 UPDATE public.live_viewers v SET is_banned=true,ban_reason=p_reason WHERE right(regexp_replace(coalesce(v.phone,''),'\D','','g'),8) IN (SELECT value FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='phone') AND (v.is_banned IS DISTINCT FROM true OR v.ban_reason IS DISTINCT FROM p_reason);
 RETURN bid;
END $$;
REVOKE ALL ON FUNCTION public.purchase_ban_save_internal(jsonb,text,text,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_save_internal(jsonb,text,text,uuid,text,text) TO service_role;

CREATE FUNCTION public.customer_purchase_ban_set(p_identity jsonb,p_category text,p_reason text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor text; bid uuid; p jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 IF p_category NOT IN ('fraude','chargeback','cancelamentos','agressao','outro') OR length(btrim(coalesce(p_reason,'')))<3 OR length(p_reason)>1000 THEN RAISE EXCEPTION 'Informe um motivo válido'; END IF;
 p:=public.purchase_ban_resolve(p_identity);
 IF NOT EXISTS (SELECT 1 FROM public.purchase_ban_keys(p)) THEN RAISE EXCEPTION 'Cliente sem identificador válido'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p::text,773));
 SELECT display_name INTO actor FROM public.profiles WHERE user_id=auth.uid();
 bid:=public.purchase_ban_save_internal(p,p_category,btrim(p_reason),auth.uid(),coalesce(actor,'Equipe'),'staff');
 RETURN bid;
END $$;
REVOKE ALL ON FUNCTION public.customer_purchase_ban_set(jsonb,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.customer_purchase_ban_set(jsonb,text,text) TO authenticated,service_role;

CREATE FUNCTION public.customer_purchase_ban_unset(p_ban_id uuid,p_reason text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor text;
BEGIN
 IF NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Somente administrador pode desbanir'; END IF;
 IF length(btrim(coalesce(p_reason,'')))<3 OR length(p_reason)>1000 THEN RAISE EXCEPTION 'Informe o motivo do desbanimento'; END IF;
 PERFORM 1 FROM public.customer_purchase_bans WHERE id=p_ban_id AND active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Banimento não está ativo'; END IF;
 SELECT display_name INTO actor FROM public.profiles WHERE user_id=auth.uid();
 UPDATE public.customer_purchase_bans SET active=false,unbanned_by=auth.uid(),unbanned_at=now(),unban_reason=btrim(p_reason) WHERE id=p_ban_id;
 INSERT INTO public.customer_purchase_ban_log(ban_id,action,actor_id,actor_name,reason) VALUES(p_ban_id,'unban',auth.uid(),coalesce(actor,'Admin'),btrim(p_reason));
 UPDATE public.customers c SET is_banned=false,ban_reason=NULL WHERE c.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='legacy_id') AND c.is_banned AND public.purchase_ban_find(to_jsonb(c)||jsonb_build_object('legacy_id',c.id)) IS NULL;
 UPDATE public.customers_unified u SET is_banned=false,ban_reason=NULL WHERE u.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='unified_id') AND u.is_banned AND public.purchase_ban_find(to_jsonb(u)||jsonb_build_object('unified_id',u.id)) IS NULL;
 UPDATE public.live_viewers v SET is_banned=false,ban_reason=NULL WHERE v.is_banned AND right(regexp_replace(coalesce(v.phone,''),'\D','','g'),8) IN (SELECT value FROM public.customer_purchase_ban_identifiers WHERE ban_id=p_ban_id AND kind='phone') AND public.purchase_ban_find(to_jsonb(v)) IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.customer_purchase_ban_unset(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.customer_purchase_ban_unset(uuid,text) TO authenticated,service_role;
