CREATE OR REPLACE FUNCTION public._exp_attr_norm(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT lower(regexp_replace(btrim(translate(coalesce(p,''),
    'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
    'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn')), '\s+', ' ', 'g')) $function$

;
CREATE OR REPLACE FUNCTION public.site_live_redirect_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_pe record; v_mov numeric;
begin
  -- REGRA DO DONO (23/11/2026) - NAO REMOVER: a loja Site/Live fica sempre com saldo zero.
  -- Qualquer saldo que cair nela (devolucao, cancelamento, ajuste) vai para a Loja Perola.
  if NEW.store_id <> '2bd2c08d-321c-47ee-98a9-e27e936818ab'::uuid or coalesce(NEW.stock,0) = 0 then return NEW; end if;
  if TG_OP = 'UPDATE' and NEW.stock is not distinct from OLD.stock then return NEW; end if;
  begin
    select id, stock, sku, barcode, tiny_id, name into v_pe from public.pos_products
     where store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid
       and ((coalesce(NEW.barcode,'') <> '' and barcode = NEW.barcode)
         or (coalesce(NEW.barcode,'') = '' and coalesce(NEW.sku,'') <> '' and sku = NEW.sku))
     order by stock desc limit 1 for update;
    if v_pe.id is null then return NEW; end if;
    v_mov := NEW.stock;
    insert into public.pos_stock_adjustments(store_id, product_id, tiny_id, sku, barcode, product_name, direction, quantity, previous_stock, new_stock, reason, movement_type, user_name)
    values ('1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid, v_pe.id, v_pe.tiny_id, v_pe.sku, v_pe.barcode, coalesce(v_pe.name,'—'),
      case when v_mov > 0 then 'in' else 'out' end, abs(v_mov), coalesce(v_pe.stock,0), coalesce(v_pe.stock,0) + v_mov,
      'Movimento da Site/Live redirecionado para a Pérola', 'transferencia', 'Sistema');
    update public.pos_products set stock = coalesce(stock,0) + v_mov, updated_at = now() where id = v_pe.id;
    NEW.stock := 0;
  exception when others then
    return NEW;
  end;
  return NEW;
end $function$

;
CREATE OR REPLACE FUNCTION public.log_pos_products_stock_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  recent_exists boolean;
  delta numeric;
BEGIN
  IF NEW.stock IS NOT DISTINCT FROM OLD.stock THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.pos_stock_adjustments
    WHERE product_id = NEW.id
      AND created_at > now() - interval '5 seconds'
  ) INTO recent_exists;

  IF recent_exists THEN
    RETURN NEW;
  END IF;

  delta := COALESCE(NEW.stock,0) - COALESCE(OLD.stock,0);

  INSERT INTO public.pos_stock_adjustments (
    store_id, product_id, sku, barcode, product_name,
    direction, quantity, previous_stock, new_stock,
    reason, movement_type
  ) VALUES (
    NEW.store_id, NEW.id, NEW.sku, NEW.barcode, COALESCE(NEW.name,'—'),
    CASE WHEN delta >= 0 THEN 'in' ELSE 'out' END,
    ABS(delta), OLD.stock, NEW.stock,
    'Ajuste direto sem classificação (blindagem automática)',
    'ajuste'
  );

  RETURN NEW;
END
$function$

;
CREATE OR REPLACE FUNCTION public.process_pos_sale_sale_event(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sale record;
  v_item record;
  v_product record;
  v_target_store uuid;
  v_target_is_sim boolean;
  v_new_stock numeric;
  v_adj_id uuid;
  v_payload jsonb;
  v_shopify_items jsonb := '[]'::jsonb;
  v_codes text[];
  v_anon_key text := 'x';
BEGIN
  SELECT id, status, store_id, stock_source_store_id, seller_id, external_source
    INTO v_sale
  FROM public.pos_sales WHERE id = p_sale_id;

  IF v_sale.id IS NULL OR v_sale.status NOT IN ('completed', 'paid', 'conditional') THEN
    RETURN;
  END IF;

  v_target_store := COALESCE(v_sale.stock_source_store_id, v_sale.store_id);
  SELECT COALESCE(is_simulation, false) INTO v_target_is_sim FROM public.pos_stores WHERE id = v_target_store;

  FOR v_item IN
    SELECT sku, barcode, quantity, product_name, variant_name
    FROM public.pos_sale_items WHERE sale_id = p_sale_id
  LOOP
    IF COALESCE(v_item.quantity, 0) <= 0 THEN CONTINUE; END IF;

    v_codes := ARRAY(SELECT DISTINCT unnest FROM unnest(ARRAY[v_item.barcode, v_item.sku]) WHERE unnest IS NOT NULL AND unnest <> '');
    IF array_length(v_codes,1) IS NULL THEN CONTINUE; END IF;

    -- NAO REMOVER (23/11/2026): se este item desta venda ja foi baixado (em qualquer loja), nao baixar de novo.
    -- Sem isto, um reprocessamento da venda escolhia outra loja e baixava o mesmo par duas vezes.
    IF EXISTS (
      SELECT 1 FROM public.pos_stock_adjustments x
      WHERE x.sale_id = p_sale_id AND x.sale_event = 'sale'
        AND (x.barcode = ANY(v_codes) OR x.sku = ANY(v_codes))
    ) THEN
      CONTINUE;
    END IF;

    v_product := NULL;

    -- REGRA DO DONO (23/11/2026) - NAO REMOVER: venda cuja loja de estoque e a Site/Live
    -- SEMPRE baixa da Loja Perola, mesmo que a Perola fique negativa. A Site/Live fica em zero.
    IF v_target_store = '2bd2c08d-321c-47ee-98a9-e27e936818ab'::uuid THEN
      SELECT p.id, p.store_id, p.stock, p.sku, p.barcode, p.tiny_id INTO v_product
      FROM public.pos_products p
      WHERE p.store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid
        AND (p.barcode = ANY(v_codes) OR p.sku = ANY(v_codes))
      ORDER BY (CASE WHEN p.barcode = ANY(v_codes) THEN 0 ELSE 1 END) LIMIT 1;
    END IF;

    IF NOT v_target_is_sim AND v_target_store <> '2bd2c08d-321c-47ee-98a9-e27e936818ab'::uuid THEN
      SELECT p.id, p.store_id, p.stock, p.sku, p.barcode, p.tiny_id INTO v_product
      FROM public.pos_products p JOIN public.pos_stores s ON s.id = p.store_id
      WHERE p.store_id = v_target_store AND s.is_simulation = false
        AND (p.barcode = ANY(v_codes) OR p.sku = ANY(v_codes))
        AND COALESCE(p.stock, 0) >= v_item.quantity
      ORDER BY (CASE WHEN p.barcode = ANY(v_codes) THEN 0 ELSE 1 END) LIMIT 1;
    END IF;

    IF v_product.id IS NULL THEN
      SELECT p.id, p.store_id, p.stock, p.sku, p.barcode, p.tiny_id INTO v_product
      FROM public.pos_products p JOIN public.pos_stores s ON s.id = p.store_id
      WHERE s.is_simulation = false
        AND (p.barcode = ANY(v_codes) OR p.sku = ANY(v_codes))
        AND COALESCE(p.stock, 0) >= v_item.quantity
      ORDER BY COALESCE(p.stock,0) DESC LIMIT 1;
    END IF;

    IF NOT v_target_is_sim AND v_target_store <> '2bd2c08d-321c-47ee-98a9-e27e936818ab'::uuid THEN
      SELECT p.id, p.store_id, p.stock, p.sku, p.barcode, p.tiny_id INTO v_product
      FROM public.pos_products p JOIN public.pos_stores s ON s.id = p.store_id
      WHERE p.store_id = v_target_store AND s.is_simulation = false
        AND (p.barcode = ANY(v_codes) OR p.sku = ANY(v_codes)) LIMIT 1;
    END IF;

    IF v_product.id IS NULL THEN
      SELECT p.id, p.store_id, p.stock, p.sku, p.barcode, p.tiny_id INTO v_product
      FROM public.pos_products p JOIN public.pos_stores s ON s.id = p.store_id
      WHERE s.is_simulation = false
        AND (p.barcode = ANY(v_codes) OR p.sku = ANY(v_codes))
      ORDER BY COALESCE(p.stock,0) DESC LIMIT 1;
    END IF;

    IF v_product.id IS NULL THEN
      INSERT INTO public.inventory_sale_unmatched_items(
        sale_id, item_code, product_name, variant_name, quantity, store_id, external_source
      ) VALUES (
        p_sale_id, COALESCE(v_codes[1], ''), COALESCE(v_item.product_name, ''),
        v_item.variant_name, v_item.quantity, v_target_store, v_sale.external_source
      ) ON CONFLICT (sale_id, item_code) DO NOTHING;
      CONTINUE;
    END IF;

    v_new_stock := COALESCE(v_product.stock, 0) - v_item.quantity;

    -- Blindagem contra reprocessamento: índice parcial exige WHERE explícito no ON CONFLICT.
    v_adj_id := NULL;
    INSERT INTO public.pos_stock_adjustments(
      store_id, product_id, tiny_id, sku, barcode, product_name,
      direction, quantity, previous_stock, new_stock, reason,
      seller_id, sale_id, sale_event, movement_type
    ) VALUES (
      v_product.store_id, v_product.id, v_product.tiny_id, v_product.sku, v_product.barcode,
      COALESCE(v_item.product_name, ''),
      'out', v_item.quantity, COALESCE(v_product.stock, 0), v_new_stock, 'pos_sale',
      v_sale.seller_id, p_sale_id, 'sale', 'venda'
    )
    ON CONFLICT (sale_id, product_id, sale_event) WHERE (sale_id IS NOT NULL) DO NOTHING
    RETURNING id INTO v_adj_id;

    IF v_adj_id IS NOT NULL THEN
      UPDATE public.pos_products SET stock = v_new_stock, updated_at = now() WHERE id = v_product.id;
      v_shopify_items := v_shopify_items || jsonb_build_object('barcode', v_product.barcode, 'sku', v_product.sku);
    END IF;
  END LOOP;

  IF jsonb_array_length(v_shopify_items) > 0 THEN
    v_payload := jsonb_build_object('sale_id', p_sale_id, 'sale_event', 'sale', 'items', v_shopify_items);
    PERFORM net.http_post(
      url     := 'https://tqxhcyuxgqbzqwoidpie.supabase.co/functions/v1/shopify-mirror-stock',
      headers := jsonb_build_object('Content-Type','application/json','apikey', v_anon_key,'Authorization','Bearer '||v_anon_key),
      body    := v_payload
    );
  END IF;
END;
$function$

;
