CREATE OR REPLACE FUNCTION public.launch_variant_initial_stock(p_variant_id uuid, p_store_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store_id uuid := p_store_id;
  v_gtin text;
  v_quantity integer;
  v_product_id uuid;
  v_stock numeric;
BEGIN
  IF p_store_id = '2bd2c08d-321c-47ee-98a9-e27e936818ab' THEN
    v_store_id := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2';
  END IF;

  SELECT v.gtin, v.initial_stock
    INTO v_gtin, v_quantity
    FROM public.product_variants v
   WHERE v.id = p_variant_id
     AND v.initial_stock > 0
     AND v.created_at > now() - interval '30 minutes';

  IF v_gtin IS NULL OR v_quantity IS NULL OR v_quantity <= 0 THEN
    RETURN 0;
  END IF;

  SELECT p.id, p.stock
    INTO v_product_id, v_stock
    FROM public.pos_products p
   WHERE p.store_id = v_store_id
     AND p.barcode = v_gtin
   FOR UPDATE;

  IF v_product_id IS NULL OR v_stock <> 0 THEN
    RETURN 0;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.pos_stock_adjustments a
     WHERE a.product_id = v_product_id
  ) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.pos_stock_adjustments (
    store_id,
    product_id,
    barcode,
    product_name,
    direction,
    quantity,
    previous_stock,
    new_stock,
    reason,
    movement_type
  )
  SELECT
    v_store_id,
    p.id,
    p.barcode,
    p.name,
    'in',
    v_quantity,
    0,
    v_quantity,
    'Entrada inicial do cadastro da cor',
    'entrada'
    FROM public.pos_products p
   WHERE p.id = v_product_id;

  UPDATE public.pos_products
     SET stock = v_quantity
   WHERE id = v_product_id;

  RETURN v_quantity;
END;
$$;

REVOKE ALL ON FUNCTION public.launch_variant_initial_stock(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.launch_variant_initial_stock(uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.launch_variant_initial_stock(uuid, uuid) TO service_role;