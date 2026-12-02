CREATE OR REPLACE FUNCTION public.pos_seller_verify_pin(p_store_id uuid, p_pin text)
RETURNS TABLE(id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.name FROM public.pos_sellers s
  WHERE auth.uid() IS NOT NULL AND s.store_id = p_store_id AND s.is_active
    AND p_pin ~ '^\d{4}$' AND s.pin_code = p_pin
  LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public.pos_seller_verify_pin(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_seller_verify_pin(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pos_seller_pin_status(p_store_id uuid)
RETURNS TABLE(id uuid, has_pin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, (s.pin_code IS NOT NULL AND s.pin_code <> '') FROM public.pos_sellers s
  WHERE auth.uid() IS NOT NULL AND s.store_id = p_store_id
$$;
REVOKE EXECUTE ON FUNCTION public.pos_seller_pin_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_seller_pin_status(uuid) TO authenticated, service_role;

-- Fase 1: mesma abrangência de hoje (qualquer logado); restrição a admin/gerente fica para a fase 5.
CREATE OR REPLACE FUNCTION public.pos_seller_set_pin(p_seller_id uuid, p_pin text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF p_pin IS NOT NULL AND p_pin <> '' AND p_pin !~ '^\d{4}$' THEN RAISE EXCEPTION 'PIN deve ter 4 dígitos'; END IF;
  UPDATE public.pos_sellers SET pin_code = NULLIF(p_pin, ''), updated_at = now()
  WHERE id = p_seller_id AND pin_code IS DISTINCT FROM NULLIF(p_pin, '');
END $$;
REVOKE EXECUTE ON FUNCTION public.pos_seller_set_pin(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_seller_set_pin(uuid, text) TO authenticated, service_role;