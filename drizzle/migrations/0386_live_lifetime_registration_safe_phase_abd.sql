-- Phase A/B/D only. Public identify/register/confirmed and the self-service worker stay unchanged.
CREATE INDEX IF NOT EXISTS live_access_lifetime_confirmed_idx ON public.live_selfservice_accesses(confirmed_phone_key,whatsapp_confirmed_at DESC) WHERE whatsapp_confirmed_at IS NOT NULL AND registered_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS live_access_lifetime_cpf_idx ON public.live_selfservice_accesses ((regexp_replace(metadata#>>'{registration_details,cpf}','\D','','g')),whatsapp_confirmed_at DESC) WHERE whatsapp_confirmed_at IS NOT NULL AND registered_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_source(p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE key text; normalized text; candidate record; chosen jsonb; cpfs text[]:='{}'; n integer:=0; per_priority integer:=0; last_priority integer:=0; d jsonb; v_cpf text; latest record; aliases text[]:='{}'; identity_count integer:=0;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' AND (auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events')) THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 normalized:=public.selfservice_br_phone(p_phone);
 IF normalized !~ '^55[1-9][0-9][0-9]{8,9}$' THEN RETURN jsonb_build_object('available',false,'conflict',false,'confirmed',false); END IF;
 key:=public.event_phone_key(normalized);
 FOR candidate IN
 WITH access_rows AS MATERIALIZED (
  SELECT a.id,a.event_id,a.metadata->'registration_details' AS details,a.confirmed_phone,a.entered_phone,a.whatsapp_confirmed_at,a.registered_at
  FROM live_selfservice_accesses a
  WHERE (a.confirmed_phone_key=key OR a.phone_key=key) AND a.whatsapp_confirmed_at IS NOT NULL AND a.registered_at IS NOT NULL
  ORDER BY a.whatsapp_confirmed_at DESC,a.id LIMIT 101
 ), reg_rows AS MATERIALIZED (
  SELECT to_jsonb(r) AS details,r.created_at
  FROM customer_registrations r WHERE right(regexp_replace(coalesce(r.whatsapp,''),'\D','','g'),8)=right(normalized,8)
   AND public.event_phone_key(public.selfservice_br_phone(r.whatsapp))=key
  ORDER BY r.created_at DESC,r.id LIMIT 101
 ), cu_rows AS MATERIALIZED (
  SELECT to_jsonb(c)||jsonb_build_object('full_name',c.name,'whatsapp',c.phone_e164) AS details,c.updated_at
  FROM customers_unified c WHERE c.phone_e164 IN(normalized,regexp_replace(p_phone,'\D','','g')) AND c.merged_into_id IS NULL AND NOT coalesce(c.is_archived,false)
  ORDER BY c.updated_at DESC,c.id LIMIT 101
 )
 SELECT 1 AS priority,id AS access_id,event_id,details,confirmed_phone,entered_phone,whatsapp_confirmed_at,registered_at FROM access_rows
 UNION ALL SELECT 2,NULL::uuid,NULL::uuid,details,NULL::text,NULL::text,NULL::timestamptz,created_at FROM reg_rows
 UNION ALL SELECT 3,NULL::uuid,NULL::uuid,details,NULL::text,NULL::text,NULL::timestamptz,updated_at FROM cu_rows
 ORDER BY priority,whatsapp_confirmed_at DESC NULLS LAST,registered_at DESC NULLS LAST,access_id
 LOOP
  IF candidate.priority IS DISTINCT FROM last_priority THEN per_priority:=0; last_priority:=candidate.priority; END IF;
  per_priority:=per_priority+1; IF per_priority>100 THEN RETURN jsonb_build_object('available',false,'conflict',true,'reason','too_many_sources'); END IF;
  n:=n+1; IF n>300 THEN RETURN jsonb_build_object('available',false,'conflict',true,'reason','too_many_sources'); END IF;
  d:=candidate.details; v_cpf:=nullif(regexp_replace(coalesce(d->>'cpf',''),'\D','','g'),'');
  IF v_cpf IS NOT NULL THEN cpfs:=array_append(cpfs,v_cpf); END IF;
  IF public.live_registration_details_complete(d) AND chosen IS NULL THEN
   chosen:=jsonb_build_object('available',true,'conflict',false,'confirmed',candidate.priority=1,'access_id',candidate.access_id,'event_id',candidate.event_id,
    'details',d,'phone',candidate.confirmed_phone,'entered_phone',candidate.entered_phone,'registered_at',candidate.registered_at,'confirmed_at',candidate.whatsapp_confirmed_at,'lifetime',true,
    'phones',(SELECT jsonb_agg(DISTINCT v) FROM unnest(ARRAY[public.selfservice_br_phone(candidate.confirmed_phone),public.selfservice_br_phone(candidate.entered_phone)]) v WHERE v<>''));
  END IF;
 END LOOP;
 IF (SELECT count(DISTINCT v) FROM unnest(cpfs) v)>1 OR n>=101 AND chosen IS NULL THEN RETURN jsonb_build_object('available',false,'conflict',true,'confirmed',false); END IF;
 -- Once an exact, confirmed phone pair proves identity, the same CPF resolves the latest address and all proven phones.
 IF chosen->>'confirmed'='true' THEN
  v_cpf:=regexp_replace(chosen#>>'{details,cpf}','\D','','g');
  FOR latest IN SELECT a.id,a.event_id,a.metadata->'registration_details' AS details,a.confirmed_phone,a.entered_phone,a.whatsapp_confirmed_at,a.registered_at
   FROM live_selfservice_accesses a WHERE regexp_replace(a.metadata#>>'{registration_details,cpf}','\D','','g')=v_cpf
    AND a.whatsapp_confirmed_at IS NOT NULL AND a.registered_at IS NOT NULL ORDER BY a.whatsapp_confirmed_at DESC,a.id LIMIT 101
  LOOP
   identity_count:=identity_count+1; IF identity_count>100 THEN RETURN jsonb_build_object('available',false,'conflict',true,'reason','too_many_sources'); END IF;
   IF NOT public.live_registration_details_complete(latest.details) THEN CONTINUE; END IF;
   aliases:=aliases||ARRAY[public.selfservice_br_phone(latest.confirmed_phone),public.selfservice_br_phone(latest.entered_phone)];
   IF identity_count=1 THEN chosen:=chosen||jsonb_build_object('access_id',latest.id,'event_id',latest.event_id,'details',latest.details,'phone',latest.confirmed_phone,'entered_phone',latest.entered_phone,'registered_at',latest.registered_at,'confirmed_at',latest.whatsapp_confirmed_at); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM customers_unified c WHERE c.phone_e164=ANY(aliases) AND c.merged_into_id IS NULL AND NOT coalesce(c.is_archived,false) AND nullif(regexp_replace(coalesce(c.cpf,''),'\D','','g'),'') IS NOT NULL AND regexp_replace(c.cpf,'\D','','g')<>v_cpf)
   OR EXISTS(SELECT 1 FROM live_selfservice_accesses a WHERE (a.confirmed_phone_key=ANY(ARRAY(SELECT public.event_phone_key(x) FROM unnest(aliases) x)) OR a.phone_key=ANY(ARRAY(SELECT public.event_phone_key(x) FROM unnest(aliases) x))) AND a.whatsapp_confirmed_at IS NOT NULL AND a.registered_at IS NOT NULL AND nullif(regexp_replace(a.metadata#>>'{registration_details,cpf}','\D','','g'),'') IS NOT NULL AND regexp_replace(a.metadata#>>'{registration_details,cpf}','\D','','g')<>v_cpf) THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  chosen:=chosen||jsonb_build_object('phones',(SELECT jsonb_agg(DISTINCT v ORDER BY v) FROM unnest(aliases) v WHERE v<>''));
 END IF;
 RETURN coalesce(chosen,jsonb_build_object('available',false,'conflict',false,'confirmed',false));
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_source(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_source(text) TO service_role;

-- Private order resolver: a full phone is never replaced by name, handle or suffix evidence.
CREATE OR REPLACE FUNCTION public.live_registration_lifetime_order_source(p_customer_id uuid,p_order_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE phone text; s jsonb; linked uuid[]; a record; chosen jsonb; cpf text; n integer:=0;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' AND (auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events')) THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT whatsapp INTO phone FROM customers WHERE id=p_customer_id;
 IF length(regexp_replace(coalesce(phone,''),'\D','','g'))>=10 THEN
  s:=public.live_registration_lifetime_source(phone);
  s:=s||jsonb_build_object('criterion','b');
 ELSE
  SELECT coalesce(array_agg(id),'{}') INTO linked FROM (SELECT id FROM orders WHERE customer_id=p_customer_id ORDER BY id LIMIT 201) o;
  IF cardinality(linked)>200 THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  FOR a IN SELECT id,confirmed_phone FROM live_selfservice_accesses WHERE order_ids && linked AND whatsapp_confirmed_at IS NOT NULL AND registered_at IS NOT NULL ORDER BY whatsapp_confirmed_at DESC,id LIMIT 101 LOOP
   n:=n+1; IF n>100 THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
   s:=public.live_registration_lifetime_source(a.confirmed_phone);
   IF coalesce((s->>'conflict')::boolean,false) THEN RETURN s; END IF;
   IF coalesce((s->>'available')::boolean,false) AND coalesce((s->>'confirmed')::boolean,false) THEN
    IF chosen IS NOT NULL AND regexp_replace(chosen#>>'{details,cpf}','\D','','g') IS DISTINCT FROM regexp_replace(s#>>'{details,cpf}','\D','','g') THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
    chosen:=coalesce(chosen,s);
   END IF;
  END LOOP;
  s:=coalesce(chosen,jsonb_build_object('available',false,'conflict',false))||jsonb_build_object('criterion','a');
 END IF;
 IF NOT coalesce((s->>'confirmed')::boolean,false) THEN RETURN s||jsonb_build_object('available',false); END IF;
 IF p_order_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM orders WHERE id=p_order_id AND customer_id=p_customer_id) THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  SELECT regexp_replace(r.cpf,'\D','','g') INTO cpf FROM customer_registrations r WHERE order_id=p_order_id AND nullif(btrim(r.cpf),'') IS NOT NULL;
  IF cpf IS NOT NULL AND cpf IS DISTINCT FROM regexp_replace(s#>>'{details,cpf}','\D','','g') THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  IF EXISTS(SELECT 1 FROM customer_registrations r WHERE r.order_id=p_order_id AND length(regexp_replace(coalesce(r.whatsapp,''),'\D','','g'))>=10
   AND NOT (s->'phones' @> jsonb_build_array(public.selfservice_br_phone(r.whatsapp)))) THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
 END IF;
 RETURN s;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_order_source(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_order_source(uuid,uuid) TO service_role;

-- Live-only aliases. Never merge customer records or change the marketing principal phone.
CREATE OR REPLACE FUNCTION public.selfservice_reconcile_confirmed_phone(p_access_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a live_selfservice_accesses; owner_id uuid; v_cpf text; e text; c text; m jsonb; old_at timestamptz;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM live_selfservice_accesses WHERE id=p_access_id;
 IF a.whatsapp_confirmed_at IS NULL OR a.registered_at IS NULL OR NOT public.live_registration_details_complete(a.metadata->'registration_details') THEN RETURN 'skip'; END IF;
 e:=public.selfservice_br_phone(coalesce(a.metadata->>'entered_phone_original',a.entered_phone)); c:=public.selfservice_br_phone(a.confirmed_phone);
 IF e !~ '^55[1-9][0-9][0-9]{8,9}$' OR c !~ '^55[1-9][0-9][0-9]{8,9}$' THEN RETURN 'skip'; END IF;
 v_cpf:=regexp_replace(a.metadata#>>'{registration_details,cpf}','\D','','g');
 IF EXISTS(SELECT 1 FROM customers_unified u WHERE u.phone_e164 IN(e,c) AND u.merged_into_id IS NULL AND NOT coalesce(u.is_archived,false)
   AND nullif(regexp_replace(coalesce(u.cpf,''),'\D','','g'),'') IS NOT NULL AND regexp_replace(u.cpf,'\D','','g')<>v_cpf)
  OR coalesce((public.live_registration_lifetime_source(c)->>'conflict')::boolean,false)
  OR coalesce((public.live_registration_lifetime_source(e)->>'conflict')::boolean,false) THEN
  UPDATE live_selfservice_accesses SET metadata=metadata||jsonb_build_object('phone_identity_conflict',jsonb_build_object('reason','cpf_conflict','at',now())) WHERE id=a.id;
  RETURN 'conflict';
 END IF;
 SELECT id INTO owner_id FROM customers_unified WHERE cpf IN(v_cpf,a.metadata#>>'{registration_details,cpf}') AND merged_into_id IS NULL AND NOT coalesce(is_archived,false) ORDER BY id LIMIT 1;
 IF owner_id IS NULL THEN SELECT id INTO owner_id FROM customers_unified WHERE phone_e164=e AND merged_into_id IS NULL AND NOT coalesce(is_archived,false) ORDER BY id LIMIT 1; END IF;
 IF owner_id IS NULL THEN RETURN 'no_entered'; END IF;
 SELECT metadata, nullif(metadata#>>'{live_registration_phones,confirmed_at}','')::timestamptz INTO m,old_at FROM customers_unified WHERE id=owner_id FOR UPDATE;
 IF old_at>a.whatsapp_confirmed_at THEN RETURN 'older_confirmation'; END IF;
 m:=coalesce(m,'{}')||jsonb_build_object('live_registration_phones',jsonb_build_object('principal',c,'phones',
  (SELECT jsonb_agg(DISTINCT p ORDER BY p) FROM (SELECT value AS p FROM jsonb_array_elements_text(coalesce(m#>'{live_registration_phones,phones}','[]')) UNION SELECT e UNION SELECT c) t),
  'access_id',a.id,'confirmed_at',a.whatsapp_confirmed_at));
 UPDATE customers_unified SET metadata=m WHERE id=owner_id AND metadata IS DISTINCT FROM m;
 RETURN 'linked_live_phones';
END $$;
REVOKE ALL ON FUNCTION public.selfservice_reconcile_confirmed_phone(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selfservice_reconcile_confirmed_phone(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_reuse_status(p_event_id uuid,p_customer_id uuid,p_order_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events') THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 IF p_order_id IS NULL OR NOT EXISTS(SELECT 1 FROM orders WHERE id=p_order_id AND event_id=p_event_id AND customer_id=p_customer_id AND NOT is_paid AND NOT coalesce(paid_externally,false) AND stage<>'cancelled' AND merged_into_order_id IS NULL AND jsonb_array_length(CASE WHEN jsonb_typeof(products)='array' THEN products ELSE '[]' END)>0) THEN RETURN jsonb_build_object('available',false); END IF;
 s:=public.live_registration_lifetime_order_source(p_customer_id,p_order_id);
 RETURN jsonb_build_object('available',coalesce((s->>'available')::boolean,false),'conflict',coalesce((s->>'conflict')::boolean,false),'order_id',p_order_id,'from_other_event',(s->>'event_id')::uuid IS DISTINCT FROM p_event_id);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_status(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_status(uuid,uuid,uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_ficha(p_customer_id uuid,p_order_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events') THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 s:=public.live_registration_lifetime_order_source(p_customer_id,p_order_id);
 RETURN jsonb_build_object('available',coalesce((s->>'available')::boolean,false),'conflict',coalesce((s->>'conflict')::boolean,false),'phones',CASE WHEN s->>'available'='true' THEN s->'phones' ELSE '[]'::jsonb END,'principal',CASE WHEN s->>'available'='true' THEN s->>'phone' ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_ficha(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_ficha(uuid,uuid) TO authenticated,service_role;

-- This path is explicitly authorized by the staff button; no historical access is marked confirmed in the new event.
CREATE OR REPLACE FUNCTION public.live_registration_reuse_for_order(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o orders; s jsonb; same_source jsonb; r customer_registrations; d jsonb; patch jsonb; k text; result jsonb; secret text; worker_url text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events') THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM orders WHERE id=p_order_id;
 IF o.id IS NULL OR o.is_paid OR coalesce(o.paid_externally,false) OR o.stage='cancelled' OR o.merged_into_order_id IS NOT NULL OR jsonb_array_length(CASE WHEN jsonb_typeof(o.products)='array' THEN o.products ELSE '[]' END)=0 THEN RAISE EXCEPTION 'Confira com a cliente: pedido não elegível'; END IF;
 same_source:=public.live_registration_reuse_source(o.event_id,o.customer_id);
 IF same_source->>'available'='true' THEN
  result:=public.live_registration_reuse_apply((same_source->>'access_id')::uuid,p_order_id,'button');
  IF NOT (result->'order_ids' @> jsonb_build_array(p_order_id)) THEN RAISE EXCEPTION 'Confira com a cliente: pedido não elegível'; END IF;
  IF o.selfservice_cart_sent_at IS NULL THEN PERFORM public.selfservice_notify_late_order(p_order_id); END IF;
  RETURN result;
 END IF;
 SELECT * INTO o FROM orders WHERE id=p_order_id FOR UPDATE;
 IF o.is_paid OR coalesce(o.paid_externally,false) OR o.stage='cancelled' OR o.merged_into_order_id IS NOT NULL THEN RAISE EXCEPTION 'Confira com a cliente: pedido não elegível'; END IF;
 s:=public.live_registration_lifetime_order_source(o.customer_id,o.id);
 IF s->>'available' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Confira com a cliente: cadastro confirmado indisponível ou conflitante'; END IF;
 d:=s->'details';
 SELECT * INTO r FROM customer_registrations WHERE order_id=o.id FOR UPDATE;
 IF NOT public.live_registration_details_complete(to_jsonb(r)) THEN
  patch:=coalesce(to_jsonb(r),'{}');
  FOREACH k IN ARRAY ARRAY['full_name','cpf','email','cep','address','address_number','complement','neighborhood','city','state'] LOOP
   IF nullif(btrim(patch->>k),'') IS NULL THEN patch:=jsonb_set(patch,ARRAY[k],to_jsonb(coalesce(d->>k,''))); END IF;
  END LOOP;
  IF r.id IS NULL THEN
   INSERT INTO customer_registrations(order_id,full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state)
   VALUES(o.id,patch->>'full_name',patch->>'cpf',patch->>'email',s->>'phone',patch->>'cep',patch->>'address',patch->>'address_number',patch->>'complement',patch->>'neighborhood',patch->>'city',patch->>'state');
  ELSE
   UPDATE customer_registrations SET full_name=patch->>'full_name',cpf=patch->>'cpf',email=patch->>'email',whatsapp=coalesce(nullif(btrim(whatsapp),''),s->>'phone'),cep=patch->>'cep',address=patch->>'address',address_number=patch->>'address_number',complement=patch->>'complement',neighborhood=patch->>'neighborhood',city=patch->>'city',state=patch->>'state' WHERE id=r.id;
  END IF;
 END IF;
 UPDATE orders SET registered_at=(s->>'registered_at')::timestamptz WHERE id=o.id AND registered_at IS NULL;
 INSERT INTO live_registration_reuses(order_id,access_id,criterion,mode,created_by) VALUES(o.id,(s->>'access_id')::uuid,'lifetime_'||(s->>'criterion'),'button',auth.uid()) ON CONFLICT(order_id,access_id) DO NOTHING;
 IF o.selfservice_cart_sent_at IS NULL THEN
  SELECT value INTO secret FROM internal_function_secrets WHERE key='cron_secret';
  SELECT coalesce(value->>'url',value #>> '{}') INTO worker_url FROM app_settings WHERE key='selfservice_queue_worker_url';
  IF secret IS NOT NULL AND worker_url IS NOT NULL THEN
   PERFORM net.http_post(url:=replace(worker_url,'selfservice-message-worker','live-selfservice'),headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',secret),body:=jsonb_build_object('action','send_cart','orderId',o.id));
  END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'order_ids',jsonb_build_array(o.id));
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_for_order(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_for_order(uuid) TO authenticated,service_role;

-- The callback can use historical registration only after an audited button reuse, never from a typed phone alone.
CREATE OR REPLACE FUNCTION public.live_registration_lifetime_send_source(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE o orders; s jsonb;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM orders WHERE id=p_order_id;
 s:=public.live_registration_lifetime_order_source(o.customer_id,o.id);
 IF s->>'available' IS DISTINCT FROM 'true' OR NOT EXISTS(SELECT 1 FROM live_registration_reuses WHERE order_id=o.id AND access_id=(s->>'access_id')::uuid AND criterion LIKE 'lifetime_%' AND mode='button')
  OR NOT EXISTS(SELECT 1 FROM customer_registrations WHERE order_id=o.id AND public.live_registration_details_complete(to_jsonb(customer_registrations))) THEN RETURN jsonb_build_object('available',false); END IF;
 RETURN s;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_send_source(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_send_source(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_cart_enqueue(p_order_id uuid,p_access_id uuid,p_number_id uuid,p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o orders; s jsonb; key text:='cart:'||p_order_id;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 -- Same order row lock as regular cart reservations serializes confirmation and staff reuse callbacks.
 SELECT * INTO o FROM orders WHERE id=p_order_id FOR UPDATE;
 s:=public.live_registration_lifetime_send_source(p_order_id);
 IF s->>'available' IS DISTINCT FROM 'true' OR (s->>'access_id')::uuid IS DISTINCT FROM p_access_id OR o.selfservice_cart_sent_at IS NOT NULL OR o.is_paid OR coalesce(o.paid_externally,false) OR o.stage='cancelled' OR o.merged_into_order_id IS NOT NULL
  OR p_payload->'order_ids' IS DISTINCT FROM jsonb_build_array(o.id) OR nullif(btrim(p_payload->>'text'),'') IS NULL THEN RETURN false; END IF;
 IF (public.live_event_sender(o.event_id)->>'id')::uuid IS DISTINCT FROM p_number_id THEN RAISE EXCEPTION 'Instância do evento divergente'; END IF;
 IF EXISTS(SELECT 1 FROM live_registration_cart_reservations WHERE order_id=o.id) OR EXISTS(SELECT 1 FROM live_followup_cart_leases WHERE order_id=o.id)
  OR EXISTS(SELECT 1 FROM selfservice_message_queue WHERE message_key=key OR (event_id=o.event_id AND kind='cart_link' AND (order_id=o.id OR payload->'order_ids' @> jsonb_build_array(o.id)))) THEN RETURN false; END IF;
 INSERT INTO live_registration_cart_reservations(order_id,access_id,message_key) VALUES(o.id,p_access_id,key);
 PERFORM public.selfservice_queue_enqueue(key,o.event_id,o.id,'cart_link',s->>'phone',p_number_id,p_payload);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_cart_enqueue(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_cart_enqueue(uuid,uuid,uuid,jsonb) TO service_role;

-- Targeted edits of deployed functions retain legacy eligibility, cancellation and payment rules byte-for-byte.
DO $change$
DECLARE def text; marker text;
BEGIN
 SELECT pg_get_functiondef('public.live_registration_gate(uuid,uuid,uuid)'::regprocedure) INTO def;
 marker:='  SELECT count(*)::integer,';
 IF strpos(def,marker)=0 THEN RAISE EXCEPTION 'Unexpected live_registration_gate definition'; END IF;
 def:=replace(def,marker,$inject$  IF public.live_registration_lifetime_order_source(p_customer_id,p_order_id)->>'available'='true' THEN
    RETURN jsonb_build_object('blocked',false,'past_count',0,'current_incomplete',false,'pending_orders','[]'::jsonb,'lifetime_registration',true);
  END IF;

  SELECT count(*)::integer,$inject$);
 EXECUTE def;
 SELECT pg_get_functiondef('public.live_followup_job_context(uuid)'::regprocedure) INTO def;
 marker:='''registered_at'',a.registered_at';
 IF strpos(def,marker)=0 THEN RAISE EXCEPTION 'Unexpected live_followup_job_context definition'; END IF;
 def:=replace(def,marker,$inject$'registered_at',coalesce(a.registered_at,CASE WHEN j.type='A' AND public.live_registration_lifetime_order_source(o.customer_id,o.id)->>'available'='true' THEN now() END)$inject$);
 EXECUTE def;
END $change$;
