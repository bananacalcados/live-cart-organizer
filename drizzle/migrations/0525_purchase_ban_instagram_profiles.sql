ALTER TABLE public.customer_purchase_bans DROP CONSTRAINT purchase_ban_category;
ALTER TABLE public.customer_purchase_bans ADD CONSTRAINT purchase_ban_category CHECK (reason_category = ANY (ARRAY['fraude','chargeback','cancelamentos','agressao','nunca_compra','outro']));

-- Identidades ligadas a um perfil do Instagram: @ <-> id do Direct <-> WhatsApp vinculado.
CREATE OR REPLACE FUNCTION public.purchase_ban_ig_links(p jsonb)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
 WITH k AS (SELECT kind,value FROM public.purchase_ban_keys(p) WHERE kind IN ('instagram','instagram_id')),
 ul AS (
  SELECT l.id,l.username,l.ig_user_id,l.previous_ig_user_ids FROM public.instagram_user_links l WHERE lower(l.username) IN (SELECT value FROM k WHERE kind='instagram')
  UNION
  SELECT l.id,l.username,l.ig_user_id,l.previous_ig_user_ids FROM public.instagram_user_links l WHERE l.ig_user_id IN (SELECT value FROM k WHERE kind='instagram_id')
 ),
 ids AS (SELECT value FROM k WHERE kind='instagram_id' UNION SELECT ig_user_id FROM ul WHERE ig_user_id IS NOT NULL),
 hs AS (SELECT value FROM k WHERE kind='instagram' UNION SELECT lower(username) FROM ul WHERE username IS NOT NULL),
 cl AS (SELECT c.ig_user_id,c.username_norm,c.phone,c.customer_id FROM public.instagram_customer_links c
  WHERE c.status='confirmed' AND (c.ig_user_id IN (SELECT value FROM ids) OR lower(c.username_norm) IN (SELECT value FROM hs)))
 SELECT coalesce(jsonb_agg(x),'[]'::jsonb) FROM (
  SELECT jsonb_strip_nulls(jsonb_build_object('username',username,'ig_user_id',ig_user_id,'previous_ig_user_ids',to_jsonb(previous_ig_user_ids))) x FROM ul
  UNION ALL
  SELECT jsonb_strip_nulls(jsonb_build_object('phone',phone,'ig_user_id',CASE WHEN ig_user_id LIKE 'manual:%' THEN NULL ELSE ig_user_id END,'username',username_norm,'unified_id',customer_id)) FROM cl
 ) a;
$function$;

-- Conjunto completo de identidades de um banimento (cadastros + vínculos do Instagram).
CREATE OR REPLACE FUNCTION public.purchase_ban_identities(p_identity jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE identities jsonb; extras jsonb;
BEGIN
 identities:=public.purchase_ban_collect(public.purchase_ban_resolve(p_identity));
 SELECT coalesce(jsonb_agg(DISTINCT l),'[]'::jsonb) INTO extras FROM jsonb_array_elements(identities) x
  CROSS JOIN LATERAL jsonb_array_elements(public.purchase_ban_ig_links(x)) l
  WHERE x ?| ARRAY['instagram','instagram_handle','username','instagram_user_id','ig_user_id','igsid'];
 IF jsonb_array_length(extras)=0 THEN RETURN identities; END IF;
 RETURN identities||extras||coalesce((SELECT jsonb_agg(c) FROM jsonb_array_elements(extras) l
  CROSS JOIN LATERAL jsonb_array_elements(public.purchase_ban_collect(l)) c WHERE l ?| ARRAY['phone','unified_id']),'[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION public.customer_purchase_ban_preview(p_identity jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE identities jsonb; ids jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 identities:=public.purchase_ban_identities(p_identity);
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'value',value)),'[]'::jsonb) INTO ids FROM (SELECT DISTINCT k.* FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k) a;
 RETURN jsonb_build_object('identifiers',ids);
END $function$;

CREATE OR REPLACE FUNCTION public.customer_purchase_ban_set(p_identity jsonb, p_category text, p_reason text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE actor text; bid uuid; p jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 IF p_category NOT IN ('fraude','chargeback','cancelamentos','agressao','nunca_compra','outro') OR length(btrim(coalesce(p_reason,'')))<3 OR length(p_reason)>1000 THEN RAISE EXCEPTION 'Informe um motivo válido'; END IF;
 p:=public.purchase_ban_resolve(p_identity);
 IF NOT EXISTS (SELECT 1 FROM public.purchase_ban_keys(p)) THEN RAISE EXCEPTION 'Cliente sem identificador válido'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p::text,773));
 SELECT display_name INTO actor FROM public.profiles WHERE user_id=auth.uid();
 bid:=public.purchase_ban_save_internal(p,p_category,btrim(p_reason),auth.uid(),coalesce(actor,'Equipe'),'staff');
 RETURN bid;
END $function$;

CREATE OR REPLACE FUNCTION public.customer_purchase_ban_status(p_identities jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE result jsonb;
BEGIN
 IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
 IF jsonb_typeof(p_identities)<>'array' OR jsonb_array_length(p_identities)>200 THEN RAISE EXCEPTION 'Consulta limitada a 200 clientes'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',e->>'key','ban',CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'reason',b.reason,'banned_by_name',b.banned_by_name,'banned_at',b.banned_at) END,'can_unban',public.has_role(auth.uid(),'admin'))),'[]'::jsonb) INTO result
 FROM jsonb_array_elements(p_identities) e
 LEFT JOIN LATERAL (SELECT coalesce(public.purchase_ban_find(public.purchase_ban_resolve(e)),
   CASE WHEN e ?| ARRAY['instagram','instagram_handle','username','instagram_user_id','ig_user_id','igsid']
    THEN (SELECT f.id FROM jsonb_array_elements(public.purchase_ban_ig_links(e)) x CROSS JOIN LATERAL (SELECT public.purchase_ban_find(x) id) f WHERE f.id IS NOT NULL LIMIT 1) END) id) hit ON true
 LEFT JOIN public.customer_purchase_bans b ON b.id=hit.id;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.purchase_ban_save_internal(p_identity jsonb, p_category text, p_reason text, p_actor uuid, p_actor_name text, p_origin text DEFAULT 'staff'::text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE identities jsonb; bid uuid; uid uuid;
BEGIN
 identities:=public.purchase_ban_identities(p_identity);
 PERFORM pg_advisory_xact_lock(hashtextextended(k.kind||':'||k.value,773)) FROM (SELECT DISTINCT k.kind,k.value FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ORDER BY k.kind,k.value) k; SELECT b.id INTO bid FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k JOIN public.customer_purchase_ban_identifiers i ON i.kind=k.kind AND i.value=k.value JOIN public.customer_purchase_bans b ON b.id=i.ban_id WHERE b.active ORDER BY b.banned_at LIMIT 1;
 SELECT (k.value)::uuid INTO uid FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k WHERE kind='unified_id' LIMIT 1;
 IF bid IS NULL THEN
 INSERT INTO public.customer_purchase_bans(customer_unified_id,reason_category,reason,banned_by,banned_by_name,origin) VALUES(uid,p_category,p_reason,p_actor,p_actor_name,p_origin) RETURNING id INTO bid;
 INSERT INTO public.customer_purchase_ban_log(ban_id,action,actor_id,actor_name,reason) VALUES(bid,'ban',p_actor,p_actor_name,p_reason);
 END IF;
 INSERT INTO public.customer_purchase_ban_identifiers(ban_id,kind,value) SELECT DISTINCT bid,k.kind,k.value FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ON CONFLICT DO NOTHING;
 UPDATE public.customers c SET is_banned=true,ban_reason=p_reason WHERE c.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='legacy_id') AND (c.is_banned IS DISTINCT FROM true OR c.ban_reason IS DISTINCT FROM p_reason);
 UPDATE public.customers_unified u SET is_banned=true,ban_reason=p_reason WHERE u.id IN (SELECT value::uuid FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='unified_id') AND (u.is_banned IS DISTINCT FROM true OR u.ban_reason IS DISTINCT FROM p_reason);
 UPDATE public.live_viewers v SET is_banned=true,ban_reason=p_reason WHERE right(regexp_replace(coalesce(v.phone,''),'\D','','g'),8) IN (SELECT value FROM public.customer_purchase_ban_identifiers WHERE ban_id=bid AND kind='phone') AND (v.is_banned IS DISTINCT FROM true OR v.ban_reason IS DISTINCT FROM p_reason);
 RETURN bid;
END $function$;

-- WhatsApp vinculado depois a um perfil já banido herda o banimento.
CREATE OR REPLACE FUNCTION public.purchase_ban_inherit_ig_customer_link()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE p jsonb; bid uuid; b record; added int;
BEGIN
 p:=jsonb_strip_nulls(jsonb_build_object('phone',NEW.phone,'ig_user_id',CASE WHEN NEW.ig_user_id LIKE 'manual:%' THEN NULL ELSE NEW.ig_user_id END,'username',NEW.username_norm,'unified_id',NEW.customer_id));
 bid:=coalesce(public.purchase_ban_find(p),(SELECT f.id FROM jsonb_array_elements(public.purchase_ban_ig_links(p)) x CROSS JOIN LATERAL (SELECT public.purchase_ban_find(x) id) f WHERE f.id IS NOT NULL LIMIT 1));
 IF bid IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO b FROM public.customer_purchase_bans WHERE id=bid;
 INSERT INTO public.customer_purchase_ban_identifiers(ban_id,kind,value) SELECT DISTINCT bid,k.kind,k.value FROM jsonb_array_elements(public.purchase_ban_identities(p)) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS added=ROW_COUNT;
 IF added>0 THEN INSERT INTO public.customer_purchase_ban_log(ban_id,action,reason,details) VALUES(bid,'identifier_inherited',b.reason,jsonb_build_object('source','instagram_customer_links','row_id',NEW.id,'count',added)); END IF;
 RETURN NEW;
END $function$;

CREATE TRIGGER purchase_ban_ig_customer_link_insert AFTER INSERT ON public.instagram_customer_links
 FOR EACH ROW WHEN (NEW.status='confirmed') EXECUTE FUNCTION public.purchase_ban_inherit_ig_customer_link();
CREATE TRIGGER purchase_ban_ig_customer_link_update AFTER UPDATE OF status, phone, customer_id, username_norm ON public.instagram_customer_links
 FOR EACH ROW WHEN (NEW.status='confirmed' AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.phone IS DISTINCT FROM NEW.phone OR OLD.customer_id IS DISTINCT FROM NEW.customer_id OR OLD.username_norm IS DISTINCT FROM NEW.username_norm))
 EXECUTE FUNCTION public.purchase_ban_inherit_ig_customer_link();

REVOKE ALL ON FUNCTION public.purchase_ban_ig_links(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_ban_identities(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_ban_inherit_ig_customer_link() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_ban_ig_links(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.purchase_ban_identities(jsonb) TO service_role;