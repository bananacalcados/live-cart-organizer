CREATE INDEX IF NOT EXISTS customers_unified_instagram_user_id_idx ON public.customers_unified (instagram_user_id) WHERE instagram_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public._ig_handle_clean(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT nullif(lower(regexp_replace(btrim(coalesce(p,'')),'^@+','')),'') $$;

CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link(p_ig_user_id text, p_handle text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_h text := public._ig_handle_clean(p_handle); v_linked jsonb; v_sug jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 SELECT jsonb_build_object('id',u.id,'name',u.name,'phone',u.phone_e164,'handle',u.instagram_handle) INTO v_linked
 FROM public.customers_unified u WHERE u.instagram_user_id=p_ig_user_id AND u.merged_into_id IS NULL AND u.phone_e164 IS NOT NULL ORDER BY u.updated_at DESC LIMIT 1;
 IF v_h IS NOT NULL THEN
  SELECT coalesce(jsonb_agg(s),'[]'::jsonb) INTO v_sug FROM (
   SELECT DISTINCT ON (right(phone,8)) * FROM (
    SELECT u.name, u.phone_e164 AS phone, 'cadastro' AS source FROM public.customers_unified u
     WHERE lower(u.instagram_handle) IN (v_h,'@'||v_h) AND u.merged_into_id IS NULL AND u.phone_e164 IS NOT NULL
    UNION ALL
    SELECT c.instagram_handle, public.normalize_phone_br(c.whatsapp), 'live' FROM public.customers c
     WHERE lower(regexp_replace(c.instagram_handle,'^@','')) = v_h AND public.normalize_phone_br(c.whatsapp) IS NOT NULL
   ) x ORDER BY right(phone,8), source LIMIT 5) s;
 END IF;
 RETURN jsonb_build_object('linked',v_linked,'suggestions',coalesce(v_sug,'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link_set(p_ig_user_id text, p_phone text, p_handle text DEFAULT NULL, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_phone text := public.normalize_phone_br(p_phone); v_h text := public._ig_handle_clean(p_handle); r record; v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF coalesce(btrim(p_ig_user_id),'')='' THEN RAISE EXCEPTION 'Conversa do Instagram inválida'; END IF;
 IF v_phone IS NULL THEN RETURN jsonb_build_object('status','invalid_phone'); END IF;
 SELECT u.id,u.instagram_user_id,u.instagram_handle INTO r FROM public.customers_unified u
  WHERE u.phone_suffix8=right(v_phone,8) AND u.merged_into_id IS NULL
  ORDER BY (u.phone_e164=v_phone) DESC, (u.instagram_user_id=p_ig_user_id) DESC NULLS LAST, u.last_purchase_at DESC NULLS LAST LIMIT 1 FOR UPDATE;
 IF FOUND AND NOT p_confirm AND (
   (r.instagram_user_id IS NOT NULL AND r.instagram_user_id<>p_ig_user_id)
   OR (r.instagram_user_id IS DISTINCT FROM p_ig_user_id AND public._ig_handle_clean(r.instagram_handle) IS NOT NULL AND v_h IS NOT NULL AND public._ig_handle_clean(r.instagram_handle)<>v_h)) THEN
  RETURN jsonb_build_object('status','conflict','phone',v_phone,'other_handle',r.instagram_handle);
 END IF;
 UPDATE public.customers_unified SET instagram_user_id=NULL, updated_at=now() WHERE instagram_user_id=p_ig_user_id AND (NOT FOUND OR id<>r.id);
 IF r.id IS NOT NULL THEN
  UPDATE public.customers_unified SET instagram_user_id=p_ig_user_id,
   instagram_handle=CASE WHEN v_h IS NOT NULL AND (instagram_handle IS NULL OR p_confirm) THEN v_h ELSE instagram_handle END, updated_at=now()
   WHERE id=r.id AND (instagram_user_id IS DISTINCT FROM p_ig_user_id OR (v_h IS NOT NULL AND (instagram_handle IS NULL OR p_confirm) AND instagram_handle IS DISTINCT FROM v_h));
  v_id := r.id;
 ELSE
  INSERT INTO public.customers_unified(name,phone_e164,phone_suffix8,instagram_handle,instagram_user_id)
  VALUES (coalesce(v_h,v_phone),v_phone,right(v_phone,8),v_h,p_ig_user_id) RETURNING id INTO v_id;
 END IF;
 RETURN jsonb_build_object('status','linked','id',v_id,'phone',v_phone);
END $$;

CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link_clear(p_ig_user_id text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 UPDATE public.customers_unified SET instagram_user_id=NULL, updated_at=now() WHERE instagram_user_id=p_ig_user_id;
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.chat_whatsapp_ig_link(p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_phone text := public.normalize_phone_br(p_phone); r record; v_num uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF v_phone IS NULL THEN RETURN NULL; END IF;
 SELECT u.instagram_user_id,u.instagram_handle INTO r FROM public.customers_unified u
  WHERE u.phone_suffix8=right(v_phone,8) AND u.merged_into_id IS NULL AND u.instagram_user_id IS NOT NULL ORDER BY u.updated_at DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT c.whatsapp_number_id INTO v_num FROM public.whatsapp_conversations c WHERE c.phone=r.instagram_user_id AND c.channel='instagram' ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
 RETURN jsonb_build_object('ig_user_id',r.instagram_user_id,'handle',r.instagram_handle,'number_id',v_num);
END $$;

CREATE OR REPLACE FUNCTION public.mobile_contact_instances(p_store_id uuid, p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE d text := regexp_replace(coalesce(p_phone,''),'\D','','g'); v_n text := public.normalize_phone_br(p_phone); v_vars text[]; v jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'pos') THEN RAISE EXCEPTION 'Sem acesso ao PDV'; END IF;
 v_vars := array_remove(ARRAY[p_phone, d, v_n, CASE WHEN v_n IS NOT NULL THEN left(v_n,4)||substr(v_n,6) END],NULL);
 WITH nums AS (
  SELECT w.id,w.label,w.provider,w.is_active FROM public.whatsapp_numbers_safe w
  WHERE w.is_active AND (NOT EXISTS (SELECT 1 FROM public.pos_store_whatsapp_numbers s WHERE s.store_id=p_store_id)
   OR w.id IN (SELECT s.whatsapp_number_id FROM public.pos_store_whatsapp_numbers s WHERE s.store_id=p_store_id))
 ), hist AS (
  SELECT DISTINCT ON (c.whatsapp_number_id) c.whatsapp_number_id,c.phone,c.last_message_at FROM public.whatsapp_conversations c
  WHERE c.phone = ANY(v_vars) AND c.channel IS DISTINCT FROM 'instagram' ORDER BY c.whatsapp_number_id,c.last_message_at DESC NULLS LAST
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('id',n.id,'label',n.label,'provider',n.provider,'phone',h.phone,'last_message_at',h.last_message_at) ORDER BY h.last_message_at DESC NULLS LAST,n.label),'[]'::jsonb)
 INTO v FROM nums n LEFT JOIN hist h ON h.whatsapp_number_id=n.id;
 RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.mobile_conversations_mark_read(p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE it jsonb; n integer; v_out jsonb := '[]'::jsonb; v_num uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF jsonb_array_length(coalesce(p_items,'[]'::jsonb))>100 THEN RAISE EXCEPTION 'Máximo de 100 conversas por vez'; END IF;
 FOR it IN SELECT * FROM jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) LOOP
  BEGIN
   v_num := nullif(it->>'number_id','')::uuid;
   UPDATE public.whatsapp_messages m SET status='read' WHERE m.phone=it->>'phone' AND m.direction='incoming' AND m.status IS DISTINCT FROM 'read'
    AND m.whatsapp_number_id IS NOT DISTINCT FROM v_num;
   GET DIAGNOSTICS n=ROW_COUNT;
   v_out := v_out || jsonb_build_object('phone',it->>'phone','number_id',v_num,'ok',true,'updated',n);
  EXCEPTION WHEN OTHERS THEN
   v_out := v_out || jsonb_build_object('phone',it->>'phone','number_id',it->>'number_id','ok',false,'error',SQLERRM);
  END;
 END LOOP;
 RETURN v_out;
END $$;

REVOKE ALL ON FUNCTION public._ig_handle_clean(text), public.chat_ig_whatsapp_link(text,text), public.chat_ig_whatsapp_link_set(text,text,text,boolean), public.chat_ig_whatsapp_link_clear(text), public.chat_whatsapp_ig_link(text), public.mobile_contact_instances(uuid,text), public.mobile_conversations_mark_read(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._ig_handle_clean(text), public.chat_ig_whatsapp_link(text,text), public.chat_ig_whatsapp_link_set(text,text,text,boolean), public.chat_ig_whatsapp_link_clear(text), public.chat_whatsapp_ig_link(text), public.mobile_contact_instances(uuid,text), public.mobile_conversations_mark_read(jsonb) TO authenticated, service_role;