-- Fecha a porta dos cadastros duplicados. Órfã = linha de loja real cujo barcode/sku não é de nenhuma variação do catálogo.
-- Gêmea = linha da MESMA loja, mesmo parent_sku, mesma cor e tamanho normalizados, que casa com uma variação.
CREATE OR REPLACE FUNCTION public._pos_orphan_twin(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT t.id FROM public.pos_products o
  JOIN public.pos_stores s ON s.id = o.store_id AND coalesce(s.is_simulation,false) = false
  JOIN public.pos_products t ON t.store_id = o.store_id AND t.id <> o.id AND t.parent_sku = o.parent_sku
   AND public._exp_attr_norm(t.color) = public._exp_attr_norm(o.color) AND public._exp_attr_norm(t.size) = public._exp_attr_norm(o.size)
  JOIN LATERAL (SELECT v.shopify_variant_id FROM public.product_variants v
     WHERE (nullif(t.barcode,'') IS NOT NULL AND v.gtin = t.barcode) OR (nullif(t.sku,'') IS NOT NULL AND v.sku = t.sku) LIMIT 1) tv ON true
  WHERE o.id = p_id AND btrim(coalesce(o.parent_sku,'')) <> ''
    AND public._exp_attr_norm(o.color) <> '' AND public._exp_attr_norm(o.size) <> ''
    AND NOT EXISTS (SELECT 1 FROM public.product_variants v WHERE nullif(o.barcode,'') IS NOT NULL AND v.gtin = o.barcode)
    AND NOT EXISTS (SELECT 1 FROM public.product_variants v WHERE nullif(o.sku,'') IS NOT NULL AND v.sku = o.sku)
  ORDER BY (tv.shopify_variant_id IS NOT NULL) DESC, t.is_active DESC NULLS LAST, coalesce(t.stock,0) DESC
  LIMIT 1 $$;

-- 1) Estoque que cair numa órfã com gêmea vai para a gêmea (a órfã fica como estava, em 0). Nunca quebra a venda.
CREATE OR REPLACE FUNCTION public.orphan_redirect_stock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_delta numeric; v_twin record; v_ctx record;
BEGIN
  v_delta := coalesce(NEW.stock,0) - CASE WHEN TG_OP = 'UPDATE' THEN coalesce(OLD.stock,0) ELSE 0 END;
  IF v_delta = 0 THEN RETURN NEW; END IF;
  BEGIN
    SELECT id, store_id, stock, sku, barcode, tiny_id, name INTO v_twin FROM public.pos_products
     WHERE id = public._pos_orphan_twin(NEW.id) FOR UPDATE;
    IF v_twin.id IS NULL THEN RETURN NEW; END IF;
    SELECT sale_id, sale_event, seller_id INTO v_ctx FROM public.pos_stock_adjustments
     WHERE product_id = NEW.id AND created_at >= now() ORDER BY created_at DESC LIMIT 1;
    BEGIN
      INSERT INTO public.pos_stock_adjustments(store_id, product_id, tiny_id, sku, barcode, product_name, direction, quantity, previous_stock, new_stock, reason, movement_type, user_name, sale_id, sale_event, seller_id)
      VALUES (v_twin.store_id, v_twin.id, v_twin.tiny_id, v_twin.sku, v_twin.barcode, coalesce(v_twin.name,'—'),
        CASE WHEN v_delta > 0 THEN 'in' ELSE 'out' END, abs(v_delta), coalesce(v_twin.stock,0), coalesce(v_twin.stock,0) + v_delta,
        format('Movimento de cadastro duplicado redirecionado (%s → %s)', coalesce(NEW.sku, NEW.barcode), coalesce(v_twin.sku, v_twin.barcode)),
        'transferencia', 'Sistema', v_ctx.sale_id, v_ctx.sale_event, v_ctx.seller_id);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO public.pos_stock_adjustments(store_id, product_id, tiny_id, sku, barcode, product_name, direction, quantity, previous_stock, new_stock, reason, movement_type, user_name)
      VALUES (v_twin.store_id, v_twin.id, v_twin.tiny_id, v_twin.sku, v_twin.barcode, coalesce(v_twin.name,'—'),
        CASE WHEN v_delta > 0 THEN 'in' ELSE 'out' END, abs(v_delta), coalesce(v_twin.stock,0), coalesce(v_twin.stock,0) + v_delta,
        format('Movimento de cadastro duplicado redirecionado (%s → %s)', coalesce(NEW.sku, NEW.barcode), coalesce(v_twin.sku, v_twin.barcode)),
        'transferencia', 'Sistema');
    END;
    UPDATE public.pos_products SET stock = coalesce(stock,0) + v_delta, updated_at = now() WHERE id = v_twin.id;
    NEW.stock := CASE WHEN TG_OP = 'UPDATE' THEN OLD.stock ELSE 0 END;
  EXCEPTION WHEN OTHERS THEN
    RETURN NEW;
  END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_b_orphan_redirect_stock ON public.pos_products;
CREATE TRIGGER trg_b_orphan_redirect_stock BEFORE INSERT OR UPDATE OF stock ON public.pos_products
  FOR EACH ROW EXECUTE FUNCTION public.orphan_redirect_stock();

-- 2) Item vendido com código de órfã nasce no cadastro do catálogo (sku/barcode/nome da gêmea), em todos os canais.
CREATE OR REPLACE FUNCTION public.pos_sale_item_orphan_to_twin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_store uuid; v_orphan uuid; v_twin record;
BEGIN
  IF nullif(NEW.barcode,'') IS NULL AND nullif(NEW.sku,'') IS NULL THEN RETURN NEW; END IF;
  BEGIN
    SELECT coalesce(stock_source_store_id, store_id) INTO v_store FROM public.pos_sales WHERE id = NEW.sale_id;
    SELECT p.id INTO v_orphan FROM public.pos_products p
     WHERE p.store_id = v_store AND ((nullif(NEW.barcode,'') IS NOT NULL AND p.barcode = NEW.barcode) OR (nullif(NEW.sku,'') IS NOT NULL AND p.sku = NEW.sku))
       AND public._pos_orphan_twin(p.id) IS NOT NULL
     LIMIT 1;
    IF v_orphan IS NULL THEN RETURN NEW; END IF;
    SELECT sku, barcode, name INTO v_twin FROM public.pos_products WHERE id = public._pos_orphan_twin(v_orphan);
    NEW.sku := coalesce(nullif(v_twin.sku,''), NEW.sku);
    NEW.barcode := coalesce(nullif(v_twin.barcode,''), NEW.barcode);
    NEW.product_name := coalesce(nullif(v_twin.name,''), NEW.product_name);
  EXCEPTION WHEN OTHERS THEN
    RETURN NEW;
  END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_pos_sale_item_orphan_to_twin ON public.pos_sale_items;
CREATE TRIGGER a_pos_sale_item_orphan_to_twin BEFORE INSERT ON public.pos_sale_items
  FOR EACH ROW EXECUTE FUNCTION public.pos_sale_item_orphan_to_twin();

-- 3) Nunca criar segunda variação para a mesma numeração (cor/tamanho iguais ignorando maiúsculas/acentos).
-- Dentro de espelhamentos automáticos só pula a criação; numa criação direta bloqueia com mensagem clara.
CREATE OR REPLACE FUNCTION public.variant_no_duplicate_size() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_existing text;
BEGIN
  IF public._exp_attr_norm(NEW.color) = '' AND public._exp_attr_norm(NEW.size) = '' THEN RETURN NEW; END IF;
  SELECT coalesce(nullif(sku,''), gtin, id::text) INTO v_existing FROM public.product_variants
   WHERE master_id = NEW.master_id AND public._exp_attr_norm(color) = public._exp_attr_norm(NEW.color)
     AND public._exp_attr_norm(size) = public._exp_attr_norm(NEW.size) LIMIT 1;
  IF v_existing IS NULL THEN RETURN NEW; END IF;
  IF public.is_sync_in_progress() OR pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'Essa cor e numeração já existem neste produto (%). Use a variação existente.', v_existing USING ERRCODE = 'unique_violation';
END $$;
DROP TRIGGER IF EXISTS trg_variant_no_duplicate_size ON public.product_variants;
CREATE TRIGGER trg_variant_no_duplicate_size BEFORE INSERT ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.variant_no_duplicate_size();

REVOKE ALL ON FUNCTION public._pos_orphan_twin(uuid), public.orphan_redirect_stock(), public.pos_sale_item_orphan_to_twin(), public.variant_no_duplicate_size() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._pos_orphan_twin(uuid) TO service_role;