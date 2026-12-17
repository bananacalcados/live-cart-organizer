-- Live: produtos "sem reposição" só entram em carrinho quando há par (modelo, cor e número).
-- Carrinho nunca reserva par; a exceção ("o estoque está errado") fica registrada no próprio item.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.live_presenter_products ADD COLUMN IF NOT EXISTS no_restock boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.live_presenter_products.no_restock IS 'Sem reposição: só vende o que tem par em estoque (trava em orders.products).';

-- Mesma conta de pares do painel da apresentadora, agora com filtro opcional por código (uma lógica só).
CREATE OR REPLACE FUNCTION public._live_presenter_pairs(p_event_id uuid, p_codes text[], p_limit integer, p_offset integer) RETURNS TABLE(code text, sizes jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
RETURN QUERY
WITH prepared AS MATERIALIZED (SELECT lp.code,c.master_id,c.color FROM public.live_presenter_products lp JOIN public.product_color_codes c ON c.code=lp.code WHERE lp.event_id=p_event_id AND (p_codes IS NULL OR lp.code = ANY(p_codes)) ORDER BY lp.created_at,lp.code LIMIT LEAST(200,GREATEST(1,COALESCE(p_limit,200))) OFFSET GREATEST(0,COALESCE(p_offset,0))),
variants AS MATERIALIZED (SELECT p.code,v.id variant_id,v.size,v.gtin,v.sku FROM prepared p JOIN public.product_variants v ON v.master_id=p.master_id AND lower(trim(coalesce(v.color,'')))=lower(trim(coalesce(p.color,''))) WHERE v.is_active AND v.size IS NOT NULL),
real_stores AS MATERIALIZED (SELECT s.id FROM public.pos_stores s WHERE s.is_active AND NOT s.is_simulation AND s.id = COALESCE((SELECT e.default_store_id FROM public.events e WHERE e.id=p_event_id), '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid)),
barcode_products AS MATERIALIZED (SELECT v.code,v.variant_id,v.size,pp.id product_id,pp.store_id,pp.barcode,pp.sku,pp.stock FROM variants v CROSS JOIN real_stores s JOIN public.pos_products pp ON pp.store_id=s.id AND pp.barcode=v.gtin WHERE v.gtin IS NOT NULL AND v.gtin<>'' AND pp.barcode<>''),
missing_variants AS MATERIALIZED (SELECT v.* FROM variants v LEFT JOIN (SELECT DISTINCT bp.variant_id FROM barcode_products bp) found ON found.variant_id=v.variant_id WHERE found.variant_id IS NULL),
matched_products AS MATERIALIZED (SELECT * FROM barcode_products UNION ALL SELECT v.code,v.variant_id,v.size,pp.id,pp.store_id,pp.barcode,pp.sku,pp.stock FROM missing_variants v CROSS JOIN real_stores s JOIN public.pos_products pp ON pp.store_id=s.id AND pp.sku=v.sku WHERE v.sku IS NOT NULL AND v.sku<>''),
balances AS MATERIALIZED (SELECT mp.variant_id,mp.store_id,max(b.balanced_at) balanced_at FROM matched_products mp CROSS JOIN LATERAL (SELECT max(a.created_at) balanced_at FROM public.pos_stock_adjustments a WHERE a.product_id=mp.product_id AND a.store_id=mp.store_id AND a.movement_type='balanco') b GROUP BY mp.variant_id,mp.store_id HAVING max(b.balanced_at) IS NOT NULL),
eligible_sales AS MATERIALIZED (SELECT DISTINCT mp.variant_id,a.sale_id,mp.barcode,mp.sku FROM matched_products mp JOIN balances b ON b.variant_id=mp.variant_id AND b.store_id=mp.store_id JOIN public.pos_stock_adjustments a ON a.product_id=mp.product_id AND a.store_id=b.store_id AND a.sale_id IS NOT NULL AND a.sale_event='sale' AND a.created_at<b.balanced_at JOIN public.pos_sales s ON s.id=a.sale_id AND s.status IN ('paid','completed','conditional') AND coalesce(s.status_cancelamento::text,'') NOT IN ('cancelado','cancelled') AND coalesce(s.expedition_stage,'')<>'concluido' AND s.created_at<b.balanced_at),
pending_items AS MATERIALIZED (SELECT DISTINCT es.variant_id,i.id,i.quantity FROM eligible_sales es JOIN public.pos_sale_items i ON i.sale_id=es.sale_id AND i.quantity>0 AND ((es.barcode<>'' AND i.barcode=es.barcode) OR (es.sku<>'' AND i.sku=es.sku))),
totals AS (SELECT mp.variant_id,sum(coalesce(mp.stock,0)) total_stock FROM matched_products mp GROUP BY mp.variant_id),
pending AS (SELECT i.variant_id,sum(i.quantity) pending_pairs FROM pending_items i GROUP BY i.variant_id)
SELECT v.code,jsonb_agg(jsonb_build_object('size',v.size,'total_stock',coalesce(t.total_stock,0),'pending_pairs',coalesce(p.pending_pairs,0),'available_pairs',greatest(0,coalesce(t.total_stock,0)-coalesce(p.pending_pairs,0))) ORDER BY v.size) sizes FROM variants v LEFT JOIN totals t ON t.variant_id=v.variant_id LEFT JOIN pending p ON p.variant_id=v.variant_id GROUP BY v.code;
END;
$function$;
REVOKE ALL ON FUNCTION public._live_presenter_pairs(uuid,text[],integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_presenter_pairs(uuid,text[],integer,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.live_presenter_available_pairs(p_event_id uuid, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0) RETURNS TABLE(code text, sizes jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
IF NOT (public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager') OR public.has_module_access(auth.uid(),'events')) THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE='42501'; END IF;
RETURN QUERY SELECT c.code, c.sizes FROM public._live_presenter_pairs(p_event_id, NULL, p_limit, p_offset) c;
END;
$function$;
REVOKE ALL ON FUNCTION public.live_presenter_available_pairs(uuid,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_presenter_available_pairs(uuid,integer,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._live_item_key(p_item jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(NULLIF(p_item->>'shopifyId',''), NULLIF(p_item->>'erp_variant_id',''), NULLIF(p_item->>'sku',''), p_item->>'id', '') $$;
CREATE OR REPLACE FUNCTION public._live_item_qty(p_item jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN COALESCE(p_item->>'quantity','') ~ '^[0-9]+(\.[0-9]+)?$' THEN (p_item->>'quantity')::numeric ELSE 1 END $$;
REVOKE ALL ON FUNCTION public._live_item_key(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._live_item_qty(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_item_key(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public._live_item_qty(jsonb) TO service_role;

-- Só olha item novo ou quantidade que aumentou; sai cedo quando a live não tem produto "sem reposição".
CREATE OR REPLACE FUNCTION public.live_no_restock_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  it jsonb; k text; vfull text; vshort text; isku text; ierp uuid; qty numeric; oldqty numeric;
  v_size text; v_code text; avail numeric; ex jsonb;
  blocked jsonb := '[]'::jsonb; outp jsonb := '[]'::jsonb; stamped boolean := false;
BEGIN
  IF COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR NEW.stage = 'cancelled' THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.live_presenter_products lp WHERE lp.event_id = NEW.event_id AND lp.no_restock) THEN RETURN NEW; END IF;
  FOR it IN SELECT e.value FROM jsonb_array_elements(NEW.products) e LOOP
    IF jsonb_typeof(it) <> 'object' THEN outp := outp || jsonb_build_array(it); CONTINUE; END IF;
    k := public._live_item_key(it);
    qty := public._live_item_qty(it);
    oldqty := 0;
    IF TG_OP = 'UPDATE' AND jsonb_typeof(OLD.products) = 'array' THEN
      SELECT COALESCE(sum(public._live_item_qty(o.value)),0) INTO oldqty FROM jsonb_array_elements(OLD.products) o
       WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = k;
    END IF;
    IF qty > oldqty THEN
      ex := it->'stockException';
      IF COALESCE(ex->>'confirmed','') = 'true' THEN
        -- Exceção aberta pela equipe: quem e quando são carimbados aqui, não pelo navegador.
        it := jsonb_set(it, '{stockException}', ex || jsonb_build_object('at', now(), 'by', auth.uid()));
        stamped := true;
      ELSE
        vfull := NULLIF(it->>'shopifyId','');
        vshort := regexp_replace(COALESCE(vfull,''), '^.*/', '');
        isku := NULLIF(it->>'sku','');
        ierp := CASE WHEN COALESCE(it->>'erp_variant_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (it->>'erp_variant_id')::uuid END;
        v_code := NULL; v_size := NULL;
        SELECT v.size, c.code INTO v_size, v_code FROM public.product_variants v
          JOIN public.product_color_codes c ON c.master_id = v.master_id AND lower(trim(coalesce(c.color,''))) = lower(trim(coalesce(v.color,'')))
          JOIN public.live_presenter_products lp ON lp.event_id = NEW.event_id AND lp.code = c.code AND lp.no_restock
         WHERE v.id IN (SELECT x.id FROM public.product_variants x WHERE vfull IS NOT NULL AND x.shopify_variant_id IN (vfull, vshort)
                        UNION ALL SELECT x.id FROM public.product_variants x WHERE isku IS NOT NULL AND x.sku = isku
                        UNION ALL SELECT x.id FROM public.product_variants x WHERE ierp IS NOT NULL AND x.id = ierp)
         LIMIT 1;
        IF v_code IS NOT NULL THEN
          avail := NULL;
          SELECT (s.value->>'available_pairs')::numeric INTO avail
            FROM public._live_presenter_pairs(NEW.event_id, ARRAY[v_code], 1, 0) p, jsonb_array_elements(p.sizes) s
           WHERE s.value->>'size' = v_size LIMIT 1;
          IF qty > COALESCE(avail,0) THEN
            blocked := blocked || jsonb_build_array(jsonb_build_object('key',k,'title',it->>'title','variant',it->>'variant','code',v_code,'size',v_size,'available',COALESCE(avail,0),'wanted',qty));
          END IF;
        END IF;
      END IF;
    END IF;
    outp := outp || jsonb_build_array(it);
  END LOOP;
  IF jsonb_array_length(blocked) > 0 THEN
    RAISE EXCEPTION 'Sem par no estoque: %', (SELECT string_agg(concat_ws(' ', b.value->>'title', b.value->>'variant'), '; ') FROM jsonb_array_elements(blocked) b)
      USING ERRCODE = 'LNR01', DETAIL = blocked::text, HINT = 'Produto marcado como sem reposição na live.';
  END IF;
  IF stamped THEN NEW.products := outp; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.live_no_restock_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_live_no_restock_ins ON public.orders;
CREATE TRIGGER trg_live_no_restock_ins BEFORE INSERT ON public.orders FOR EACH ROW
  WHEN (NEW.event_id IS NOT NULL AND NEW.products IS NOT NULL AND NEW.products <> '[]'::jsonb)
  EXECUTE FUNCTION public.live_no_restock_guard();
DROP TRIGGER IF EXISTS trg_live_no_restock_upd ON public.orders;
CREATE TRIGGER trg_live_no_restock_upd BEFORE UPDATE OF products ON public.orders FOR EACH ROW
  WHEN (NEW.event_id IS NOT NULL AND OLD.products IS DISTINCT FROM NEW.products)
  EXECUTE FUNCTION public.live_no_restock_guard();
