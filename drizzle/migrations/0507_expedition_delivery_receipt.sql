SET lock_timeout = '3s';

ALTER TABLE public.pos_sales
  ADD COLUMN IF NOT EXISTS delivery_receipt_path text,
  ADD COLUMN IF NOT EXISTS delivery_receipt_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_receipt_by uuid;

CREATE OR REPLACE FUNCTION public.expedition_set_delivery_receipt(p_sale_ids uuid[], p_path text)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_sale_ids IS NULL OR cardinality(p_sale_ids) = 0 OR cardinality(p_sale_ids) > 50 THEN
    RAISE EXCEPTION 'invalid_sales' USING ERRCODE = '22023';
  END IF;
  IF v_path IS NOT NULL AND (length(v_path) > 300 OR v_path LIKE '%..%') THEN
    RAISE EXCEPTION 'invalid_path' USING ERRCODE = '22023';
  END IF;
  UPDATE public.pos_sales s
     SET delivery_receipt_path = v_path,
         delivery_receipt_at = CASE WHEN v_path IS NULL THEN NULL ELSE now() END,
         delivery_receipt_by = CASE WHEN v_path IS NULL THEN NULL ELSE auth.uid() END
   WHERE s.id = ANY (p_sale_ids)
     AND s.delivery_receipt_path IS DISTINCT FROM v_path;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expedition_set_delivery_receipt(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_set_delivery_receipt(uuid[], text) TO authenticated, service_role;

CREATE POLICY "staff read delivery receipts" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'delivery-receipts' AND (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR (SELECT public.has_role((SELECT auth.uid()), 'manager'::public.app_role))
    OR (SELECT public.has_module_access((SELECT auth.uid()), 'pos'))
    OR (SELECT public.has_module_access((SELECT auth.uid()), 'expedition'))
  ));

CREATE POLICY "staff upload delivery receipts" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'delivery-receipts' AND (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR (SELECT public.has_role((SELECT auth.uid()), 'manager'::public.app_role))
    OR (SELECT public.has_module_access((SELECT auth.uid()), 'pos'))
    OR (SELECT public.has_module_access((SELECT auth.uid()), 'expedition'))
  ));