INSERT INTO public.app_settings(key,value) VALUES('pos_mobile_push','"off"'::jsonb) ON CONFLICT (key) DO NOTHING;

CREATE TABLE public.pos_store_business_hours(
 store_id uuid NOT NULL REFERENCES public.pos_stores(id) ON DELETE CASCADE,
 weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
 opens_at time NOT NULL, closes_at time NOT NULL CHECK (closes_at > opens_at),
 updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(store_id,weekday));
GRANT SELECT,INSERT,UPDATE,DELETE ON public.pos_store_business_hours TO authenticated;
GRANT ALL ON public.pos_store_business_hours TO service_role;
ALTER TABLE public.pos_store_business_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY pos_hours_team_read ON public.pos_store_business_hours FOR SELECT TO authenticated USING (public.is_team_member(auth.uid()));
CREATE POLICY pos_hours_admin_write ON public.pos_store_business_hours FOR ALL TO authenticated USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));

CREATE TABLE public.pos_push_devices(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL,
 store_id uuid NOT NULL REFERENCES public.pos_stores(id) ON DELETE CASCADE,
 seller_id uuid NOT NULL REFERENCES public.pos_sellers(id) ON DELETE CASCADE,
 seller_key uuid NOT NULL,
 endpoint text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) < 1000),
 p256dh text NOT NULL CHECK (length(p256dh) BETWEEN 40 AND 200),
 auth_key text NOT NULL CHECK (length(auth_key) BETWEEN 10 AND 100),
 paused boolean NOT NULL DEFAULT false,
 platform text,
 open_phone text, open_number_id uuid, open_until timestamptz,
 last_push_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX pos_push_devices_seller_idx ON public.pos_push_devices(seller_key) WHERE NOT paused;
CREATE INDEX pos_push_devices_store_idx ON public.pos_push_devices(store_id) WHERE NOT paused;
CREATE INDEX pos_push_devices_user_idx ON public.pos_push_devices(user_id);
CREATE INDEX pos_push_devices_seller_fk_idx ON public.pos_push_devices(seller_id);
GRANT SELECT,DELETE ON public.pos_push_devices TO authenticated;
GRANT ALL ON public.pos_push_devices TO service_role;
ALTER TABLE public.pos_push_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY pos_push_own_read ON public.pos_push_devices FOR SELECT TO authenticated USING (user_id=auth.uid());
CREATE POLICY pos_push_own_delete ON public.pos_push_devices FOR DELETE TO authenticated USING (user_id=auth.uid());

CREATE TABLE public.pos_push_rate(
 device_id uuid NOT NULL REFERENCES public.pos_push_devices(id) ON DELETE CASCADE,
 conv_key text NOT NULL, last_at timestamptz NOT NULL,
 PRIMARY KEY(device_id,conv_key));
CREATE INDEX pos_push_rate_last_idx ON public.pos_push_rate(last_at);
GRANT ALL ON public.pos_push_rate TO service_role;
ALTER TABLE public.pos_push_rate ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.pos_push_vapid(
 id smallint PRIMARY KEY DEFAULT 1 CHECK (id=1),
 public_key text NOT NULL, private_jwk jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now());
GRANT ALL ON public.pos_push_vapid TO service_role;
ALTER TABLE public.pos_push_vapid ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.pos_push_register(p_store_id uuid,p_seller_id uuid,p_endpoint text,p_p256dh text,p_auth text,p_platform text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_key uuid; v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'pos') THEN RAISE EXCEPTION 'Sem acesso ao PDV'; END IF;
 SELECT coalesce(s.linked_user_id,s.id) INTO v_key FROM public.pos_sellers s WHERE s.id=p_seller_id AND s.store_id=p_store_id AND s.is_active;
 IF v_key IS NULL THEN RAISE EXCEPTION 'Vendedora inválida para esta loja'; END IF;
 INSERT INTO public.pos_push_devices(user_id,store_id,seller_id,seller_key,endpoint,p256dh,auth_key,platform)
 VALUES(auth.uid(),p_store_id,p_seller_id,v_key,p_endpoint,p_p256dh,p_auth,left(p_platform,40))
 ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,store_id=EXCLUDED.store_id,seller_id=EXCLUDED.seller_id,seller_key=EXCLUDED.seller_key,
  p256dh=EXCLUDED.p256dh,auth_key=EXCLUDED.auth_key,platform=EXCLUDED.platform,open_phone=NULL,open_until=NULL,updated_at=now()
 RETURNING id INTO v_id;
 RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.pos_push_update(p_endpoint text,p_paused boolean DEFAULT NULL,p_open_phone text DEFAULT NULL,p_open_number_id uuid DEFAULT NULL,p_set_open boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE r public.pos_push_devices;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem sessão'; END IF;
 UPDATE public.pos_push_devices d SET
  paused=coalesce(p_paused,d.paused),
  open_phone=CASE WHEN p_set_open THEN p_open_phone ELSE d.open_phone END,
  open_number_id=CASE WHEN p_set_open THEN p_open_number_id ELSE d.open_number_id END,
  open_until=CASE WHEN NOT p_set_open THEN d.open_until WHEN p_open_phone IS NULL THEN NULL ELSE now()+interval '15 minutes' END,
  updated_at=now()
 WHERE d.endpoint=p_endpoint AND d.user_id=auth.uid() RETURNING * INTO r;
 IF r.id IS NULL THEN RETURN jsonb_build_object('registered',false); END IF;
 RETURN jsonb_build_object('registered',true,'paused',r.paused,'store_id',r.store_id,'seller_id',r.seller_id,
  'store_has_hours',EXISTS(SELECT 1 FROM public.pos_store_business_hours h WHERE h.store_id=r.store_id),
  'switch_on',(SELECT value FROM public.app_settings WHERE key='pos_mobile_push')='"on"'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.pos_push_targets(p_message_id uuid,p_min_gap_seconds integer DEFAULT 5)
RETURNS TABLE(device_id uuid,endpoint text,p256dh text,auth_key text,title text,body text,url text,tag text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
#variable_conflict use_column
DECLARE m record; c record; v_assigned uuid; v_name text; v_label text; v_local timestamp; v_body text; v_conv text;
BEGIN
 IF (SELECT value FROM public.app_settings WHERE key='pos_mobile_push') IS DISTINCT FROM '"on"'::jsonb THEN RETURN; END IF;
 SELECT w.id,w.phone,w.message,w.direction,w.is_group,w.is_mass_dispatch,w.channel,w.source,w.media_type,w.whatsapp_number_id,w.sender_name
  INTO m FROM public.whatsapp_messages w WHERE w.id=p_message_id;
 IF m.id IS NULL OR m.direction<>'incoming' OR m.is_group IS TRUE OR m.is_mass_dispatch IS TRUE OR m.source='instagram_backfill' OR m.phone LIKE '%@g.us' THEN RETURN; END IF;
 IF m.channel='instagram' AND NOT public.mobile_instagram_is_direct(m.message,m.source) THEN RETURN; END IF;
 SELECT x.last_outgoing_at,x.nm_last_outgoing_at,x.sender_name,x.is_group INTO c FROM public.whatsapp_conversations x
  WHERE x.phone=m.phone AND x.instance_key=coalesce(m.whatsapp_number_id,'00000000-0000-0000-0000-000000000000'::uuid);
 IF c.is_group IS TRUE THEN RETURN; END IF;
 IF c.last_outgoing_at IS NOT NULL AND (c.nm_last_outgoing_at IS NULL OR c.last_outgoing_at>c.nm_last_outgoing_at) THEN RETURN; END IF;
 SELECT a.assigned_to INTO v_assigned FROM public.chat_conversation_assignments a WHERE a.phone=m.phone AND a.whatsapp_number_id IS NOT DISTINCT FROM m.whatsapp_number_id;
 v_local := now() AT TIME ZONE 'America/Sao_Paulo';
 v_conv := m.phone||':'||coalesce(m.whatsapp_number_id::text,'none');
 SELECT coalesce(nullif(cc.custom_name,''),nullif(cc.display_name,'')) INTO v_name FROM public.chat_contacts cc WHERE cc.phone=m.phone LIMIT 1;
 v_name := coalesce(v_name,nullif(c.sender_name,''),nullif(m.sender_name,''),m.phone);
 SELECT n.label INTO v_label FROM public.whatsapp_numbers n WHERE n.id=m.whatsapp_number_id;
 v_body := CASE WHEN coalesce(btrim(m.message),'')<>'' THEN left(regexp_replace(m.message,'\s+',' ','g'),120)
  WHEN m.media_type IN ('image','sticker') THEN '📷 Foto' WHEN m.media_type='video' THEN '🎥 Vídeo' WHEN m.media_type IN ('audio','ptt') THEN '🎤 Áudio'
  WHEN m.media_type='document' THEN '📄 Documento' ELSE 'Nova mensagem' END;
 RETURN QUERY
 WITH cand AS (
  SELECT d.id,d.endpoint,d.p256dh,d.auth_key,d.store_id FROM public.pos_push_devices d
  WHERE NOT d.paused
   AND ((v_assigned IS NOT NULL AND d.seller_key=v_assigned)
     OR (v_assigned IS NULL AND d.store_id IN (SELECT sn.store_id FROM public.pos_store_whatsapp_numbers sn WHERE sn.whatsapp_number_id=m.whatsapp_number_id)))
   AND NOT (d.open_phone=m.phone AND d.open_number_id IS NOT DISTINCT FROM m.whatsapp_number_id AND d.open_until>now())
   AND EXISTS (SELECT 1 FROM public.pos_store_business_hours h WHERE h.store_id=d.store_id AND h.weekday=extract(dow FROM v_local)::int
     AND v_local::time>=h.opens_at AND v_local::time<h.closes_at)
   AND public.is_team_member(d.user_id) AND public.has_module_access(d.user_id,'pos')
 ), claimed AS (
  INSERT INTO public.pos_push_rate AS r(device_id,conv_key,last_at) SELECT cand.id,v_conv,now() FROM cand
  ON CONFLICT (device_id,conv_key) DO UPDATE SET last_at=now() WHERE r.last_at<now()-make_interval(secs=>greatest(p_min_gap_seconds,1))
  RETURNING r.device_id
 )
 SELECT cand.id,cand.endpoint,cand.p256dh,cand.auth_key,
  left(v_name,60)||CASE WHEN v_label IS NOT NULL THEN ' · '||left(v_label,30) ELSE '' END,
  v_body,
  '/m/pdv/whatsapp/'||m.phone||'/'||coalesce(m.whatsapp_number_id::text,'none')||'?loja='||cand.store_id,
  'wa-'||v_conv
 FROM cand JOIN claimed ON claimed.device_id=cand.id;
END $$;

CREATE OR REPLACE FUNCTION public.pos_push_drop(p_device_ids uuid[]) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 DELETE FROM public.pos_push_devices WHERE id=ANY(p_device_ids);
 DELETE FROM public.pos_push_rate WHERE last_at<now()-interval '2 days';
$$;

CREATE OR REPLACE FUNCTION public.pos_push_on_incoming() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
 PERFORM net.http_post(
  url := 'https://tqxhcyuxgqbzqwoidpie.supabase.co/functions/v1/pos-mobile-push',
  headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(SELECT value FROM internal_function_secrets WHERE key='cron_secret')),
  body := jsonb_build_object('message_id',NEW.id), timeout_milliseconds := 10000);
 RETURN NULL;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;
CREATE TRIGGER trg_pos_mobile_push AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
 WHEN (NEW.direction::text='incoming' AND NEW.is_group IS NOT TRUE AND NEW.is_mass_dispatch IS NOT TRUE AND NEW.source IS DISTINCT FROM 'instagram_backfill')
 EXECUTE FUNCTION public.pos_push_on_incoming();
ALTER TABLE public.whatsapp_messages DISABLE TRIGGER trg_pos_mobile_push;

CREATE OR REPLACE FUNCTION public.pos_mobile_push_set(p_on boolean) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Somente admin'; END IF;
 SET LOCAL lock_timeout = '2s';
 EXECUTE format('ALTER TABLE public.whatsapp_messages %s TRIGGER trg_pos_mobile_push', CASE WHEN p_on THEN 'ENABLE' ELSE 'DISABLE' END);
 UPDATE public.app_settings SET value=to_jsonb(CASE WHEN p_on THEN 'on' ELSE 'off' END),updated_at=now() WHERE key='pos_mobile_push';
 RETURN CASE WHEN p_on THEN 'on' ELSE 'off' END;
END $$;

REVOKE ALL ON FUNCTION public.pos_push_register(uuid,uuid,text,text,text,text),public.pos_push_update(text,boolean,text,uuid,boolean),public.pos_push_targets(uuid,integer),public.pos_push_drop(uuid[]),public.pos_push_on_incoming(),public.pos_mobile_push_set(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.pos_push_register(uuid,uuid,text,text,text,text),public.pos_push_update(text,boolean,text,uuid,boolean),public.pos_mobile_push_set(boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pos_push_targets(uuid,integer),public.pos_push_drop(uuid[]) TO service_role;