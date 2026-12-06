ALTER TABLE public.events ADD COLUMN IF NOT EXISTS self_service_lifetime_registration_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.events.self_service_lifetime_registration_enabled IS 'Cadastro vitalício C/E: confirmação em um toque e envio automático; desligado por padrão.';

CREATE OR REPLACE FUNCTION public.live_registration_address_summary(d jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT concat_ws(', ',nullif(btrim(d->>'address'),''),CASE WHEN nullif(btrim(d->>'address_number'),'') IS NOT NULL THEN 'nº ***' END,nullif(btrim(d->>'neighborhood'),''),nullif(concat_ws('/',nullif(btrim(d->>'city'),''),nullif(btrim(d->>'state'),'')),''))
$$;
REVOKE ALL ON FUNCTION public.live_registration_address_summary(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_address_summary(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_identify(p_access_id uuid,p_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a public.live_selfservice_accesses; s jsonb; seconds integer:=60; due timestamptz; oid uuid; candidates integer:=0; key text;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM public.live_selfservice_accesses WHERE id=p_access_id FOR UPDATE;
 IF a.id IS NULL OR public.selfservice_br_phone(a.entered_phone) IS DISTINCT FROM public.selfservice_br_phone(p_phone) OR a.whatsapp_confirmed_at IS NOT NULL
  OR NOT EXISTS(SELECT 1 FROM public.events e WHERE e.id=a.event_id AND e.operation_mode='whatsapp_autoatendimento' AND e.self_service_lifetime_registration_enabled) THEN RETURN jsonb_build_object('available',false); END IF;
 s:=public.live_registration_lifetime_source(p_phone);
 IF NOT coalesce((s->>'available')::boolean,false) OR NOT coalesce((s->>'confirmed')::boolean,false) OR NOT public.live_registration_details_complete(s->'details') THEN RETURN jsonb_build_object('available',false); END IF;
 SELECT CASE WHEN value->>'lifetime_auto_send_seconds' ~ '^[0-9]+$' THEN greatest(30,(value->>'lifetime_auto_send_seconds')::integer) ELSE 60 END INTO seconds FROM public.live_followup_settings WHERE id=true;
 seconds:=greatest(30,coalesce(seconds,60));
 UPDATE public.live_selfservice_accesses SET metadata=(coalesce(metadata,'{}')||jsonb_build_object('lifetime_flow','C','lifetime_source_access_id',s->>'access_id','lifetime_identified_at',now()))-'auto_reply_sent_at'-'auto_reply_case',updated_at=now() WHERE id=a.id;
 UPDATE public.live_followup_jobs SET status='cancelled',reason='registration_completed' WHERE access_id=a.id AND type='A' AND status='pending';
 a:=public.live_selfservice_accesses.* FROM public.live_selfservice_accesses WHERE id=p_access_id;
 IF a.whatsapp_confirmed_at IS NULL AND a.metadata->>'lifetime_auto_cancelled_at' IS NULL AND coalesce(array_length(a.order_ids,1),0)=1 THEN
  oid:=a.order_ids[1];
  SELECT count(*) INTO candidates FROM (SELECT o.id FROM public.orders o WHERE o.event_id=a.event_id AND o.phone_last4=right(regexp_replace(public.selfservice_br_phone(p_phone),'\D','','g'),4)
   AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL AND jsonb_typeof(o.products)='array' AND jsonb_array_length(o.products)>0 LIMIT 2) q;
  IF candidates=1 AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=oid AND o.event_id=a.event_id AND o.phone_last4=right(regexp_replace(public.selfservice_br_phone(p_phone),'\D','','g'),4)
    AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL AND o.selfservice_cart_sent_at IS NULL AND jsonb_typeof(o.products)='array' AND jsonb_array_length(o.products)>0)
   AND NOT public.purchase_ban_blocked('{}',oid,NULL)
   AND NOT EXISTS(SELECT 1 FROM public.live_registration_cart_reservations r WHERE r.order_id=oid)
   AND NOT EXISTS(SELECT 1 FROM public.live_followup_cart_leases l WHERE l.order_id=oid)
   AND NOT EXISTS(SELECT 1 FROM public.selfservice_message_queue q WHERE q.message_key='cart:'||oid OR (q.event_id=a.event_id AND q.kind='cart_link' AND (q.order_id=oid OR q.payload->'order_ids' @> jsonb_build_array(oid)))) THEN
   key:='lifetime-auto:'||oid;
   INSERT INTO public.selfservice_message_queue(message_key,event_id,order_id,kind,phone,whatsapp_number_id,payload,next_attempt_at)
   VALUES(key,a.event_id,oid,'lifetime_auto_cart',s->>'phone',NULL,jsonb_build_object('access_id',a.id,'order_id',oid),now()+make_interval(secs=>seconds))
   ON CONFLICT(message_key) DO NOTHING RETURNING next_attempt_at INTO due;
   IF due IS NULL THEN SELECT next_attempt_at INTO due FROM public.selfservice_message_queue WHERE message_key=key AND status='pending'; END IF;
  END IF;
 END IF;
 RETURN jsonb_build_object('available',true,'known',true,'lifetime_registration',true,'first_name',split_part(btrim(s#>>'{details,full_name}'),' ',1),'delivery_address',public.live_registration_address_summary(s->'details'),'auto_send_at',due,'auto_seconds',seconds);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_identify(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_identify(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_cancel(p_access_id uuid,p_phone text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a public.live_selfservice_accesses;
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM public.live_selfservice_accesses WHERE id=p_access_id FOR UPDATE;
 IF a.id IS NULL OR public.selfservice_br_phone(a.entered_phone) IS DISTINCT FROM public.selfservice_br_phone(p_phone) OR a.whatsapp_confirmed_at IS NOT NULL THEN RETURN false; END IF;
 UPDATE public.live_selfservice_accesses SET metadata=coalesce(metadata,'{}')||jsonb_build_object('lifetime_auto_cancelled_at',now()),updated_at=now() WHERE id=a.id;
 UPDATE public.selfservice_message_queue SET status='cancelled',last_error='cliente_editando_dados' WHERE kind='lifetime_auto_cart' AND status='pending' AND payload->>'access_id'=a.id::text;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_cancel(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_cancel(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.live_registration_lifetime_apply(p_access_id uuid,p_phone text,p_order_id uuid,p_mode text,p_alt_address jsonb,p_confirm_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a public.live_selfservice_accesses; s jsonb; d jsonb; target record; r public.customer_registrations; ids uuid[]:='{}'; targets uuid[]; patch jsonb; delivery jsonb; k text; candidates integer; target_phone text; stamp timestamptz:=now();
BEGIN
 IF coalesce(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso restrito' USING ERRCODE='42501'; END IF;
 IF p_mode NOT IN('confirmação_1_toque','automático') THEN RAISE EXCEPTION 'Modo inválido'; END IF;
 SELECT * INTO a FROM public.live_selfservice_accesses WHERE id=p_access_id FOR UPDATE;
 IF a.id IS NULL OR public.selfservice_br_phone(a.entered_phone) IS DISTINCT FROM public.selfservice_br_phone(p_phone) OR a.whatsapp_confirmed_at IS NOT NULL
  OR NOT EXISTS(SELECT 1 FROM public.events e WHERE e.id=a.event_id AND e.operation_mode='whatsapp_autoatendimento' AND e.self_service_lifetime_registration_enabled) THEN RETURN jsonb_build_object('ok',false,'reason','not_eligible'); END IF;
 s:=public.live_registration_lifetime_source(p_phone);
 IF NOT coalesce((s->>'available')::boolean,false) OR NOT coalesce((s->>'confirmed')::boolean,false) OR NOT public.live_registration_details_complete(s->'details') THEN RETURN jsonb_build_object('ok',false,'reason','source_unavailable'); END IF;
 d:=s->'details';
 IF p_alt_address IS NOT NULL AND (p_alt_address->>'cep' !~ '^[0-9]{8}$' OR nullif(btrim(p_alt_address->>'address'),'') IS NULL OR nullif(btrim(p_alt_address->>'address_number'),'') IS NULL OR nullif(btrim(p_alt_address->>'neighborhood'),'') IS NULL OR nullif(btrim(p_alt_address->>'city'),'') IS NULL OR p_alt_address->>'state' !~ '^[A-Z]{2}$') THEN RAISE EXCEPTION 'Endereço alternativo incompleto'; END IF;
 IF p_mode='automático' THEN
  IF p_order_id IS NULL OR coalesce(array_length(a.order_ids,1),0)<>1 OR a.order_ids[1] IS DISTINCT FROM p_order_id OR a.metadata->>'lifetime_auto_cancelled_at' IS NOT NULL THEN RETURN jsonb_build_object('ok',false,'reason','not_unique_or_cancelled'); END IF;
  SELECT count(*) INTO candidates FROM (SELECT o.id FROM public.orders o WHERE o.event_id=a.event_id AND o.phone_last4=right(regexp_replace(public.selfservice_br_phone(p_phone),'\D','','g'),4)
   AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL AND jsonb_typeof(o.products)='array' AND jsonb_array_length(o.products)>0 LIMIT 2) q;
  IF candidates<>1 OR public.purchase_ban_blocked('{}',p_order_id,NULL) THEN RETURN jsonb_build_object('ok',false,'reason','ambiguous_or_banned'); END IF;
  targets:=ARRAY[p_order_id];
 ELSE
  IF p_confirm_code IS NULL OR p_confirm_code !~ '^[A-Z0-9]{5}$' THEN RAISE EXCEPTION 'Código inválido'; END IF;
  targets:=coalesce(a.order_ids,'{}');
 END IF;
 IF cardinality(targets)>10 THEN RAISE EXCEPTION 'Muitos pedidos para confirmar'; END IF;
 FOREACH k IN ARRAY targets LOOP
  SELECT o.*,c.whatsapp AS customer_whatsapp INTO target FROM public.orders o JOIN public.customers c ON c.id=o.customer_id WHERE o.id=k::uuid AND o.event_id=a.event_id FOR UPDATE OF o;
  IF target.id IS NULL OR target.is_paid OR coalesce(target.paid_externally,false) OR target.stage='cancelled' OR target.merged_into_order_id IS NOT NULL OR jsonb_typeof(target.products)<>'array' OR jsonb_array_length(target.products)=0 THEN RETURN jsonb_build_object('ok',false,'reason','order_closed'); END IF;
  IF p_mode='automático' AND (target.phone_last4 IS DISTINCT FROM right(regexp_replace(public.selfservice_br_phone(p_phone),'\D','','g'),4) OR target.selfservice_cart_sent_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM public.selfservice_message_queue q WHERE q.message_key='cart:'||target.id OR (q.event_id=a.event_id AND q.kind='cart_link' AND (q.order_id=target.id OR q.payload->'order_ids' @> jsonb_build_array(target.id))))
    OR EXISTS(SELECT 1 FROM public.live_registration_cart_reservations rr WHERE rr.order_id=target.id) OR EXISTS(SELECT 1 FROM public.live_followup_cart_leases ll WHERE ll.order_id=target.id)) THEN RETURN jsonb_build_object('ok',false,'reason','already_contacted'); END IF;
  IF length(regexp_replace(coalesce(target.customer_whatsapp,''),'\D','','g'))>=10 AND NOT (s->'phones' @> jsonb_build_array(public.selfservice_br_phone(target.customer_whatsapp))) THEN RETURN jsonb_build_object('ok',false,'reason','phone_conflict'); END IF;
  SELECT * INTO r FROM public.customer_registrations WHERE order_id=target.id FOR UPDATE;
  IF r.id IS NOT NULL AND ((nullif(btrim(r.cpf),'') IS NOT NULL AND regexp_replace(r.cpf,'\D','','g') IS DISTINCT FROM regexp_replace(d->>'cpf','\D','','g'))
    OR (length(regexp_replace(coalesce(r.whatsapp,''),'\D','','g'))>=10 AND NOT (s->'phones' @> jsonb_build_array(public.selfservice_br_phone(r.whatsapp))))) THEN RETURN jsonb_build_object('ok',false,'reason','registration_conflict'); END IF;
  delivery:=coalesce(p_alt_address,d); target_phone:=CASE WHEN p_mode='automático' THEN s->>'phone' ELSE public.selfservice_br_phone(p_phone) END;
  patch:=coalesce(to_jsonb(r),'{}');
  FOREACH k IN ARRAY ARRAY['full_name','cpf','email','cep','address','address_number','complement','neighborhood','city','state'] LOOP
   IF nullif(btrim(patch->>k),'') IS NULL THEN patch:=jsonb_set(patch,ARRAY[k],to_jsonb(coalesce(delivery->>k,d->>k,''))); END IF;
  END LOOP;
  IF p_alt_address IS NOT NULL THEN
   FOREACH k IN ARRAY ARRAY['cep','address','address_number','complement','neighborhood','city','state'] LOOP patch:=jsonb_set(patch,ARRAY[k],to_jsonb(coalesce(p_alt_address->>k,''))); END LOOP;
  END IF;
  patch:=patch||jsonb_build_object('whatsapp',target_phone);
  IF r.id IS NULL THEN
   INSERT INTO public.customer_registrations(order_id,full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state)
   VALUES(target.id,patch->>'full_name',patch->>'cpf',patch->>'email',patch->>'whatsapp',patch->>'cep',patch->>'address',patch->>'address_number',patch->>'complement',patch->>'neighborhood',patch->>'city',patch->>'state');
  ELSIF NOT public.live_registration_details_complete(to_jsonb(r)) OR p_alt_address IS NOT NULL OR r.whatsapp IS DISTINCT FROM patch->>'whatsapp' THEN
   UPDATE public.customer_registrations SET full_name=patch->>'full_name',cpf=patch->>'cpf',email=patch->>'email',whatsapp=patch->>'whatsapp',cep=patch->>'cep',address=patch->>'address',address_number=patch->>'address_number',complement=patch->>'complement',neighborhood=patch->>'neighborhood',city=patch->>'city',state=patch->>'state' WHERE id=r.id;
  END IF;
  UPDATE public.orders SET registered_at=stamp WHERE id=target.id AND registered_at IS NULL;
  INSERT INTO public.live_registration_reuses(order_id,access_id,criterion,mode,created_by) VALUES(target.id,(s->>'access_id')::uuid,'lifetime_c',p_mode,NULL) ON CONFLICT(order_id,access_id) DO NOTHING;
  ids:=array_append(ids,target.id);
 END LOOP;
 UPDATE public.live_selfservice_accesses SET registered_at=coalesce(registered_at,stamp),form_draft=NULL,updated_at=stamp,
  confirm_code=CASE WHEN p_mode='confirmação_1_toque' THEN p_confirm_code ELSE confirm_code END,
  confirmed_phone=CASE WHEN p_mode='confirmação_1_toque' THEN NULL ELSE confirmed_phone END,confirmed_phone_key=CASE WHEN p_mode='confirmação_1_toque' THEN NULL ELSE confirmed_phone_key END,
  confirmed_number_id=CASE WHEN p_mode='confirmação_1_toque' THEN NULL ELSE confirmed_number_id END,confirm_message_id=CASE WHEN p_mode='confirmação_1_toque' THEN NULL ELSE confirm_message_id END,
  metadata=(coalesce(metadata,'{}')||jsonb_build_object('registration_details',d,'registration_reuse_origin',s->>'access_id','lifetime_flow','C','lifetime_source_access_id',s->>'access_id','lifetime_mode',p_mode,'lifetime_applied_at',stamp))-'auto_reply_sent_at'-'auto_reply_case'
  WHERE id=a.id;
 UPDATE public.live_followup_jobs SET status='cancelled',reason='registration_completed' WHERE type='A' AND status='pending' AND (access_id=a.id OR order_id=ANY(ids));
 RETURN jsonb_build_object('ok',true,'order_ids',ids,'access_id',a.id,'source_access_id',s->>'access_id','phone',s->>'phone','details',d,'delivery_address',public.live_registration_address_summary(coalesce(p_alt_address,d)),'registered_at',stamp);
END $$;
REVOKE ALL ON FUNCTION public.live_registration_lifetime_apply(uuid,text,uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.live_registration_lifetime_apply(uuid,text,uuid,text,jsonb,text) TO service_role;

DO $change$
DECLARE def text;
BEGIN
 SELECT pg_get_functiondef('public.live_registration_lifetime_send_source(uuid)'::regprocedure) INTO def;
 def:=replace(def,'mode=''button''','mode=''button'' OR (mode=''automático'' AND EXISTS(SELECT 1 FROM events e WHERE e.id=o.event_id AND e.self_service_lifetime_registration_enabled))');
 EXECUTE def;
 SELECT pg_get_functiondef('public.live_followup_source_contexts(integer)'::regprocedure) INTO def;
 def:=replace(def,'''instagram'',a.instagram)','''instagram'',a.instagram,''lifetime_flow'',a.metadata->>''lifetime_flow'')');
 EXECUTE def;
 SELECT pg_get_functiondef('public.live_followup_job_context(uuid)'::regprocedure) INTO def;
 def:=replace(def,'CASE WHEN j.type=''A'' AND public.live_registration_lifetime_order_source(o.customer_id,o.id)->>''available''=''true'' THEN now() END','CASE WHEN j.type=''A'' AND a.metadata->>''lifetime_flow''=''C'' THEN now() WHEN j.type=''A'' AND public.live_registration_lifetime_order_source(o.customer_id,o.id)->>''available''=''true'' THEN now() END');
 EXECUTE def;
END $change$;