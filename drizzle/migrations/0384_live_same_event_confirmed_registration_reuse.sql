-- Same-event confirmed registration reuse; no queue, payment or cart-page changes.
CREATE TABLE public.live_registration_reuses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL,
 access_id uuid NOT NULL, criterion text NOT NULL,
 mode text NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(order_id,access_id)
);
GRANT SELECT ON public.live_registration_reuses TO authenticated;
GRANT ALL ON public.live_registration_reuses TO service_role;
ALTER TABLE public.live_registration_reuses ENABLE ROW LEVEL SECURITY;
CREATE POLICY live_registration_reuses_staff ON public.live_registration_reuses FOR SELECT TO authenticated
 USING ((select public.is_team_member((select auth.uid()))) AND (select public.has_module_access((select auth.uid()),'events')));
CREATE INDEX live_registration_reuses_access_idx ON public.live_registration_reuses(access_id);
-- Reservations belong to registration reuse, not to the existing queue/worker.
CREATE TABLE public.live_registration_cart_reservations (
 order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE, access_id uuid NOT NULL,
 message_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.live_registration_cart_reservations TO service_role;
ALTER TABLE public.live_registration_cart_reservations ENABLE ROW LEVEL SECURITY;
CREATE INDEX live_registration_cart_reservations_access_idx ON public.live_registration_cart_reservations(access_id);

CREATE OR REPLACE FUNCTION public.live_registration_details_complete(d jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT coalesce(bool_and(nullif(btrim(d->>k),'') IS NOT NULL),false)
 FROM unnest(ARRAY['full_name','cpf','email','cep','address','address_number','neighborhood','city','state']) k
$$;
REVOKE ALL ON FUNCTION public.live_registration_details_complete(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_details_complete(jsonb) TO service_role;

-- Private resolver. An exact customer relationship never overrides a conflicting full phone.
CREATE OR REPLACE FUNCTION public.live_registration_reuse_source(p_event_id uuid,p_customer_id uuid DEFAULT NULL,p_phone text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE cphone text; source record; chosen jsonb; fingerprints text[]:='{}'; fingerprint text; n integer:=0; linked uuid[]:='{}'; d jsonb;
BEGIN
 IF coalesce(auth.role(),'') <> 'service_role' AND (auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events')) THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 IF p_customer_id IS NOT NULL THEN
  SELECT CASE WHEN length(regexp_replace(coalesce(whatsapp,''),'\D','','g'))>=10 THEN public.event_phone_key(whatsapp) END INTO cphone FROM customers WHERE id=p_customer_id;
  SELECT coalesce(array_agg(id),'{}') INTO linked FROM (SELECT id FROM orders WHERE event_id=p_event_id AND customer_id=p_customer_id ORDER BY id LIMIT 201) x;
  IF cardinality(linked)>200 THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
 ELSE cphone:=public.event_phone_key(p_phone); END IF;
 FOR source IN SELECT a.* FROM live_selfservice_accesses a WHERE a.event_id=p_event_id
  AND a.whatsapp_confirmed_at IS NOT NULL AND a.registered_at IS NOT NULL AND a.confirmed_phone_key IS NOT NULL
  AND ((cphone IS NOT NULL AND a.confirmed_phone_key=cphone) OR (cardinality(linked)>0 AND a.order_ids && linked))
  ORDER BY a.whatsapp_confirmed_at DESC,a.id LIMIT 101
 LOOP
  n:=n+1;
  IF n>100 OR (cphone IS NOT NULL AND cphone IS DISTINCT FROM public.event_phone_key(source.confirmed_phone)) THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  d:=source.metadata->'registration_details';
  IF NOT public.live_registration_details_complete(d) THEN
   SELECT to_jsonb(r) INTO d FROM customer_registrations r WHERE r.order_id=ANY(source.order_ids)
    AND public.live_registration_details_complete(to_jsonb(r)) ORDER BY r.created_at DESC LIMIT 1;
  END IF;
  IF NOT public.live_registration_details_complete(d) THEN CONTINUE; END IF;
  IF length(regexp_replace(coalesce(d->>'whatsapp',''),'\D','','g'))>=10 AND public.event_phone_key(d->>'whatsapp') IS DISTINCT FROM source.confirmed_phone_key THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
  -- Compare personal/address fields only, excluding technical metadata and formatting.
  SELECT string_agg(lower(btrim(coalesce(d->>k,''))),'|' ORDER BY k) INTO fingerprint FROM unnest(ARRAY['full_name','cpf','email','cep','address','address_number','complement','neighborhood','city','state']) k;
  fingerprints:=array_append(fingerprints,fingerprint||'|'||source.confirmed_phone_key);
  IF chosen IS NULL THEN chosen:=jsonb_build_object('available',true,'conflict',false,'access_id',source.id,'details',d,'phone',source.confirmed_phone,'registered_at',source.registered_at,
   'criterion',CASE WHEN source.order_ids && linked THEN 'a' ELSE 'b' END); END IF;
 END LOOP;
 IF (SELECT count(DISTINCT v) FROM unnest(fingerprints) v)>1 THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
 RETURN coalesce(chosen,jsonb_build_object('available',false,'conflict',false));
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_source(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_source(uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_reuse_status(p_event_id uuid,p_customer_id uuid,p_order_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events') THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 IF p_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM orders WHERE id=p_order_id AND event_id=p_event_id AND customer_id=p_customer_id AND NOT is_paid AND NOT coalesce(paid_externally,false) AND stage<>'cancelled' AND merged_into_order_id IS NULL) THEN RETURN jsonb_build_object('available',false); END IF;
 s:=public.live_registration_reuse_source(p_event_id,p_customer_id);
 IF p_order_id IS NOT NULL AND coalesce((s->>'available')::boolean,false) AND EXISTS(SELECT 1 FROM customer_registrations r WHERE r.order_id=p_order_id AND
 ((length(regexp_replace(coalesce(r.whatsapp,''),'\D','','g'))>=10 AND public.event_phone_key(r.whatsapp) IS DISTINCT FROM public.event_phone_key(s->>'phone'))
 OR (nullif(btrim(r.cpf),'') IS NOT NULL AND regexp_replace(r.cpf,'\D','','g') IS DISTINCT FROM regexp_replace(s#>>'{details,cpf}','\D','','g')))) THEN RETURN jsonb_build_object('available',false,'conflict',true); END IF;
 RETURN jsonb_build_object('available',coalesce((s->>'available')::boolean,false) AND p_order_id IS NOT NULL,'conflict',coalesce((s->>'conflict')::boolean,false),'order_id',p_order_id);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_status(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_status(uuid,uuid,uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.live_registration_reuse_apply(p_access_id uuid,p_order_id uuid DEFAULT NULL,p_mode text DEFAULT 'automatic',p_signals jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a live_selfservice_accesses; target record; r customer_registrations; s jsonb; d jsonb; v text; k text; patch jsonb; ids uuid[]:='{}'; n integer:=0;
BEGIN
 IF coalesce(auth.role(),'') <> 'service_role' AND (p_mode<>'button' OR auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events')) THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM live_selfservice_accesses WHERE id=p_access_id;
 IF a.whatsapp_confirmed_at IS NULL OR a.registered_at IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','not_confirmed'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.event_id::text||':registration-reuse:'||a.confirmed_phone_key,0));
 SELECT * INTO a FROM live_selfservice_accesses WHERE id=p_access_id FOR UPDATE;
 IF a.whatsapp_confirmed_at IS NULL OR a.registered_at IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','not_confirmed'); END IF;
 FOR target IN SELECT o.id,o.customer_id,o.registered_at,o.selfservice_cart_sent_at FROM orders o JOIN customers c ON c.id=o.customer_id
  WHERE o.event_id=a.event_id AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL
  AND jsonb_typeof(o.products)='array' AND jsonb_array_length(o.products)>0
  AND (p_order_id IS NULL OR o.id=p_order_id)
  AND (o.customer_id IN (SELECT customer_id FROM orders WHERE id=ANY(a.order_ids) AND event_id=a.event_id)
   OR (length(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'))>=10 AND public.event_phone_key(c.whatsapp)=a.confirmed_phone_key))
  ORDER BY o.id FOR UPDATE OF o
 LOOP
  n:=n+1; IF n>10 THEN RAISE EXCEPTION 'Mais de dez pedidos: confira com a cliente'; END IF;
  s:=public.live_registration_reuse_source(a.event_id,target.customer_id);
  IF NOT coalesce((s->>'available')::boolean,false) OR s->>'phone' IS DISTINCT FROM a.confirmed_phone THEN CONTINUE; END IF;
  d:=s->'details';
  SELECT * INTO r FROM customer_registrations WHERE order_id=target.id FOR UPDATE;
  IF r.id IS NOT NULL AND length(regexp_replace(coalesce(r.whatsapp,''),'\D','','g'))>=10 AND public.event_phone_key(r.whatsapp) IS DISTINCT FROM a.confirmed_phone_key THEN CONTINUE; END IF;
  IF r.id IS NOT NULL AND nullif(btrim(r.cpf),'') IS NOT NULL AND regexp_replace(r.cpf,'\D','','g') IS DISTINCT FROM regexp_replace(d->>'cpf','\D','','g') THEN CONTINUE; END IF;
  IF NOT public.live_registration_details_complete(to_jsonb(r)) THEN
   -- Only missing fields are filled; manual values and alternative addresses remain intact.
   patch:=coalesce(to_jsonb(r),'{}');
   FOREACH k IN ARRAY ARRAY['full_name','cpf','email','cep','address','address_number','complement','neighborhood','city','state'] LOOP
    IF nullif(btrim(patch->>k),'') IS NULL THEN patch:=jsonb_set(patch,ARRAY[k],to_jsonb(coalesce(d->>k,''))); END IF;
   END LOOP;
   patch:=patch||jsonb_build_object('whatsapp',a.confirmed_phone);
   INSERT INTO live_registration_reuses(order_id,access_id,criterion,mode,created_by) VALUES(target.id,(s->>'access_id')::uuid,s->>'criterion',p_mode,auth.uid()) ON CONFLICT(order_id,access_id) DO NOTHING;
   IF r.id IS NULL THEN
    INSERT INTO customer_registrations(order_id,full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state,fbp,fbc,client_ip,client_user_agent,event_source_url,selfservice_advertising_consent_id,selfservice_advertising_snapshot)
    VALUES(target.id,patch->>'full_name',patch->>'cpf',patch->>'email',a.confirmed_phone,patch->>'cep',patch->>'address',patch->>'address_number',patch->>'complement',patch->>'neighborhood',patch->>'city',patch->>'state',p_signals->>'fbp',p_signals->>'fbc',p_signals->>'client_ip',p_signals->>'client_user_agent',p_signals->>'event_source_url',nullif(p_signals->>'selfservice_advertising_consent_id','')::uuid,p_signals->'selfservice_advertising_snapshot');
   ELSE
    UPDATE customer_registrations SET full_name=patch->>'full_name',cpf=patch->>'cpf',email=patch->>'email',whatsapp=patch->>'whatsapp',cep=patch->>'cep',address=patch->>'address',address_number=patch->>'address_number',complement=patch->>'complement',neighborhood=patch->>'neighborhood',city=patch->>'city',state=patch->>'state' WHERE id=r.id;
   END IF;
  END IF;
  IF target.registered_at IS NULL OR NOT a.order_ids @> ARRAY[target.id] THEN
   INSERT INTO live_registration_reuses(order_id,access_id,criterion,mode,created_by) VALUES(target.id,(s->>'access_id')::uuid,s->>'criterion',p_mode,auth.uid()) ON CONFLICT(order_id,access_id) DO NOTHING;
  END IF;
  UPDATE orders SET registered_at=(s->>'registered_at')::timestamptz WHERE id=target.id AND registered_at IS NULL;
  ids:=array_append(ids,target.id);
 END LOOP;
 UPDATE live_selfservice_accesses SET order_ids=(SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(a.order_ids||ids) x),updated_at=now() WHERE id=a.id AND NOT order_ids @> ids;
 RETURN jsonb_build_object('ok',true,'order_ids',ids);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_apply(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_apply(uuid,uuid,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_reuse_for_order(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE o orders; s jsonb; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'events') THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM orders WHERE id=p_order_id;
 s:=public.live_registration_reuse_source(o.event_id,o.customer_id);
 IF NOT coalesce((s->>'available')::boolean,false) THEN RAISE EXCEPTION 'Confira com a cliente: cadastro confirmado indisponível ou conflitante'; END IF;
 result:=public.live_registration_reuse_apply((s->>'access_id')::uuid,p_order_id,'button');
 IF NOT (result->'order_ids' @> jsonb_build_array(p_order_id)) THEN RAISE EXCEPTION 'Confira com a cliente: pedido não elegível'; END IF;
 IF o.selfservice_cart_sent_at IS NULL THEN PERFORM public.selfservice_notify_late_order(p_order_id); END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_reuse_for_order(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.live_registration_reuse_for_order(uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.live_registration_pending_links(p_access_id uuid,p_order_ids uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT coalesce(array_agg(o.id ORDER BY o.created_at,o.id),'{}') FROM orders o JOIN live_selfservice_accesses a ON a.id=p_access_id AND a.event_id=o.event_id
 WHERE coalesce(auth.role(),'')='service_role' AND o.id=ANY(p_order_ids) AND a.order_ids @> ARRAY[o.id] AND o.selfservice_cart_sent_at IS NULL
 AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM live_registration_cart_reservations r WHERE r.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM live_followup_cart_leases l WHERE l.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM selfservice_message_queue q WHERE q.event_id=o.event_id AND q.kind='cart_link' AND (q.order_id=o.id OR q.payload->'order_ids' @> jsonb_build_array(o.id)))
$$;
REVOKE ALL ON FUNCTION public.live_registration_pending_links(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_pending_links(uuid,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_cart_enqueue(p_access_id uuid,p_order_ids uuid[],p_message_key text,p_number_id uuid,p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a live_selfservice_accesses; pending uuid[]; oid uuid;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM live_selfservice_accesses WHERE id=p_access_id;
 IF a.whatsapp_confirmed_at IS NULL OR cardinality(p_order_ids) NOT BETWEEN 1 AND 10 OR p_payload->'order_ids' IS DISTINCT FROM to_jsonb(p_order_ids) THEN RAISE EXCEPTION 'Envio inválido'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a.event_id::text||':registration-reuse:'||a.confirmed_phone_key,0));
 PERFORM 1 FROM orders WHERE id=ANY(p_order_ids) ORDER BY id FOR UPDATE;
 pending:=public.live_registration_pending_links(p_access_id,p_order_ids);
 IF cardinality(pending)<>cardinality(p_order_ids) OR EXISTS(SELECT 1 FROM selfservice_message_queue WHERE message_key=p_message_key) THEN RETURN false; END IF;
 FOREACH oid IN ARRAY p_order_ids LOOP
  INSERT INTO live_registration_cart_reservations(order_id,access_id,message_key) VALUES(oid,a.id,p_message_key);
 END LOOP;
 PERFORM public.selfservice_queue_enqueue(p_message_key,a.event_id,p_order_ids[1],'cart_link',a.confirmed_phone,p_number_id,p_payload);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_cart_enqueue(uuid,uuid[],text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_cart_enqueue(uuid,uuid[],text,uuid,jsonb) TO service_role;

-- Only the new-order callback selects the strict source; legacy resolver stays unchanged.
CREATE OR REPLACE FUNCTION public.selfservice_notify_late_order(p_order_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE secret text; worker_url text; o orders; s jsonb;
BEGIN
 SELECT * INTO o FROM orders WHERE id=p_order_id;
 IF o.id IS NULL OR o.is_paid OR coalesce(o.paid_externally,false) OR o.stage='cancelled' OR o.merged_into_order_id IS NOT NULL OR jsonb_typeof(o.products)<>'array' OR jsonb_array_length(o.products)=0 THEN RETURN; END IF;
 s:=public.live_registration_reuse_source(o.event_id,o.customer_id);
 IF NOT coalesce((s->>'available')::boolean,false) THEN RETURN; END IF;
 SELECT value INTO secret FROM internal_function_secrets WHERE key='cron_secret';
 SELECT coalesce(value->>'url',value #>> '{}') INTO worker_url FROM app_settings WHERE key='selfservice_queue_worker_url';
 IF secret IS NULL OR worker_url IS NULL THEN RETURN; END IF;
 PERFORM net.http_post(url:=replace(worker_url,'selfservice-message-worker','live-selfservice'),headers:=jsonb_build_object('Content-Type','application/json','x-cron-secret',secret),body:=jsonb_build_object('action','send_cart','orderId',p_order_id));
END $$;
REVOKE ALL ON FUNCTION public.selfservice_notify_late_order(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.selfservice_notify_late_order(uuid) TO service_role;
