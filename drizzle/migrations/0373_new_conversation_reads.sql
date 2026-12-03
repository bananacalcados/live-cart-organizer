CREATE OR REPLACE FUNCTION public.new_conversation_search_customers(p_term text, p_limit int DEFAULT 20, p_offset int DEFAULT 0)
RETURNS TABLE(id uuid, name text, phone text, city text, state text, email text, cpf text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE t text := lower(btrim(coalesce(p_term,''))); d text := regexp_replace(coalesce(p_term,''),'\D','','g');
 lim int := least(greatest(coalesce(p_limit,20),1),50); off int := greatest(coalesce(p_offset,0),0);
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'pos') THEN RAISE EXCEPTION 'Sem acesso ao PDV'; END IF;
 IF length(d) >= 8 THEN
  RETURN QUERY SELECT c.id,c.name,c.phone_e164,c.city,c.state,c.email,c.cpf FROM customers_unified c
   WHERE c.phone_suffix8 = right(d,8) AND coalesce(c.is_archived,false)=false ORDER BY c.name, c.id LIMIT lim OFFSET off;
 ELSIF length(t) >= 3 THEN
  -- prefix range on idx_customers_unified_name_ddd (btree lower(btrim(name)))
  RETURN QUERY SELECT c.id,c.name,c.phone_e164,c.city,c.state,c.email,c.cpf FROM customers_unified c
   WHERE lower(btrim(c.name)) >= t AND lower(btrim(c.name)) < t || chr(1114111)
     AND c.phone_e164 IS NOT NULL AND coalesce(c.is_archived,false)=false
   ORDER BY lower(btrim(c.name)), c.id LIMIT lim OFFSET off;
 END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.new_conversation_search_customers(text,int,int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.new_conversation_search_customers(text,int,int) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.new_conversation_contact_state(p_phone text)
RETURNS TABLE(whatsapp_number_id uuid, phone text, last_message_at timestamptz, last_incoming_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE d text := regexp_replace(coalesce(p_phone,''),'\D','','g'); v_n text := public.normalize_phone_br(p_phone); v_vars text[];
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) OR NOT public.has_module_access(auth.uid(),'pos') THEN RAISE EXCEPTION 'Sem acesso ao PDV'; END IF;
 IF length(d) < 10 THEN RETURN; END IF;
 v_vars := array_remove(ARRAY[p_phone, d, v_n, CASE WHEN v_n IS NOT NULL THEN left(v_n,4)||substr(v_n,6) END],NULL);
 RETURN QUERY SELECT DISTINCT ON (c.whatsapp_number_id) c.whatsapp_number_id, c.phone, c.last_message_at, c.last_incoming_at
  FROM whatsapp_conversations c WHERE c.phone = ANY(v_vars) AND c.whatsapp_number_id IS NOT NULL AND c.channel IS DISTINCT FROM 'instagram'
  ORDER BY c.whatsapp_number_id, c.last_message_at DESC NULLS LAST;
END $$;
REVOKE EXECUTE ON FUNCTION public.new_conversation_contact_state(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.new_conversation_contact_state(text) TO authenticated, service_role;