-- Sem reposição: a conferência passa a ser pelo total do item no carrinho (várias linhas do mesmo par
-- somam) e a exceção só vale quando é uma confirmação nova, feita por alguém da equipe logado.
CREATE OR REPLACE FUNCTION public.live_no_restock_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  rec record; it jsonb; vfull text; vshort text; isku text; ierp uuid;
  v_size text; v_code text; avail numeric; oldp jsonb := '[]'::jsonb; staff boolean;
  blocked jsonb := '[]'::jsonb; fresh_keys text[] := '{}';
BEGIN
  IF COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR NEW.stage = 'cancelled' THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.live_presenter_products lp WHERE lp.event_id = NEW.event_id AND lp.no_restock) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND jsonb_typeof(OLD.products) = 'array' THEN oldp := OLD.products; END IF;
  staff := auth.uid() IS NOT NULL AND COALESCE(public.is_team_member(auth.uid()), false);

  FOR rec IN
    SELECT n.k, n.q AS newq
      FROM (SELECT public._live_item_key(e.value) k, sum(public._live_item_qty(e.value)) q FROM jsonb_array_elements(NEW.products) e WHERE jsonb_typeof(e.value) = 'object' GROUP BY 1) n
      LEFT JOIN (SELECT public._live_item_key(e.value) k, sum(public._live_item_qty(e.value)) q FROM jsonb_array_elements(oldp) e WHERE jsonb_typeof(e.value) = 'object' GROUP BY 1) o ON o.k = n.k
     WHERE n.q > COALESCE(o.q, 0)
  LOOP
    -- Exceção nova da equipe: diferente da que já estava gravada no item (aumento posterior é conferido de novo).
    IF staff AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.products) e
       WHERE jsonb_typeof(e.value) = 'object' AND public._live_item_key(e.value) = rec.k AND e.value->'stockException'->>'confirmed' = 'true'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = rec.k AND o.value->'stockException' = e.value->'stockException')
    ) THEN fresh_keys := fresh_keys || rec.k; CONTINUE; END IF;

    SELECT e.value INTO it FROM jsonb_array_elements(NEW.products) e WHERE jsonb_typeof(e.value) = 'object' AND public._live_item_key(e.value) = rec.k LIMIT 1;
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
      IF rec.newq > COALESCE(avail,0) THEN
        blocked := blocked || jsonb_build_array(jsonb_build_object('key',rec.k,'title',it->>'title','variant',it->>'variant','code',v_code,'size',v_size,'available',COALESCE(avail,0),'wanted',rec.newq));
      END IF;
    END IF;
  END LOOP;

  IF jsonb_array_length(blocked) > 0 THEN
    RAISE EXCEPTION 'Sem par no estoque: %', (SELECT string_agg(concat_ws(' ', b.value->>'title', b.value->>'variant'), '; ') FROM jsonb_array_elements(blocked) b)
      USING ERRCODE = 'LNR01', DETAIL = blocked::text, HINT = 'Produto marcado como sem reposição na live.';
  END IF;
  IF cardinality(fresh_keys) > 0 THEN
    -- Quem e quando são carimbados aqui, só na confirmação nova; exceções antigas ficam como estavam.
    SELECT COALESCE(jsonb_agg(CASE
        WHEN jsonb_typeof(e.value) = 'object' AND public._live_item_key(e.value) = ANY(fresh_keys) AND e.value->'stockException'->>'confirmed' = 'true'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(oldp) o WHERE jsonb_typeof(o.value) = 'object' AND public._live_item_key(o.value) = public._live_item_key(e.value) AND o.value->'stockException' = e.value->'stockException')
        THEN jsonb_set(e.value, '{stockException}', (e.value->'stockException') || jsonb_build_object('at', now(), 'by', auth.uid()))
        ELSE e.value END ORDER BY e.ord), '[]'::jsonb)
      INTO NEW.products FROM jsonb_array_elements(NEW.products) WITH ORDINALITY e(value, ord);
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.live_no_restock_guard() FROM PUBLIC, anon, authenticated;
