-- Live "sem reposição" (decisão do Matthews, 18/12/2026): o padrão inverte.
-- * Produto novo da live nasce no_restock = true (só o DEFAULT; nenhuma linha existente é alterada).
-- * Produto mostrado no painel SEM linha salva passa a ser tratado como "sem reposição" também no servidor,
--   só para o que for mostrado a partir desta mudança (lives antigas ficam como estavam) e fora os removidos da lista.
-- A regra de quais códigos são "sem reposição" fica em um lugar só: _live_no_restock_codes.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.live_presenter_products ALTER COLUMN no_restock SET DEFAULT true;
COMMENT ON COLUMN public.live_presenter_products.no_restock IS 'Sem reposição: só vende com par. Nasce true (18/12/2026); desligar é a exceção, por produto.';

CREATE OR REPLACE FUNCTION public._live_no_restock_codes(p_event_id uuid, p_codes text[]) RETURNS TABLE(code text, unsaved boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
  SELECT lp.code, false FROM public.live_presenter_products lp
   WHERE lp.event_id = p_event_id AND lp.no_restock AND (p_codes IS NULL OR lp.code = ANY(p_codes))
  UNION ALL
  SELECT s.code, true FROM public.live_shown_products s
   WHERE s.event_id = p_event_id AND (p_codes IS NULL OR s.code = ANY(p_codes))
     AND s.shown_at >= timestamptz '2026-12-18 21:00:00+00'
     AND s.shown_by IS DISTINCT FROM '__excluido__'
     AND NOT EXISTS (SELECT 1 FROM public.live_presenter_products lp WHERE lp.event_id = s.event_id AND lp.code = s.code)
$fn$;
REVOKE ALL ON FUNCTION public._live_no_restock_codes(uuid,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_no_restock_codes(uuid,text[]) TO service_role;

CREATE OR REPLACE FUNCTION public._live_presenter_pairs(p_event_id uuid, p_codes text[], p_limit integer, p_offset integer) RETURNS TABLE(code text, sizes jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
RETURN QUERY
WITH prepared AS MATERIALIZED (SELECT a.code,a.master_id,a.color,a.no_restock FROM (SELECT lp.code,c.master_id,c.color,lp.no_restock FROM public.live_presenter_products lp JOIN public.product_color_codes c ON c.code=lp.code WHERE lp.event_id=p_event_id AND (p_codes IS NULL OR lp.code = ANY(p_codes)) ORDER BY lp.created_at,lp.code LIMIT LEAST(200,GREATEST(1,COALESCE(p_limit,200))) OFFSET GREATEST(0,COALESCE(p_offset,0))) a
  -- Produto mostrado sem linha salva: conta como "sem reposição". Só na conferência por código (trava e pagamento); a lista do painel não muda.
  UNION ALL SELECT n.code,c.master_id,c.color,true FROM public._live_no_restock_codes(p_event_id, p_codes) n JOIN public.product_color_codes c ON c.code=n.code WHERE p_codes IS NOT NULL AND n.unsaved),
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

CREATE OR REPLACE FUNCTION public.live_no_restock_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  rec record; it jsonb; vfull text; vshort text; isku text; ierp uuid;
  v_id uuid; v_sku text; v_shop text; v_size text; v_code text; avail numeric; wanted numeric;
  oldp jsonb := '[]'::jsonb; oldq jsonb := '[]'::jsonb; staff boolean; reopen boolean := false;
  blocked jsonb := '[]'::jsonb; done uuid[] := '{}'; who text; exc_ok boolean;
BEGIN
  IF COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR NEW.stage = 'cancelled' THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public._live_no_restock_codes(NEW.event_id, NULL)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF jsonb_typeof(OLD.products) = 'array' THEN oldp := OLD.products; END IF;
    -- Voltou de cancelado: todos os itens contam como novos.
    reopen := COALESCE(OLD.stage = 'cancelled', false);
    IF NOT reopen THEN oldq := oldp; END IF;
  END IF;
  staff := auth.uid() IS NOT NULL AND COALESCE(public.is_team_member(auth.uid()), false);

  FOR rec IN
    SELECT n.k
      FROM (SELECT public._live_item_key(e.value) k, sum(public._live_item_qty(e.value)) q FROM jsonb_array_elements(NEW.products) e WHERE jsonb_typeof(e.value) = 'object' GROUP BY 1) n
      LEFT JOIN (SELECT public._live_item_key(e.value) k, sum(public._live_item_qty(e.value)) q FROM jsonb_array_elements(oldq) e WHERE jsonb_typeof(e.value) = 'object' GROUP BY 1) o ON o.k = n.k
     WHERE n.q > COALESCE(o.q, 0)
  LOOP
    SELECT e.value INTO it FROM jsonb_array_elements(NEW.products) e WHERE jsonb_typeof(e.value) = 'object' AND public._live_item_key(e.value) = rec.k LIMIT 1;
    vfull := NULLIF(it->>'shopifyId','');
    vshort := regexp_replace(COALESCE(vfull,''), '^.*/', '');
    isku := NULLIF(it->>'sku','');
    ierp := CASE WHEN COALESCE(it->>'erp_variant_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (it->>'erp_variant_id')::uuid END;
    v_id := NULL; v_code := NULL; v_size := NULL; v_sku := NULL; v_shop := NULL;
    SELECT v.id, v.size, NULLIF(v.sku,''), NULLIF(regexp_replace(COALESCE(v.shopify_variant_id,''), '^.*/', ''),''), c.code
      INTO v_id, v_size, v_sku, v_shop, v_code FROM public.product_variants v
      JOIN public.product_color_codes c ON c.master_id = v.master_id AND lower(trim(coalesce(c.color,''))) = lower(trim(coalesce(v.color,'')))
      JOIN public._live_no_restock_codes(NEW.event_id, NULL) lp ON lp.code = c.code
     WHERE v.id IN (SELECT x.id FROM public.product_variants x WHERE vfull IS NOT NULL AND x.shopify_variant_id IN (vfull, vshort)
                    UNION ALL SELECT x.id FROM public.product_variants x WHERE isku IS NOT NULL AND x.sku = isku
                    UNION ALL SELECT x.id FROM public.product_variants x WHERE ierp IS NOT NULL AND x.id = ierp)
     LIMIT 1;
    -- Produto que repõe, ou variação já conferida por outra linha deste carrinho.
    IF v_code IS NULL OR v_id = ANY(done) THEN CONTINUE; END IF;
    done := done || v_id;

    -- Todas as linhas desta variação (com id da Shopify, SKU ou variação do ERP) contam juntas.
    SELECT COALESCE(sum(public._live_item_qty(e.value)), 0),
           COALESCE(bool_or(e.value->'stockException'->>'confirmed' = 'true' AND (
             (staff AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = public._live_item_key(e.value) AND public._live_exc_same(e.value->'stockException', o.value->'stockException')))
             OR (reopen AND EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = public._live_item_key(e.value) AND public._live_exc_same(e.value->'stockException', o.value->'stockException'))))), false)
      INTO wanted, exc_ok
      FROM jsonb_array_elements(NEW.products) e
     WHERE jsonb_typeof(e.value) = 'object'
       AND ((v_shop IS NOT NULL AND regexp_replace(COALESCE(e.value->>'shopifyId',''), '^.*/', '') = v_shop)
         OR (v_sku IS NOT NULL AND e.value->>'sku' = v_sku)
         OR e.value->>'erp_variant_id' = v_id::text);
    -- Exceção nova da equipe (ou a que já estava gravada, na volta de cancelado) libera a variação inteira.
    IF exc_ok THEN CONTINUE; END IF;

    avail := NULL;
    SELECT (s.value->>'available_pairs')::numeric INTO avail
      FROM public._live_presenter_pairs(NEW.event_id, ARRAY[v_code], 1, 0) p, jsonb_array_elements(p.sizes) s
     WHERE s.value->>'size' = v_size LIMIT 1;
    IF wanted > COALESCE(avail,0) THEN
      blocked := blocked || jsonb_build_array(jsonb_build_object('key',rec.k,'title',it->>'title','variant',it->>'variant','code',v_code,'size',v_size,'available',COALESCE(avail,0),'wanted',wanted));
    END IF;
  END LOOP;

  IF jsonb_array_length(blocked) > 0 THEN
    RAISE EXCEPTION 'Sem par no estoque: %', (SELECT string_agg(concat_ws(' ', b.value->>'title', b.value->>'variant'), '; ') FROM jsonb_array_elements(blocked) b)
      USING ERRCODE = 'LNR01', DETAIL = blocked::text, HINT = 'Produto marcado como sem reposição na live.';
  END IF;

  -- Quem (nome do perfil) e quando são carimbados aqui, só na confirmação nova; exceções antigas ficam como estavam.
  IF staff AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.products) e WHERE jsonb_typeof(e.value) = 'object' AND e.value->'stockException'->>'confirmed' = 'true'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = public._live_item_key(e.value) AND public._live_exc_same(e.value->'stockException', o.value->'stockException'))) THEN
    SELECT NULLIF(trim(pr.display_name), '') INTO who FROM public.profiles pr WHERE pr.user_id = auth.uid() LIMIT 1;
    SELECT COALESCE(jsonb_agg(CASE
        WHEN jsonb_typeof(e.value) = 'object' AND e.value->'stockException'->>'confirmed' = 'true'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = public._live_item_key(e.value) AND public._live_exc_same(e.value->'stockException', o.value->'stockException'))
        THEN jsonb_set(e.value, '{stockException}', (e.value->'stockException') || jsonb_build_object('at', now(), 'by', auth.uid())
               || CASE WHEN who IS NOT NULL THEN jsonb_build_object('name', who) ELSE '{}'::jsonb END)
        ELSE e.value END ORDER BY e.ord), '[]'::jsonb)
      INTO NEW.products FROM jsonb_array_elements(NEW.products) WITH ORDINALITY e(value, ord);
  END IF;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.live_no_restock_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE v_mode text; rec record; avail numeric; sobra numeric; v_falta jsonb := '[]'::jsonb; v_rem jsonb := '[]'::jsonb; v_o jsonb;
BEGIN
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  SELECT s.value #>> '{}' INTO v_mode FROM public.app_settings s WHERE s.key = 'live_no_restock_phase2';
  -- "completo" (remoção de verdade) é a etapa 4; até lá só o modo de aviso registra.
  IF COALESCE(v_mode, 'off') <> 'aviso' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public._live_no_restock_codes(NEW.event_id, NULL)) THEN RETURN NEW; END IF;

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
      JOIN public._live_no_restock_codes(NEW.event_id, NULL) lp ON lp.code = c.code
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
