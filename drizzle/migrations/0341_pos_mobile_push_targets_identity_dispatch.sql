CREATE OR REPLACE FUNCTION public.pos_push_note(p_reason text,p_message_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 INSERT INTO public.pos_push_skip_stats AS s(day,reason,n,last_message_id,last_at)
 VALUES((now() AT TIME ZONE 'America/Sao_Paulo')::date,p_reason,1,p_message_id,now())
 ON CONFLICT (day,reason) DO UPDATE SET n=s.n+1,last_message_id=EXCLUDED.last_message_id,last_at=now();
$$;

CREATE OR REPLACE FUNCTION public.pos_push_targets(p_message_id uuid,p_min_gap_seconds integer DEFAULT 5)
RETURNS TABLE(device_id uuid,endpoint text,p256dh text,auth_key text,title text,body text,url text,tag text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
#variable_conflict use_column
DECLARE m record; c record; v_assigned uuid; v_name text; v_label text; v_local timestamp; v_body text; v_conv text;
 v_mass boolean; v_base uuid[]; v_hours uuid[]; v_ready uuid[]; v_sent int;
BEGIN
 IF (SELECT value FROM public.app_settings WHERE key='pos_mobile_push') IS DISTINCT FROM '"on"'::jsonb THEN RETURN; END IF;
 SELECT w.id,w.phone,w.message,w.direction,w.is_group,w.is_mass_dispatch,w.channel,w.source,w.media_type,w.whatsapp_number_id,w.sender_name,w.created_at
  INTO m FROM public.whatsapp_messages w WHERE w.id=p_message_id;
 IF m.id IS NULL OR m.direction<>'incoming' THEN RETURN; END IF;
 IF m.is_group IS TRUE OR m.phone LIKE '%@g.us' THEN PERFORM public.pos_push_note('grupo',m.id); RETURN; END IF;
 IF m.is_mass_dispatch IS TRUE OR m.source='instagram_backfill' THEN PERFORM public.pos_push_note('automatica',m.id); RETURN; END IF;
 IF m.channel='instagram' AND NOT public.mobile_instagram_is_direct(m.message,m.source) THEN PERFORM public.pos_push_note('comentario_instagram',m.id); RETURN; END IF;
 SELECT x.sender_name,x.is_group INTO c FROM public.whatsapp_conversations x
  WHERE x.phone=m.phone AND x.instance_key=coalesce(m.whatsapp_number_id,'00000000-0000-0000-0000-000000000000'::uuid);
 IF c.is_group IS TRUE THEN PERFORM public.pos_push_note('grupo',m.id); RETURN; END IF;
 SELECT o.is_mass_dispatch INTO v_mass FROM public.whatsapp_messages o
  WHERE o.phone=m.phone AND o.whatsapp_number_id IS NOT DISTINCT FROM m.whatsapp_number_id
   AND o.created_at<=coalesce(m.created_at,now()) AND o.created_at>coalesce(m.created_at,now())-interval '48 hours' AND o.direction='outgoing'
  ORDER BY o.created_at DESC LIMIT 1;
 IF v_mass IS TRUE THEN PERFORM public.pos_push_note('disparo',m.id); RETURN; END IF;
 SELECT a.assigned_to INTO v_assigned FROM public.chat_conversation_assignments a WHERE a.phone=m.phone AND a.whatsapp_number_id IS NOT DISTINCT FROM m.whatsapp_number_id;
 v_local := now() AT TIME ZONE 'America/Sao_Paulo';
 v_conv := m.phone||':'||coalesce(m.whatsapp_number_id::text,'none');
 IF v_assigned IS NOT NULL THEN
  SELECT array_agg(d.id) INTO v_base FROM public.pos_push_devices d WHERE NOT d.paused AND d.seller_key=v_assigned
   AND public.is_team_member(d.user_id) AND public.has_module_access(d.user_id,'pos');
  IF v_base IS NULL THEN PERFORM public.pos_push_note('atribuida_sem_aparelho',m.id); END IF;
 END IF;
 IF v_base IS NULL THEN
  SELECT array_agg(d.id) INTO v_base FROM public.pos_push_devices d WHERE NOT d.paused
   AND d.store_id IN (SELECT sn.store_id FROM public.pos_store_whatsapp_numbers sn WHERE sn.whatsapp_number_id=m.whatsapp_number_id)
   AND public.is_team_member(d.user_id) AND public.has_module_access(d.user_id,'pos');
 END IF;
 IF v_base IS NULL THEN PERFORM public.pos_push_note('sem_destinatario',m.id); RETURN; END IF;
 SELECT array_agg(d.id) INTO v_hours FROM public.pos_push_devices d WHERE d.id=ANY(v_base)
  AND EXISTS (SELECT 1 FROM public.pos_store_business_hours h WHERE h.store_id=d.store_id AND h.weekday=extract(dow FROM v_local)::int
   AND v_local::time>=h.opens_at AND v_local::time<h.closes_at);
 IF v_hours IS NULL THEN PERFORM public.pos_push_note('fora_horario',m.id); RETURN; END IF;
 SELECT array_agg(d.id) INTO v_ready FROM public.pos_push_devices d WHERE d.id=ANY(v_hours)
  AND NOT (d.open_phone IS NOT DISTINCT FROM m.phone AND d.open_number_id IS NOT DISTINCT FROM m.whatsapp_number_id AND d.open_until>now());
 IF v_ready IS NULL THEN PERFORM public.pos_push_note('conversa_aberta',m.id); RETURN; END IF;
 SELECT coalesce(nullif(cc.custom_name,''),nullif(cc.display_name,'')) INTO v_name FROM public.chat_contacts cc WHERE cc.phone=m.phone LIMIT 1;
 v_name := coalesce(v_name,nullif(c.sender_name,''),nullif(m.sender_name,''),m.phone);
 SELECT n.label INTO v_label FROM public.whatsapp_numbers n WHERE n.id=m.whatsapp_number_id;
 v_body := CASE WHEN coalesce(btrim(m.message),'')<>'' THEN left(regexp_replace(m.message,'\s+',' ','g'),120)
  WHEN m.media_type IN ('image','sticker') THEN '📷 Foto' WHEN m.media_type='video' THEN '🎥 Vídeo' WHEN m.media_type IN ('audio','ptt') THEN '🎤 Áudio'
  WHEN m.media_type='document' THEN '📄 Documento' ELSE 'Nova mensagem' END;
 RETURN QUERY
 WITH claimed AS (
  INSERT INTO public.pos_push_rate AS r(device_id,conv_key,last_at) SELECT x,v_conv,now() FROM unnest(v_ready) x
  ON CONFLICT (device_id,conv_key) DO UPDATE SET last_at=now() WHERE r.last_at<now()-make_interval(secs=>greatest(p_min_gap_seconds,1))
  RETURNING r.device_id
 )
 SELECT d.id,d.endpoint,d.p256dh,d.auth_key,
  left(v_name,60)||CASE WHEN v_label IS NOT NULL THEN ' · '||left(v_label,30) ELSE '' END,
  v_body,
  '/m/pdv/whatsapp/'||m.phone||'/'||coalesce(m.whatsapp_number_id::text,'none')||'?loja='||d.store_id,
  'wa-'||v_conv
 FROM public.pos_push_devices d JOIN claimed ON claimed.device_id=d.id;
 GET DIAGNOSTICS v_sent = ROW_COUNT;
 PERFORM public.pos_push_note(CASE WHEN v_sent>0 THEN 'enviado' ELSE 'agrupado' END,m.id);
END $$;
REVOKE ALL ON FUNCTION public.pos_push_note(text,uuid),public.pos_push_targets(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pos_push_note(text,uuid),public.pos_push_targets(uuid,integer) TO service_role;