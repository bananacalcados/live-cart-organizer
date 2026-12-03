-- Regra do dono: o cadastro de um produto vale para TODAS as lojas reais (simulação fica fora). Saldos nunca mudam aqui.
CREATE OR REPLACE FUNCTION public.variant_pos_product(p_variant_id uuid, p_store_id uuid)
 RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  -- NÃO REMOVER: o cadastro vale para todas as lojas. Casa primeiro pelo código de barras da variação;
  -- se a loja tiver a linha com outro código de barras, casa pelo SKU (evita "sem cadastro nesta loja").
  select pp.id from public.product_variants v
  join public.pos_products pp on pp.store_id = p_store_id
   and ((nullif(v.gtin,'') is not null and pp.barcode = v.gtin)
     or (nullif(v.sku,'') is not null and pp.sku = v.sku))
  where v.id = p_variant_id
  order by (nullif(v.gtin,'') is not null and pp.barcode = v.gtin) desc, pp.is_active desc nulls last, pp.updated_at desc nulls last
  limit 1
$function$;

CREATE OR REPLACE FUNCTION public.ensure_variant_pos_rows(p_variant_id uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
-- NÃO REMOVER: toda variação ativa precisa existir em TODAS as lojas reais (estoque zerado onde não há par).
declare v record; m record; s record; n int := 0; v_color text; v_size text; v_variant text; v_name text;
begin
  select * into v from product_variants where id = p_variant_id and is_active;
  if not found or (nullif(v.sku,'') is null and nullif(v.gtin,'') is null) then return 0; end if;
  select * into m from products_master where id = v.master_id;
  if not found or coalesce(m.is_active, true) = false then return 0; end if;
  v_color := btrim(coalesce(v.color,'')); v_size := btrim(coalesce(v.size,''));
  v_variant := regexp_replace(btrim(v_color||' '||v_size), '\s+', ' ', 'g');
  v_name := regexp_replace(btrim(m.name||' - '||v_color||' '||v_size), '\s+', ' ', 'g');
  for s in select id from pos_stores where is_active and coalesce(is_simulation,false) = false loop
    if public.variant_pos_product(v.id, s.id) is null then
      begin
        insert into pos_products(store_id, name, sku, parent_sku, barcode, color, size, variant, cost_price, price, stock, is_active)
        values (s.id, v_name, v.sku, coalesce(m.sku_root, 'PMSTR-'||m.id), v.gtin, nullif(v_color,''), nullif(v_size,''), v_variant,
                coalesce(v.cost_price_override, m.cost_price), coalesce(v.sale_price_override, m.sale_price), 0, true);
        n := n + 1;
      exception when others then
        raise warning '[ensure_variant_pos_rows] % loja %: %', v.sku, s.id, sqlerrm;
      end;
    end if;
  end loop;
  return n;
end $function$;

-- TRAVA 1a: variação ativa criada/alterada -> linhas em todas as lojas. Nome "zz_" para rodar DEPOIS de trg_variant_to_pos
-- (que renomeia as linhas antigas), senão criaria duplicados na troca de código.
CREATE OR REPLACE FUNCTION public.variant_ensure_pos_rows_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR NOT coalesce(NEW.is_active, false) THEN RETURN NULL; END IF;
  BEGIN
    PERFORM public.ensure_variant_pos_rows(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[variant_ensure_pos_rows_trg] %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS zz_variant_ensure_pos_rows ON public.product_variants;
CREATE TRIGGER zz_variant_ensure_pos_rows AFTER INSERT OR UPDATE OF gtin, sku, is_active ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.variant_ensure_pos_rows_trg();

-- TRAVA 1b: linha nova numa loja real -> cria as irmãs (estoque 0) nas outras lojas. Roda depois dos espelhos do catálogo.
CREATE OR REPLACE FUNCTION public.pos_product_ensure_siblings_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE vid uuid;
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_stores WHERE id = NEW.store_id AND coalesce(is_simulation,false) = false) THEN RETURN NULL; END IF;
  BEGIN
    SELECT id INTO vid FROM product_variants
     WHERE (nullif(NEW.barcode,'') IS NOT NULL AND gtin = NEW.barcode) OR (nullif(NEW.sku,'') IS NOT NULL AND sku = NEW.sku)
     ORDER BY (nullif(NEW.barcode,'') IS NOT NULL AND gtin = NEW.barcode) DESC LIMIT 1;
    IF vid IS NOT NULL THEN PERFORM public.ensure_variant_pos_rows(vid); END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[pos_product_ensure_siblings_trg] %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS zz_pos_product_ensure_siblings ON public.pos_products;
CREATE TRIGGER zz_pos_product_ensure_siblings AFTER INSERT ON public.pos_products
  FOR EACH ROW EXECUTE FUNCTION public.pos_product_ensure_siblings_trg();

-- TRAVA 2a: código de barras trocado numa loja vale para todas as lojas e para o catálogo; bloqueia código de outro produto.
CREATE OR REPLACE FUNCTION public.pos_product_barcode_propagate_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v record; other text; prev text;
BEGIN
  IF NEW.barcode IS NOT DISTINCT FROM OLD.barcode OR public.is_sync_in_progress() OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM pos_stores WHERE id = NEW.store_id AND coalesce(is_simulation,false) = false) THEN RETURN NEW; END IF;
  SELECT * INTO v FROM product_variants
   WHERE (nullif(OLD.barcode,'') IS NOT NULL AND gtin = OLD.barcode) OR (nullif(NEW.sku,'') IS NOT NULL AND sku = NEW.sku)
   ORDER BY (nullif(OLD.barcode,'') IS NOT NULL AND gtin = OLD.barcode) DESC LIMIT 1;
  IF NOT FOUND OR nullif(btrim(coalesce(NEW.barcode,'')),'') IS NULL THEN RETURN NEW; END IF;
  SELECT coalesce(nullif(o.sku,''), o.gtin) INTO other FROM product_variants o WHERE o.gtin = NEW.barcode AND o.id <> v.id LIMIT 1;
  IF other IS NULL THEN
    SELECT p.name INTO other FROM pos_products p
     WHERE p.barcode = NEW.barcode AND p.id <> NEW.id
       AND NOT (nullif(v.sku,'') IS NOT NULL AND p.sku = v.sku)
       AND NOT (nullif(OLD.barcode,'') IS NOT NULL AND p.barcode = OLD.barcode)
     LIMIT 1;
  END IF;
  IF other IS NOT NULL THEN
    RAISE EXCEPTION 'Esse código de barras já é de outro produto: %', other USING ERRCODE = 'unique_violation';
  END IF;
  prev := current_setting('app.sync_in_progress', true);
  PERFORM set_config('app.sync_in_progress', 'on', true);
  UPDATE product_variants SET gtin = NEW.barcode, updated_at = now() WHERE id = v.id AND gtin IS DISTINCT FROM NEW.barcode;
  UPDATE pos_products p SET barcode = NEW.barcode
   WHERE p.id <> NEW.id AND p.barcode IS DISTINCT FROM NEW.barcode
     AND ((nullif(v.sku,'') IS NOT NULL AND p.sku = v.sku) OR (nullif(OLD.barcode,'') IS NOT NULL AND p.barcode = OLD.barcode))
     AND EXISTS (SELECT 1 FROM pos_stores s WHERE s.id = p.store_id AND coalesce(s.is_simulation,false) = false);
  PERFORM set_config('app.sync_in_progress', coalesce(prev,'off'), true);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_pos_product_barcode_propagate ON public.pos_products;
CREATE TRIGGER trg_pos_product_barcode_propagate BEFORE UPDATE OF barcode ON public.pos_products
  FOR EACH ROW EXECUTE FUNCTION public.pos_product_barcode_propagate_trg();

-- TRAVA 2b: edição direta do código da variação (catálogo). A propagação para as lojas já é feita por trg_variant_to_pos;
-- aqui só bloqueia código que já é de outro produto, com mensagem clara.
CREATE OR REPLACE FUNCTION public.variant_gtin_guard_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE other text;
BEGIN
  IF NEW.gtin IS NOT DISTINCT FROM OLD.gtin OR nullif(btrim(coalesce(NEW.gtin,'')),'') IS NULL OR public.is_sync_in_progress() THEN RETURN NEW; END IF;
  SELECT coalesce(nullif(o.sku,''), o.gtin) INTO other FROM product_variants o WHERE o.gtin = NEW.gtin AND o.id <> NEW.id LIMIT 1;
  IF other IS NULL THEN
    SELECT p.name INTO other FROM pos_products p
     WHERE p.barcode = NEW.gtin
       AND NOT (nullif(NEW.sku,'') IS NOT NULL AND p.sku = NEW.sku)
       AND NOT (nullif(OLD.sku,'') IS NOT NULL AND p.sku = OLD.sku)
       AND NOT (nullif(OLD.gtin,'') IS NOT NULL AND p.barcode = OLD.gtin)
     LIMIT 1;
  END IF;
  IF other IS NOT NULL THEN
    RAISE EXCEPTION 'Esse código de barras já é de outro produto: %', other USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_variant_gtin_guard ON public.product_variants;
CREATE TRIGGER trg_variant_gtin_guard BEFORE UPDATE OF gtin ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.variant_gtin_guard_trg();

REVOKE ALL ON FUNCTION public.variant_pos_product(uuid,uuid), public.ensure_variant_pos_rows(uuid), public.variant_ensure_pos_rows_trg(),
  public.pos_product_ensure_siblings_trg(), public.pos_product_barcode_propagate_trg(), public.variant_gtin_guard_trg() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.variant_pos_product(uuid,uuid), public.ensure_variant_pos_rows(uuid) TO authenticated, service_role;