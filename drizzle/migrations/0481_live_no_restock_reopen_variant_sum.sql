-- Sem reposição, ajustes da fase 1 (sem mexer em pagamento):
--  * carrinho cancelado que volta para etapa aberta é conferido de novo (exceção já gravada continua valendo);
--  * a soma é pela variação real do ERP (linhas com formatos diferentes do mesmo par somam);
--  * a exceção nova é reconhecida pelo identificador da confirmação e leva o nome do perfil de quem abriu.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public._live_exc_same(p_new jsonb, p_old jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(CASE WHEN p_new ? 'id' THEN p_new->>'id' = p_old->>'id' ELSE p_new = p_old END, false) $$;
REVOKE ALL ON FUNCTION public._live_exc_same(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_exc_same(jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.live_no_restock_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  rec record; it jsonb; vfull text; vshort text; isku text; ierp uuid;
  v_id uuid; v_sku text; v_shop text; v_size text; v_code text; avail numeric; wanted numeric;
  oldp jsonb := '[]'::jsonb; oldq jsonb := '[]'::jsonb; staff boolean; reopen boolean := false;
  blocked jsonb := '[]'::jsonb; done uuid[] := '{}'; who text; exc_ok boolean;
BEGIN
  IF COALESCE(NEW.is_paid,false) OR COALESCE(NEW.paid_externally,false) OR NEW.stage = 'cancelled' THEN RETURN NEW; END IF;
  IF jsonb_typeof(NEW.products) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.live_presenter_products lp WHERE lp.event_id = NEW.event_id AND lp.no_restock) THEN RETURN NEW; END IF;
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
      JOIN public.live_presenter_products lp ON lp.event_id = NEW.event_id AND lp.code = c.code AND lp.no_restock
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
REVOKE ALL ON FUNCTION public.live_no_restock_guard() FROM PUBLIC, anon, authenticated;

-- Mesmo gatilho de antes, estendido para a volta de cancelado (só a etapa muda).
DROP TRIGGER IF EXISTS trg_live_no_restock_upd ON public.orders;
CREATE TRIGGER trg_live_no_restock_upd BEFORE UPDATE OF products, stage ON public.orders FOR EACH ROW
  WHEN (NEW.event_id IS NOT NULL AND (OLD.products IS DISTINCT FROM NEW.products OR (OLD.stage = 'cancelled' AND NEW.stage IS DISTINCT FROM 'cancelled')))
  EXECUTE FUNCTION public.live_no_restock_guard();
