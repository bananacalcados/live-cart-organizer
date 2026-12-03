CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link(p_ig_user_id text, p_handle text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_c jsonb; v_link jsonb; v_n int; v_phone text; v_src text; v_conf boolean := false; v_name text; v_uid uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('phone',r.phone,'name',r.name,'instagram',r.instagram,'source',r.source,'confirmed',r.confirmed)),'[]'::jsonb), count(*)
  INTO v_c, v_n FROM public.resolve_instagram_customer(p_handle, p_ig_user_id) r WHERE coalesce(r.phone,'')<>'';
 IF v_n>0 AND (v_n=1 OR (v_c->0->>'confirmed')::boolean) THEN
  v_phone := v_c->0->>'phone'; v_conf := (v_c->0->>'confirmed')::boolean; v_src := CASE WHEN v_conf THEN 'vinculo' ELSE 'automatico' END; v_name := v_c->0->>'name';
 ELSE
  SELECT u.phone_e164, u.name INTO v_phone, v_name FROM public.customers_unified u
   WHERE u.instagram_user_id=p_ig_user_id AND u.merged_into_id IS NULL AND u.phone_e164 IS NOT NULL ORDER BY u.updated_at DESC LIMIT 1;
  IF v_phone IS NOT NULL THEN v_src := 'cadastro'; v_conf := true; END IF;
 END IF;
 IF v_phone IS NOT NULL THEN
  SELECT u.id, coalesce(v_name,u.name) INTO v_uid, v_name FROM public.customers_unified u
   WHERE u.phone_suffix8=right(regexp_replace(v_phone,'\D','','g'),8) AND u.merged_into_id IS NULL ORDER BY u.last_purchase_at DESC NULLS LAST LIMIT 1;
  v_link := jsonb_build_object('id',v_uid,'name',v_name,'phone',regexp_replace(v_phone,'\D','','g'),'handle',p_handle,'source',v_src,'confirmed',v_conf);
 END IF;
 RETURN jsonb_build_object('linked',v_link,'suggestions',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',e->>'name','phone',regexp_replace(e->>'phone','\D','','g'),'source',e->>'source')),'[]'::jsonb) FROM jsonb_array_elements(v_c) e));
END $$;

ALTER FUNCTION public.chat_ig_whatsapp_link_set(text,text,text,boolean) RENAME TO _chat_ig_unified_set;
REVOKE ALL ON FUNCTION public._chat_ig_unified_set(text,text,text,boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link_set(p_ig_user_id text, p_phone text, p_handle text DEFAULT NULL, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_phone text := public.normalize_phone_br(p_phone); v_other text; v_res jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF coalesce(btrim(p_ig_user_id),'')='' THEN RAISE EXCEPTION 'Conversa do Instagram inválida'; END IF;
 IF v_phone IS NULL THEN RETURN jsonb_build_object('status','invalid_phone'); END IF;
 SELECT coalesce(l.username_norm,'') INTO v_other FROM public.instagram_customer_links l
  WHERE l.status='confirmed' AND l.ig_user_id<>p_ig_user_id AND right(regexp_replace(l.phone,'\D','','g'),8)=right(v_phone,8) LIMIT 1;
 IF v_other IS NOT NULL AND NOT p_confirm THEN RETURN jsonb_build_object('status','conflict','phone',v_phone,'other_handle',nullif(v_other,'')); END IF;
 v_res := public._chat_ig_unified_set(p_ig_user_id, p_phone, p_handle, p_confirm);
 IF v_res->>'status'<>'linked' THEN RETURN v_res; END IF;
 UPDATE public.instagram_customer_links SET status='rejected', updated_at=now()
  WHERE status='confirmed' AND ((ig_user_id=p_ig_user_id AND right(regexp_replace(phone,'\D','','g'),8)<>right(v_phone,8))
   OR (ig_user_id<>p_ig_user_id AND right(regexp_replace(phone,'\D','','g'),8)=right(v_phone,8)));
 INSERT INTO public.instagram_customer_links(ig_user_id,username_norm,phone,customer_id,status,created_by,updated_at)
 VALUES (p_ig_user_id, public._ig_handle_clean(p_handle), v_phone, (v_res->>'id')::uuid, 'confirmed', auth.uid(), now())
 ON CONFLICT (ig_user_id,phone) DO UPDATE SET status='confirmed', username_norm=coalesce(EXCLUDED.username_norm,instagram_customer_links.username_norm), customer_id=EXCLUDED.customer_id, updated_at=now()
  WHERE instagram_customer_links.status IS DISTINCT FROM 'confirmed' OR instagram_customer_links.customer_id IS DISTINCT FROM EXCLUDED.customer_id;
 RETURN v_res;
END $$;

DROP FUNCTION IF EXISTS public.chat_ig_whatsapp_link_clear(text);
CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link_clear(p_ig_user_id text, p_phone text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer; m integer := 0; v_p text := public.normalize_phone_br(p_phone);
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 UPDATE public.customers_unified SET instagram_user_id=NULL, updated_at=now() WHERE instagram_user_id=p_ig_user_id;
 GET DIAGNOSTICS n=ROW_COUNT;
 UPDATE public.instagram_customer_links SET status='rejected', updated_at=now() WHERE ig_user_id=p_ig_user_id AND status='confirmed';
 GET DIAGNOSTICS m=ROW_COUNT;
 IF v_p IS NOT NULL THEN
  INSERT INTO public.instagram_customer_links(ig_user_id,phone,status,created_by,updated_at)
  VALUES (p_ig_user_id, v_p,'rejected',auth.uid(),now())
  ON CONFLICT (ig_user_id,phone) DO UPDATE SET status='rejected', updated_at=now() WHERE instagram_customer_links.status<>'rejected';
 END IF;
 RETURN n+m;
END $$;

CREATE OR REPLACE FUNCTION public.chat_whatsapp_ig_link(p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_phone text := public.normalize_phone_br(p_phone); v_ig text; v_h text; v_num uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF v_phone IS NULL THEN RETURN NULL; END IF;
 SELECT l.ig_user_id, l.username_norm INTO v_ig, v_h FROM public.instagram_customer_links l
  WHERE l.status='confirmed' AND l.phone IN (v_phone, regexp_replace(p_phone,'\D','','g'), left(v_phone,4)||substr(v_phone,6)) ORDER BY l.updated_at DESC LIMIT 1;
 IF v_ig IS NULL THEN
  SELECT u.instagram_user_id,u.instagram_handle INTO v_ig, v_h FROM public.customers_unified u
   WHERE u.phone_suffix8=right(v_phone,8) AND u.merged_into_id IS NULL AND u.instagram_user_id IS NOT NULL ORDER BY u.updated_at DESC LIMIT 1;
 END IF;
 IF v_ig IS NULL THEN RETURN NULL; END IF;
 SELECT c.whatsapp_number_id INTO v_num FROM public.whatsapp_conversations c WHERE c.phone=v_ig AND c.channel='instagram' ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
 RETURN jsonb_build_object('ig_user_id',v_ig,'handle',v_h,'number_id',v_num);
END $$;

REVOKE ALL ON FUNCTION public.chat_ig_whatsapp_link(text,text), public.chat_ig_whatsapp_link_set(text,text,text,boolean), public.chat_ig_whatsapp_link_clear(text,text), public.chat_whatsapp_ig_link(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_ig_whatsapp_link(text,text), public.chat_ig_whatsapp_link_set(text,text,text,boolean), public.chat_ig_whatsapp_link_clear(text,text), public.chat_whatsapp_ig_link(text) TO authenticated, service_role;