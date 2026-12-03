CREATE OR REPLACE FUNCTION public.mobile_contact_instances(p_store_id uuid, p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE d text := regexp_replace(coalesce(p_phone,''),'\D','','g'); v_n text := public.normalize_phone_br(p_phone); v_vars text[]; v jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'pos') THEN RAISE EXCEPTION 'Sem acesso ao PDV'; END IF;
 v_vars := array_remove(ARRAY[p_phone, d, v_n, CASE WHEN v_n IS NOT NULL THEN left(v_n,4)||substr(v_n,6) END],NULL);
 WITH nums AS (
  SELECT w.id,w.label,w.provider FROM public.whatsapp_numbers_safe w
  WHERE w.is_active AND coalesce(w.provider,'') NOT IN ('instagram','messenger')
   AND (NOT EXISTS (SELECT 1 FROM public.pos_store_whatsapp_numbers s WHERE s.store_id=p_store_id)
   OR w.id IN (SELECT s.whatsapp_number_id FROM public.pos_store_whatsapp_numbers s WHERE s.store_id=p_store_id))
 ), hist AS (
  SELECT DISTINCT ON (c.whatsapp_number_id) c.whatsapp_number_id,c.phone,c.last_message_at FROM public.whatsapp_conversations c
  WHERE c.phone = ANY(v_vars) AND c.channel IS DISTINCT FROM 'instagram' ORDER BY c.whatsapp_number_id,c.last_message_at DESC NULLS LAST
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('id',n.id,'label',n.label,'provider',n.provider,'phone',h.phone,'last_message_at',h.last_message_at) ORDER BY h.last_message_at DESC NULLS LAST,n.label),'[]'::jsonb)
 INTO v FROM nums n LEFT JOIN hist h ON h.whatsapp_number_id=n.id;
 RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.mobile_contact_instances(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mobile_contact_instances(uuid,text) TO authenticated, service_role;