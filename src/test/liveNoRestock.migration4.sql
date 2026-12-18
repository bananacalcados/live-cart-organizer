-- Sem reposição, fase 2, etapa 1: conta de pares que enxerga o pedido pago da live antes de virar venda no PDV
-- (usada pela trava da fase 1 e pelo painel), coluna de avisos e gatilho do pagamento.
-- O gatilho só age com app_settings.live_no_restock_phase2 = "aviso"; sem a chave (hoje) sai na primeira leitura.
-- Nunca recusa nem atrasa pagamento: qualquer erro fica anotado no pedido e o pagamento confirma.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS no_restock_notice jsonb;
COMMENT ON COLUMN public.orders.no_restock_notice IS 'Live sem reposição (fase 2): avisos do pedido (pago sem par, itens que sairiam/saíram de outros carrinhos, erro). Gravado só pelo gatilho live_no_restock_paid.';

CREATE OR REPLACE FUNCTION public._live_presenter_pairs(p_event_id uuid, p_codes text[], p_limit integer, p_offset integer) RETURNS TABLE(code text, sizes jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
RETURN QUERY
WITH prepared AS MATERIALIZED (SELECT lp.code,c.master_id,c.color,lp.no_restock FROM public.live_presenter_products lp JOIN public.product_color_codes c ON c.code=lp.code WHERE lp.event_id=p_event_id AND (p_codes IS NULL OR lp.code = ANY(p_codes)) ORDER BY lp.created_at,lp.code LIMIT LEAST(200,GREATEST(1,COALESCE(p_limit,200))) OFFSET GREATEST(0,COALESCE(p_offset,0))),
variants AS MATERIALIZED (SELECT p.code,v.id variant_id,v.size,v.gtin,v.sku,p.no_restock,NULLIF(regexp_replace(coalesce(v.shopify_variant_id,''),'^.*/',''),'') shop FROM prepared p JOIN public.product_variants v ON v.master_id=p.master_id AND lower(trim(coalesce(v.color,'')))=lower(trim(coalesce(p.color,''))) WHERE v.is_active AND v.size IS NOT NULL),
real_stores AS MATERIALIZED (SELECT s.id FROM public.pos_stores s WHERE s.is_active AND NOT s.is_simulation AND s.id = COALESCE((SELECT e.default_store_id FROM public.events e WHERE e.id=p_event_id), '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid)),
barcode_products AS MATERIALIZED (SELECT v.code,v.variant_id,v.size,pp.id product_id,pp.store_id,pp.barcode,pp.sku,pp.stock FROM variants v CROSS JOIN real_stores s JOIN public.pos_products pp ON pp.store_id=s.id AND pp.barcode=v.gtin WHERE v.gtin IS NOT NULL AND v.gtin<>'' AND pp.barcode<>''),
missing_variants AS MATERIALIZED (SELECT v.* FROM variants v LEFT JOIN (SELECT DISTINCT bp.variant_id FROM barcode_products bp) found ON found.variant_id=v.variant_id WHERE found.variant_id IS NULL),
matched_products AS MATERIALIZED (SELECT * FROM barcode_products UNION ALL SELECT v.code,v.variant_id,v.size,pp.id,pp.store_id,pp.barcode,pp.sku,pp.stock FROM missing_variants v CROSS JOIN real_stores s JOIN public.pos_products pp ON pp.store_id=s.id AND pp.sku=v.sku WHERE v.sku IS NOT NULL AND v.sku<>''),
balances AS MATERIALIZED (SELECT mp.variant_id,mp.store_id,max(b.balanced_at) balanced_at FROM matched_products mp CROSS JOIN LATERAL (SELECT max(a.created_at) balanced_at FROM public.pos_stock_adjustments a WHERE a.product_id=mp.product_id AND a.store_id=mp.store_id AND a.movement_type='balanco') b GROUP BY mp.variant_id,mp.store_id HAVING max(b.balanced_at) IS NOT NULL),
eligible_sales AS MATERIALIZED (SELECT DISTINCT mp.variant_id,a.sale_id,mp.barcode,mp.sku FROM matched_products mp JOIN balances b ON b.variant_id=mp.variant_id AND b.store_id=mp.store_id JOIN public.pos_stock_adjustments a ON a.product_id=mp.product_id AND a.store_id=b.store_id AND a.sale_id IS NOT NULL AND a.sale_event='sale' AND a.created_at<b.balanced_at JOIN public.pos_sales s ON s.id=a.sale_id AND s.status IN ('paid','completed','conditional') AND coalesce(s.status_cancelamento::text,'') NOT IN ('cancelado','cancelled') AND coalesce(s.expedition_stage,'')<>'concluido' AND s.created_at<b.balanced_at),
pending_items AS MATERIALIZED (SELECT DISTINCT es.variant_id,i.id,i.quantity FROM eligible_sales es JOIN public.pos_sale_items i ON i.sale_id=es.sale_id AND i.quantity>0 AND ((es.barcode<>'' AND i.barcode=es.barcode) OR (es.sku<>'' AND i.sku=es.sku))),
-- Fase 2 (só produto "sem reposição"; live sem nenhum marcado não lê pedido algum):
-- par de pedido pago/liberado da live que ainda não baixou o estoque no PDV conta como levado;
-- par pago com exceção de estoque não desconta e, depois que vira venda, é somado de volta até o próximo balanço.
marked AS MATERIALIZED (SELECT v.variant_id,v.sku,v.shop FROM variants v WHERE v.no_restock),
live_orders AS MATERIALIZED (SELECT o.id,o.products,s.status sale_status,s.created_at sale_at FROM public.orders o
  LEFT JOIN LATERAL (SELECT ps.status,ps.created_at FROM public.pos_sales ps WHERE ps.source_order_id=o.id AND ps.status<>'cancelled' ORDER BY ps.created_at DESC LIMIT 1) s ON true
  WHERE EXISTS (SELECT 1 FROM marked) AND o.event_id=p_event_id AND o.stage NOT IN ('cancelled','refunded') AND o.merged_into_order_id IS NULL AND NOT COALESCE(o.paid_on_site,false)
    AND (COALESCE(o.is_paid,false) OR COALESCE(o.paid_externally,false) OR COALESCE(o.release_to_expedition,false) OR o.stage IN ('paid','awaiting_shipping','awaiting_mototaxi','awaiting_pickup','shipped','completed'))
    AND jsonb_typeof(o.products)='array'),
live_items AS MATERIALIZED (SELECT m.variant_id,lo.sale_status,lo.sale_at,public._live_item_qty(e.value) q,COALESCE(e.value->'stockException'->>'confirmed'='true',false) exc
  FROM live_orders lo CROSS JOIN LATERAL jsonb_array_elements(lo.products) e
  JOIN marked m ON (m.shop IS NOT NULL AND regexp_replace(COALESCE(e.value->>'shopifyId',''),'^.*/','')=m.shop) OR (COALESCE(m.sku,'')<>'' AND e.value->>'sku'=m.sku) OR e.value->>'erp_variant_id'=m.variant_id::text
  WHERE jsonb_typeof(e.value)='object'),
taken AS (SELECT li.variant_id,sum(li.q) n FROM live_items li WHERE NOT li.exc AND COALESCE(li.sale_status,'') NOT IN ('paid','completed','conditional') GROUP BY li.variant_id),
exc_back AS (SELECT li.variant_id,sum(li.q) n FROM live_items li LEFT JOIN (SELECT b.variant_id,max(b.balanced_at) at FROM balances b GROUP BY b.variant_id) bl ON bl.variant_id=li.variant_id
  WHERE li.exc AND li.sale_status IN ('paid','completed','conditional') AND (bl.at IS NULL OR li.sale_at>bl.at) GROUP BY li.variant_id),
totals AS (SELECT mp.variant_id,sum(coalesce(mp.stock,0)) total_stock FROM matched_products mp GROUP BY mp.variant_id),
pending AS (SELECT i.variant_id,sum(i.quantity) pending_pairs FROM pending_items i GROUP BY i.variant_id)
SELECT v.code,jsonb_agg(jsonb_build_object('size',v.size,'total_stock',coalesce(t.total_stock,0),'pending_pairs',coalesce(p.pending_pairs,0),'live_paid_pairs',coalesce(k.n,0),'available_pairs',greatest(0,coalesce(t.total_stock,0)-coalesce(p.pending_pairs,0)-coalesce(k.n,0)+coalesce(x.n,0))) ORDER BY v.size) sizes FROM variants v LEFT JOIN totals t ON t.variant_id=v.variant_id LEFT JOIN pending p ON p.variant_id=v.variant_id LEFT JOIN taken k ON k.variant_id=v.variant_id LEFT JOIN exc_back x ON x.variant_id=v.variant_id GROUP BY v.code;
END;
$function$;

CREATE OR REPLACE FUNCTION public.live_no_restock_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_mode text; rec record; avail numeric; sobra numeric; v_falta jsonb := '[]'::jsonb; v_rem jsonb := '[]'::jsonb; v_o jsonb;
BEGIN
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  SELECT s.value #>> '{}' INTO v_mode FROM public.app_settings s WHERE s.key = 'live_no_restock_phase2';
  -- "completo" (remoção de verdade) é a etapa 4; até lá só o modo de aviso registra.
  IF COALESCE(v_mode, 'off') <> 'aviso' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.live_presenter_products lp WHERE lp.event_id = NEW.event_id AND lp.no_restock) THEN RETURN NEW; END IF;

  -- Variações "sem reposição" deste pedido, sem exceção de estoque, em ordem fixa (evita impasse entre pagamentos).
  FOR rec IN
    SELECT v.id variant_id, v.size, c.code, NULLIF(v.sku,'') sku, NULLIF(regexp_replace(COALESCE(v.shopify_variant_id,''), '^.*/', ''),'') shop,
           sum(public._live_item_qty(e.value)) wanted, min(concat_ws(' ', e.value->>'title', e.value->>'variant')) label
      FROM jsonb_array_elements(NEW.products) e
      CROSS JOIN LATERAL (
        SELECT x.id FROM public.product_variants x WHERE NULLIF(e.value->>'shopifyId','') IS NOT NULL AND x.shopify_variant_id IN (e.value->>'shopifyId', regexp_replace(e.value->>'shopifyId', '^.*/', ''))
        UNION SELECT x.id FROM public.product_variants x WHERE NULLIF(e.value->>'sku','') IS NOT NULL AND x.sku = e.value->>'sku'
        UNION SELECT x.id FROM public.product_variants x WHERE COALESCE(e.value->>'erp_variant_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND x.id::text = lower(e.value->>'erp_variant_id')
      ) m
      JOIN public.product_variants v ON v.id = m.id
      JOIN public.product_color_codes c ON c.master_id = v.master_id AND lower(trim(coalesce(c.color,''))) = lower(trim(coalesce(v.color,'')))
      JOIN public.live_presenter_products lp ON lp.event_id = NEW.event_id AND lp.code = c.code AND lp.no_restock
     WHERE jsonb_typeof(e.value) = 'object' AND COALESCE(e.value->'stockException'->>'confirmed','') <> 'true'
     GROUP BY v.id, v.size, c.code, v.sku, v.shopify_variant_id
     ORDER BY v.id
  LOOP
    -- Dois pagamentos do mesmo par ao mesmo tempo: o segundo espera o primeiro gravar e já o enxerga na conta.
    PERFORM pg_advisory_xact_lock(hashtextextended('live_no_restock:' || NEW.event_id::text || ':' || rec.variant_id::text, 0));
    avail := NULL;
    SELECT (s.value->>'available_pairs')::numeric INTO avail
      FROM public._live_presenter_pairs(NEW.event_id, ARRAY[rec.code], 1, 0) p, jsonb_array_elements(p.sizes) s
     WHERE s.value->>'size' = rec.size LIMIT 1;
    avail := COALESCE(avail, 0);
    IF rec.wanted > avail THEN
      v_falta := v_falta || jsonb_build_array(jsonb_build_object('variant_id', rec.variant_id, 'code', rec.code, 'size', rec.size, 'item', rec.label, 'pago', rec.wanted, 'havia', avail));
    END IF;
    sobra := greatest(0, avail - rec.wanted);
    -- Outros carrinhos abertos da live que pedem mais do que sobra: a quantidade baixaria para o que sobra (0 = item sai).
    SELECT jsonb_agg(jsonb_build_object('order_id', o.id, 'variant_id', rec.variant_id, 'code', rec.code, 'size', rec.size, 'item', rec.label, 'de', x.q, 'para', sobra) ORDER BY o.id) INTO v_o
      FROM public.orders o
      CROSS JOIN LATERAL (SELECT sum(public._live_item_qty(e.value)) q FROM jsonb_array_elements(o.products) e
         WHERE jsonb_typeof(e.value) = 'object' AND COALESCE(e.value->'stockException'->>'confirmed','') <> 'true'
           AND ((rec.shop IS NOT NULL AND regexp_replace(COALESCE(e.value->>'shopifyId',''), '^.*/', '') = rec.shop)
             OR (rec.sku IS NOT NULL AND e.value->>'sku' = rec.sku) OR e.value->>'erp_variant_id' = rec.variant_id::text)) x
     WHERE o.event_id = NEW.event_id AND o.id <> NEW.id AND o.merged_into_order_id IS NULL AND jsonb_typeof(o.products) = 'array'
       AND o.stage <> 'cancelled' AND NOT (COALESCE(o.is_paid,false) OR COALESCE(o.paid_externally,false) OR COALESCE(o.release_to_expedition,false) OR o.stage IN ('paid','awaiting_shipping','awaiting_mototaxi','awaiting_pickup','shipped','completed')) AND x.q > sobra;
    IF v_o IS NOT NULL THEN v_rem := v_rem || v_o; END IF;
  END LOOP;

  IF jsonb_array_length(v_falta) > 0 OR jsonb_array_length(v_rem) > 0 THEN
    NEW.no_restock_notice := jsonb_build_object('modo', 'aviso', 'em', now(), 'pago_sem_par', v_falta, 'remocoes', v_rem);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live_no_restock_paid: %', SQLERRM;
  NEW.no_restock_notice := jsonb_build_object('modo', COALESCE(v_mode, 'off'), 'em', now(), 'erro', SQLERRM);
  RETURN NEW; -- o pagamento nunca é bloqueado por esta regra
END $fn$;
REVOKE ALL ON FUNCTION public.live_no_restock_paid() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_live_no_restock_paid_upd ON public.orders;
CREATE TRIGGER trg_live_no_restock_paid_upd BEFORE UPDATE OF is_paid, paid_externally, stage, release_to_expedition ON public.orders FOR EACH ROW
  WHEN (NEW.event_id IS NOT NULL AND (COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR COALESCE(NEW.release_to_expedition,false) OR NEW.stage IN ('paid','awaiting_shipping','awaiting_mototaxi','awaiting_pickup','shipped','completed')) AND NOT (COALESCE(OLD.is_paid,false) OR COALESCE(OLD.paid_externally,false) OR COALESCE(OLD.release_to_expedition,false) OR OLD.stage IN ('paid','awaiting_shipping','awaiting_mototaxi','awaiting_pickup','shipped','completed')))
  EXECUTE FUNCTION public.live_no_restock_paid();
DROP TRIGGER IF EXISTS trg_live_no_restock_paid_ins ON public.orders;
CREATE TRIGGER trg_live_no_restock_paid_ins BEFORE INSERT ON public.orders FOR EACH ROW
  WHEN (NEW.event_id IS NOT NULL AND (COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR COALESCE(NEW.release_to_expedition,false) OR NEW.stage IN ('paid','awaiting_shipping','awaiting_mototaxi','awaiting_pickup','shipped','completed')))
  EXECUTE FUNCTION public.live_no_restock_paid();
