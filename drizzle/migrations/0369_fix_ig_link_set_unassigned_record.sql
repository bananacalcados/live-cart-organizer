CREATE OR REPLACE FUNCTION public.chat_ig_whatsapp_link_set(p_ig_user_id text, p_phone text, p_handle text DEFAULT NULL, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_phone text := public.normalize_phone_br(p_phone); v_h text := public._ig_handle_clean(p_handle); r_id uuid; r_ig text; r_h text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF coalesce(btrim(p_ig_user_id),'')='' THEN RAISE EXCEPTION 'Conversa do Instagram inválida'; END IF;
 IF v_phone IS NULL THEN RETURN jsonb_build_object('status','invalid_phone'); END IF;
 SELECT u.id,u.instagram_user_id,u.instagram_handle INTO r_id,r_ig,r_h FROM public.customers_unified u
  WHERE u.phone_suffix8=right(v_phone,8) AND u.merged_into_id IS NULL
  ORDER BY (u.phone_e164=v_phone) DESC, (u.instagram_user_id=p_ig_user_id) DESC NULLS LAST, u.last_purchase_at DESC NULLS LAST LIMIT 1 FOR UPDATE;
 IF r_id IS NOT NULL AND NOT p_confirm AND (
   (r_ig IS NOT NULL AND r_ig<>p_ig_user_id)
   OR (r_ig IS DISTINCT FROM p_ig_user_id AND public._ig_handle_clean(r_h) IS NOT NULL AND v_h IS NOT NULL AND public._ig_handle_clean(r_h)<>v_h)) THEN
  RETURN jsonb_build_object('status','conflict','phone',v_phone,'other_handle',r_h);
 END IF;
 UPDATE public.customers_unified SET instagram_user_id=NULL, updated_at=now() WHERE instagram_user_id=p_ig_user_id AND id IS DISTINCT FROM r_id;
 IF r_id IS NOT NULL THEN
  UPDATE public.customers_unified SET instagram_user_id=p_ig_user_id,
   instagram_handle=CASE WHEN v_h IS NOT NULL AND (instagram_handle IS NULL OR p_confirm) THEN v_h ELSE instagram_handle END, updated_at=now()
   WHERE id=r_id AND (instagram_user_id IS DISTINCT FROM p_ig_user_id OR (v_h IS NOT NULL AND (instagram_handle IS NULL OR p_confirm) AND instagram_handle IS DISTINCT FROM v_h));
 ELSE
  INSERT INTO public.customers_unified(name,phone_e164,phone_suffix8,instagram_handle,instagram_user_id)
  VALUES (coalesce(v_h,v_phone),v_phone,right(v_phone,8),v_h,p_ig_user_id) RETURNING id INTO r_id;
 END IF;
 RETURN jsonb_build_object('status','linked','id',r_id,'phone',v_phone);
END $$;
REVOKE ALL ON FUNCTION public.chat_ig_whatsapp_link_set(text,text,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_ig_whatsapp_link_set(text,text,text,boolean) TO authenticated, service_role;