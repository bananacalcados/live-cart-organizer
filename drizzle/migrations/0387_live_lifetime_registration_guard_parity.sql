-- Final guard parity for lifetime sources and explicit staff reuse.
DO $fix$
DECLARE def text; old text; fresh text;
BEGIN
 SELECT pg_get_functiondef('public.live_registration_lifetime_source(text)'::regprocedure) INTO def;
 old:='identity_count integer:=0;'; fresh:='identity_count integer:=0; latest_complete boolean:=false;';
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected lifetime source declaration'; END IF;
 def:=replace(def,old,fresh);
 old:='IF identity_count=1 THEN chosen:='; fresh:='IF latest_complete IS NOT TRUE THEN latest_complete:=true; chosen:=';
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected latest source selection'; END IF;
 def:=replace(def,old,fresh);
 old:='IF public.live_registration_details_complete(d) AND chosen IS NULL THEN';
 fresh:='IF public.live_registration_details_complete(d) AND chosen IS NULL AND (candidate.priority<>1 OR public.selfservice_br_phone(candidate.confirmed_phone) ~ ''^55[1-9][0-9][0-9]{8,9}$'') THEN';
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected source completeness check'; END IF;
 def:=replace(def,old,fresh);
 def:=replace(def,'IF NOT public.live_registration_details_complete(latest.details) THEN CONTINUE; END IF;','IF NOT public.live_registration_details_complete(latest.details) OR public.selfservice_br_phone(latest.confirmed_phone) !~ ''^55[1-9][0-9][0-9]{8,9}$'' THEN CONTINUE; END IF;');
 EXECUTE def;
 SELECT pg_get_functiondef('public.live_registration_reuse_for_order(uuid)'::regprocedure) INTO def;
 old:=' same_source:=public.live_registration_reuse_source(o.event_id,o.customer_id);';
 fresh:=$branch$ s:=public.live_registration_lifetime_order_source(o.customer_id,o.id);
 IF s->>'available' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Confira com a cliente: cadastro confirmado indisponível ou conflitante'; END IF;
 same_source:=public.live_registration_reuse_source(o.event_id,o.customer_id);$branch$;
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected staff reuse branch'; END IF;
 EXECUTE replace(def,old,fresh);
 SELECT pg_get_functiondef('public.live_registration_lifetime_cart_enqueue(uuid,uuid,uuid,jsonb)'::regprocedure) INTO def;
 old:='OR o.merged_into_order_id IS NOT NULL';
 fresh:='OR o.merged_into_order_id IS NOT NULL OR jsonb_array_length(CASE WHEN jsonb_typeof(o.products)=''array'' THEN o.products ELSE ''[]'' END)=0';
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected lifetime cart guard'; END IF;
 EXECUTE replace(def,old,fresh);
 SELECT pg_get_functiondef('public.live_registration_lifetime_ficha(uuid,uuid)'::regprocedure) INTO def;
 old:='''phones'',CASE WHEN s->>''available''=''true''';
 fresh:='''needs_copy'',p_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM customer_registrations r WHERE r.order_id=p_order_id AND public.live_registration_details_complete(to_jsonb(r))),''phones'',CASE WHEN s->>''available''=''true''';
 IF strpos(def,old)=0 THEN RAISE EXCEPTION 'Unexpected ficha projection'; END IF;
 EXECUTE replace(def,old,fresh);
END $fix$;
