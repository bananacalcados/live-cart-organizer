-- Aditivo: nenhuma função de pagamento é alterada.
ALTER TABLE public.campanha_oferta_publico ADD COLUMN IF NOT EXISTS dispatch_id uuid;
CREATE INDEX IF NOT EXISTS campanha_oferta_publico_dispatch_idx ON public.campanha_oferta_publico(dispatch_id) WHERE dispatch_id IS NOT NULL;
ALTER TABLE public.campanha_oferta_pedido_itens ADD COLUMN IF NOT EXISTS invalidated_at timestamptz;
CREATE OR REPLACE FUNCTION public.campanha_vitrine_itens(
  p_event_id uuid, p_size text DEFAULT NULL, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0,
  p_ids uuid[] DEFAULT NULL, p_include_hidden boolean DEFAULT false)
RETURNS TABLE (product_id uuid, master_id uuid, sku text, produto text, cor text, tamanho text,
  preco_cheio numeric, preco_oferta numeric, preco_foto numeric, desconto_pct numeric, regra text, snapshot_date date,
  pares_lote integer, pares_restantes integer, imagem text, manual boolean, hidden boolean, posicao integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
#variable_conflict use_column
DECLARE
  c_store CONSTANT uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2';
  v_day date;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT max(s.snapshot_date) INTO v_day FROM public.campanha_oferta_snapshot s;
  RETURN QUERY
  WITH adj AS (
    SELECT a.product_id, a.hidden, a.added, a.offer_price, a.pairs_limit, a.position, a.lot_since
    FROM public.campanha_oferta_vitrine_ajustes a WHERE a.event_id = p_event_id
  ), snap AS (
    SELECT s.product_id, s.preco_cheio::numeric AS cheio, s.preco_com_desconto::numeric AS preco_foto, s.regra_aplicada AS regra,
           s.snapshot_date, s.pares_em_oferta::integer AS lote, s.lido_em AS lot_since
    FROM public.campanha_oferta_snapshot s
    WHERE s.snapshot_date = v_day AND s.store_id = c_store AND s.regra_aplicada IS NOT NULL
      AND s.pares_em_oferta > 0 AND COALESCE(s.tem_foto, false) AND s.preco_com_desconto > 0
      AND (p_size IS NULL OR s.tamanho = p_size)
      AND (p_ids IS NULL OR s.product_id = ANY (p_ids))
  ), base AS (
    SELECT s.product_id, false AS manual, s.cheio, s.preco_foto, s.regra, s.snapshot_date, s.lote, s.lot_since FROM snap s
    UNION ALL
    SELECT a.product_id, true, NULL::numeric, NULL::numeric, 'manual'::text, NULL::date, a.pairs_limit, a.lot_since
    FROM adj a
    WHERE a.added AND a.offer_price IS NOT NULL AND (p_ids IS NULL OR a.product_id = ANY (p_ids))
      AND NOT EXISTS (SELECT 1 FROM snap s WHERE s.product_id = a.product_id)
  ), full_rows AS (
    SELECT b.product_id, m.id AS master_id, COALESCE(NULLIF(p.barcode, ''), p.sku) AS sku, p.name AS produto, p.color AS cor, p.size AS tamanho,
      COALESCE(b.cheio, p.price::numeric) AS preco_cheio,
      COALESCE(a.offer_price, b.preco_foto) AS preco_oferta,
      b.preco_foto, b.regra, b.snapshot_date, b.lote,
      p.stock::integer AS estoque, b.lot_since, b.manual, COALESCE(a.hidden, false) AS hidden, a.position AS posicao,
      ph.url AS imagem
    FROM base b
    JOIN public.pos_products p ON p.id = b.product_id AND p.store_id = c_store AND p.is_active AND p.cost_price > 0
    LEFT JOIN adj a ON a.product_id = b.product_id
    LEFT JOIN public.products_master m ON m.sku_root = p.parent_sku
    LEFT JOIN LATERAL (
      SELECT COALESCE(f.url_medium, f.url_full, f.url_thumb) AS url
      FROM public.product_color_photos f
      WHERE f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
        AND COALESCE(f.url_medium, f.url_full, f.url_thumb) IS NOT NULL
      ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at
      LIMIT 1
    ) ph ON true
    WHERE (p_size IS NULL OR p.size = p_size) AND (p_include_hidden OR NOT COALESCE(a.hidden, false))
  )
  SELECT r.product_id, r.master_id, r.sku, r.produto, r.cor, r.tamanho, r.preco_cheio, r.preco_oferta, r.preco_foto,
    CASE WHEN r.preco_cheio > 0 THEN round((1 - r.preco_oferta / r.preco_cheio) * 100, 1) ELSE 0::numeric END,
    r.regra, r.snapshot_date, COALESCE(r.lote, r.estoque),
    GREATEST(0, CASE WHEN r.lote IS NULL THEN r.estoque ELSE LEAST(r.lote - COALESCE(v.pagos, 0), r.estoque) END)::integer,
    r.imagem, r.manual, r.hidden, r.posicao
  FROM full_rows r
  LEFT JOIN LATERAL (
    SELECT sum(i.quantity)::integer AS pagos
    FROM public.campanha_oferta_pedido_itens i JOIN public.orders o ON o.id = i.order_id
    WHERE i.product_id = r.product_id AND i.removed_at IS NULL AND (o.is_paid OR COALESCE(o.paid_externally, false))
      AND COALESCE(o.paid_at, o.updated_at) >= r.lot_since
  ) v ON true
  WHERE r.imagem IS NOT NULL AND r.preco_oferta > 0 AND r.preco_oferta <= r.preco_cheio
    AND r.preco_oferta >= (SELECT pp.cost_price FROM public.pos_products pp WHERE pp.id=r.product_id)
  ORDER BY r.posicao NULLS LAST, (1 - r.preco_oferta / NULLIF(r.preco_cheio, 0)) DESC NULLS LAST, r.produto, r.product_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 200) OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END $fn$;
CREATE OR REPLACE FUNCTION public.campanha_oferta_cart_sync(p_order_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  o record; ev record; it jsonb; r record;
  v_new jsonb := '[]'::jsonb; v_removed jsonb := '[]'::jsonb; v_repriced jsonb := '[]'::jsonb;
  v_changed boolean := false; v_cancel boolean := false;
  v_pid uuid; v_qty integer; v_price numeric; v_full numeric; v_stock integer; v_active boolean; v_item jsonb;
BEGIN
  SELECT x.id, x.event_id, x.products, x.is_paid, x.paid_externally, x.stage, x.origin INTO o
  FROM public.orders x WHERE x.id = p_order_id FOR UPDATE;
  IF o.id IS NULL OR o.is_paid OR COALESCE(o.paid_externally, false) OR o.stage = 'cancelled'
     OR o.products IS NULL OR jsonb_typeof(o.products) <> 'array' THEN
    RETURN jsonb_build_object('changed', false);
  END IF;
  SELECT e.size_offer_enabled, e.size_offer_price_mode INTO ev FROM public.events e WHERE e.id = o.event_id;
  IF NOT COALESCE(ev.size_offer_enabled, false) THEN RETURN jsonb_build_object('changed', false); END IF;

  FOR it IN SELECT x FROM jsonb_array_elements(o.products) x LOOP
    IF jsonb_typeof(it) <> 'object' OR NOT (it ? 'size_offer')
       OR COALESCE(it->'size_offer'->>'product_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_new := v_new || jsonb_build_array(it);
      CONTINUE;
    END IF;
    v_pid := (it->'size_offer'->>'product_id')::uuid;
    IF EXISTS (SELECT 1 FROM public.campanha_oferta_pedido_itens li WHERE li.order_id=o.id AND li.product_id=v_pid AND li.invalidated_at IS NOT NULL) THEN
      v_removed := v_removed || jsonb_build_array(jsonb_build_object('product_id',v_pid,'title',it->>'title','variant',it->>'variant','motivo','lote_esgotado'));
      v_changed:=true; CONTINUE;
    END IF;
    v_qty := GREATEST(1, COALESCE(NULLIF(it->>'quantity', '')::numeric, 1)::integer);
    v_price := COALESCE(NULLIF(it->>'price', '')::numeric, 0);
    v_full := COALESCE(NULLIF(it->'size_offer'->>'preco_cheio', '')::numeric, NULLIF(it->>'basePrice', '')::numeric, v_price);
    v_active := COALESCE((it->'size_offer'->>'ativa')::boolean, true);
    v_item := it;
    r := NULL;
    SELECT * INTO r FROM public.campanha_vitrine_itens(o.event_id, NULL, 1, 0, ARRAY[v_pid], false);

    IF r.product_id IS NULL THEN
      -- Saiu da oferta do dia (ou a equipe escondeu): sem estoque perde o item; com estoque volta ao preço normal.
      SELECT p.stock::integer INTO v_stock FROM public.pos_products p WHERE p.id = v_pid AND p.is_active;
      IF COALESCE(v_stock, 0) <= 0 THEN
        v_removed := v_removed || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'title', it->>'title', 'variant', it->>'variant', 'motivo', 'sem_estoque'));
        v_changed := true;
        CONTINUE;
      END IF;
      IF v_qty > v_stock THEN
        v_qty := v_stock; v_item := jsonb_set(v_item, '{quantity}', to_jsonb(v_qty)); v_changed := true;
      END IF;
      IF ev.size_offer_price_mode = 'acompanha_oferta' AND v_active THEN
        v_item := jsonb_set(v_item, '{price}', to_jsonb(v_full));
        v_item := jsonb_set(v_item, '{size_offer}', (v_item->'size_offer') || jsonb_build_object('ativa', false, 'saiu_em', now()));
        v_repriced := v_repriced || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'title', it->>'title', 'variant', it->>'variant', 'de', v_price, 'para', v_full, 'motivo', 'saiu_da_oferta'));
        v_changed := true;
      END IF;
    ELSIF r.pares_restantes <= 0 THEN
      v_removed := v_removed || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'title', it->>'title', 'variant', it->>'variant', 'motivo', 'lote_esgotado'));
      v_changed := true;
      CONTINUE;
    ELSE
      IF v_qty > r.pares_restantes THEN
        v_qty := r.pares_restantes; v_item := jsonb_set(v_item, '{quantity}', to_jsonb(v_qty)); v_changed := true;
      END IF;
      IF ev.size_offer_price_mode = 'acompanha_oferta' AND (r.preco_oferta <> v_price OR NOT v_active) THEN
        v_item := jsonb_set(v_item, '{price}', to_jsonb(r.preco_oferta));
        v_item := jsonb_set(v_item, '{basePrice}', to_jsonb(r.preco_cheio));
        v_item := jsonb_set(v_item, '{size_offer}', (v_item->'size_offer') || jsonb_build_object(
          'ativa', true, 'preco_oferta', r.preco_oferta, 'preco_cheio', r.preco_cheio, 'snapshot_date', r.snapshot_date,
          'regra', r.regra, 'desconto_pct', r.desconto_pct, 'manual', r.manual));
        v_repriced := v_repriced || jsonb_build_array(jsonb_build_object('product_id', v_pid, 'title', it->>'title', 'variant', it->>'variant', 'de', v_price, 'para', r.preco_oferta, 'motivo', 'oferta_do_dia'));
        v_changed := true;
      END IF;
    END IF;
    v_new := v_new || jsonb_build_array(v_item);
  END LOOP;

  IF NOT v_changed THEN RETURN jsonb_build_object('changed', false); END IF;

  UPDATE public.orders SET products = v_new WHERE id = o.id AND is_paid = false;
  IF jsonb_array_length(v_new) = 0 AND o.origin = 'catalog' THEN
    UPDATE public.orders SET stage = 'cancelled' WHERE id = o.id AND is_paid = false;
    v_cancel := true;
  END IF;

  UPDATE public.campanha_oferta_pedido_itens i
     SET removed_at = now(), removed_reason = x.motivo, updated_at = now()
    FROM (SELECT (e->>'product_id')::uuid AS pid, e->>'motivo' AS motivo FROM jsonb_array_elements(v_removed) e) x
   WHERE i.order_id = o.id AND i.product_id = x.pid AND i.removed_at IS NULL;
  UPDATE public.campanha_oferta_pedido_itens i
     SET unit_price = x.price, quantity = x.qty, updated_at = now()
    FROM (SELECT (e->'size_offer'->>'product_id')::uuid AS pid, (e->>'price')::numeric AS price,
                 GREATEST(1, COALESCE(NULLIF(e->>'quantity', '')::numeric, 1)::integer) AS qty
          FROM jsonb_array_elements(v_new) e WHERE e ? 'size_offer') x
   WHERE i.order_id = o.id AND i.product_id = x.pid AND i.removed_at IS NULL
     AND (i.unit_price IS DISTINCT FROM x.price OR i.quantity IS DISTINCT FROM x.qty);

  RETURN jsonb_build_object('changed', true, 'removed', v_removed, 'repriced', v_repriced, 'cancelled', v_cancel);
END $fn$;
CREATE OR REPLACE FUNCTION public.campanha_oferta_publico_montar(
  p_campanha text, p_event_id uuid, p_size text, p_classes text[] DEFAULT ARRAY['quente', 'morno'],
  p_control_pct numeric DEFAULT NULL, p_limit integer DEFAULT 500, p_test_phone text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  v_pct numeric; v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 5000);
  v_digits text; v_key text; v_cust record; v_camp text := btrim(COALESCE(p_campanha, ''));
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_camp = '' OR length(v_camp) > 80 THEN RAISE EXCEPTION 'Informe o nome da campanha (até 80 letras).'; END IF;
  IF COALESCE(p_size, '') !~ '^[0-9]{2}$' THEN RAISE EXCEPTION 'Informe o número (dois dígitos).'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id) THEN RAISE EXCEPTION 'Evento não encontrado.'; END IF;

  IF p_test_phone IS NOT NULL THEN
    v_digits := regexp_replace(p_test_phone, '\D', '', 'g');
    IF length(v_digits) IN (10, 11) THEN v_digits := '55' || v_digits; END IF;
    v_key := public.automation_phone_key(v_digits);
    IF v_digits !~ '^55[0-9]{10,11}$' OR length(v_key) <> 10 THEN RAISE EXCEPTION 'Telefone de teste inválido: use DDD + número.'; END IF;
    SELECT c.id, c.name INTO v_cust FROM public.customers_unified c
     WHERE c.phone_suffix8 = right(v_key, 8) AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
     ORDER BY c.last_purchase_at DESC NULLS LAST LIMIT 1;
    INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo, is_test)
    VALUES (v_camp, p_event_id, p_size, v_cust.id, v_digits, v_key, v_cust.name, 'teste', 'envio', true)
    ON CONFLICT (campanha, phone_key) DO UPDATE
      SET event_id = EXCLUDED.event_id, tamanho = EXCLUDED.tamanho, is_test = true, grupo = 'envio', created_at = now(),
          quero_at = NULL, quero_message_id = NULL, link_sent_at = NULL, nao_quero_at = NULL;
    RETURN jsonb_build_object('teste', true, 'campanha', v_camp, 'tamanho', p_size, 'envio', 1, 'controle', 0);
  END IF;

  SELECT COALESCE(p_control_pct, e.size_offer_control_pct, 0) INTO v_pct FROM public.events e WHERE e.id = p_event_id;
  v_pct := LEAST(GREATEST(COALESCE(v_pct, 0), 0), 50);

  INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo)
  SELECT v_camp, p_event_id, p_size, c.id, c.phone_e164, k.key, c.name, c.classificacao_disparo,
    CASE WHEN (abs(hashtextextended(c.id::text || ':' || v_camp, 0)) % 10000) < round(v_pct * 100) THEN 'controle' ELSE 'envio' END
  FROM public.customers_unified c
  CROSS JOIN LATERAL (SELECT public.automation_phone_key(c.phone_e164) AS key) k
  WHERE c.shoe_size = p_size AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
    AND c.phone_e164 IS NOT NULL AND length(k.key) = 10
    AND NOT COALESCE(c.opt_out_mass_dispatch, false) AND NOT COALESCE(c.is_banned, false)
    AND NOT EXISTS (
      SELECT 1 FROM public.dispatch_touch_limits lim
      WHERE lim.classificacao=c.classificacao_disparo
        AND (NOT ('oferta'=ANY(lim.tipos_permitidos))
          OR (SELECT count(*) FROM public.dispatch_recipients dr WHERE dr.unified_customer_id=c.id
               AND (dr.status IN ('sent','delivered','read','pending','leased'))
               AND dr.created_at>=date_trunc('month',now())) >= lim.cota_mensal
          OR EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.unified_customer_id=c.id
            AND dr.status IN ('sent','delivered','read','pending','leased')
            AND coalesce(dr.sent_at,dr.created_at)>now()-make_interval(days=>lim.min_dias_entre_toques)))
    )
    AND c.classificacao_disparo = ANY (COALESCE(p_classes, ARRAY['quente', 'morno']))
    AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)
  ORDER BY hashtextextended(c.id::text || ':' || v_camp, 1)
  LIMIT v_limit
  ON CONFLICT (campanha, phone_key) DO NOTHING;

  RETURN (SELECT jsonb_build_object('teste', false, 'campanha', v_camp, 'tamanho', p_size, 'controle_pct', v_pct,
            'envio', count(*) FILTER (WHERE m.grupo = 'envio' AND NOT m.is_test),
            'controle', count(*) FILTER (WHERE m.grupo = 'controle' AND NOT m.is_test))
          FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp);
END $fn$;
CREATE OR REPLACE FUNCTION public.campanha_oferta_botao_claim(p_phone text, p_kind text, p_message_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_key text := public.automation_phone_key(p_phone); m record; v_code text;
BEGIN
  IF length(v_key) <> 10 OR p_kind NOT IN ('quero', 'nao_quero') OR COALESCE(p_message_id, '') = '' THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'invalido');
  END IF;
  SELECT pm.id, pm.event_id, pm.tamanho, pm.is_test, pm.quero_message_id, pm.link_sent_at, pm.nao_quero_at, pm.dispatch_id,
         e.self_service_slug, e.size_offer_enabled, e.size_offer_buttons_enabled, e.public_catalog_enabled, e.public_catalog_until
    INTO m
    FROM public.campanha_oferta_publico pm JOIN public.events e ON e.id = pm.event_id
   WHERE pm.phone_key = v_key AND pm.grupo = 'envio' AND pm.created_at > now() - interval '30 days'
   ORDER BY pm.created_at DESC LIMIT 1
   FOR UPDATE OF pm;
  IF m.id IS NULL THEN RETURN jsonb_build_object('action', 'none', 'reason', 'sem_campanha'); END IF;
  IF NOT COALESCE(m.size_offer_buttons_enabled, false) THEN RETURN jsonb_build_object('action', 'none', 'reason', 'chave_desligada'); END IF;

  IF p_kind = 'nao_quero' THEN
    UPDATE public.campanha_oferta_publico SET nao_quero_at = COALESCE(nao_quero_at, now()) WHERE id = m.id;
    RETURN jsonb_build_object('action', 'opt_out', 'first', m.nao_quero_at IS NULL, 'is_test', m.is_test, 'member_id', m.id);
  END IF;

  IF m.quero_message_id = p_message_id THEN RETURN jsonb_build_object('action', 'none', 'reason', 'repetido'); END IF;
  IF m.link_sent_at IS NOT NULL AND m.link_sent_at > now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'ja_enviado');
  END IF;
  IF NOT COALESCE(m.size_offer_enabled, false) OR NOT COALESCE(m.public_catalog_enabled, false) OR m.self_service_slug IS NULL
     OR (m.public_catalog_until IS NOT NULL AND m.public_catalog_until <= now()) THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'vitrine_fechada');
  END IF;
  IF NOT m.is_test THEN
    SELECT dr.tracking_code INTO v_code FROM public.dispatch_recipients dr
     WHERE dr.dispatch_id = m.dispatch_id AND public.automation_phone_key(dr.phone) = v_key
       AND dr.status = ANY (ARRAY['sent', 'delivered', 'read'])
       AND COALESCE(dr.sent_at, dr.created_at) > now() - interval '15 days'
       AND dr.tracking_code IS NOT NULL
     ORDER BY COALESCE(dr.sent_at, dr.created_at) DESC LIMIT 1;
  END IF;
  UPDATE public.campanha_oferta_publico SET quero_at = now(), quero_message_id = p_message_id, link_sent_at = now() WHERE id = m.id;
  RETURN jsonb_build_object('action', 'send_link', 'slug', m.self_service_slug, 'size', m.tamanho, 'code', v_code,
                            'is_test', m.is_test, 'member_id', m.id, 'event_id', m.event_id);
END $fn$;

CREATE OR REPLACE FUNCTION public.campanha_oferta_lote_esgotado() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.events e WHERE e.id=NEW.event_id AND e.size_offer_enabled) THEN RETURN NEW; END IF;
  -- Somente itens marcados desta compra, nunca percorre pedidos ou estoque inteiro.
  UPDATE public.campanha_oferta_pedido_itens target SET invalidated_at=now()
  WHERE target.product_id IN (
    SELECT src.product_id FROM public.campanha_oferta_pedido_itens src
    WHERE src.order_id=NEW.id AND src.removed_at IS NULL
      AND EXISTS(SELECT 1 FROM public.campanha_vitrine_itens(NEW.event_id,NULL,1,0,ARRAY[src.product_id],true) r WHERE r.pares_restantes<=0)
  ) AND target.order_id<>NEW.id AND target.invalidated_at IS NULL AND target.removed_at IS NULL
    AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=target.order_id AND NOT o.is_paid AND NOT coalesce(o.paid_externally,false) AND o.stage<>'cancelled');
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'oferta_lote_invalidacao: %',SQLERRM;
  RETURN NEW; -- registro de pagamento nunca é bloqueado pela vitrine
END $fn$;
REVOKE ALL ON FUNCTION public.campanha_oferta_lote_esgotado() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_campanha_oferta_lote_esgotado AFTER UPDATE OF is_paid,paid_externally ON public.orders
FOR EACH ROW WHEN ((NEW.is_paid OR coalesce(NEW.paid_externally,false)) AND NOT (OLD.is_paid OR coalesce(OLD.paid_externally,false)))
EXECUTE FUNCTION public.campanha_oferta_lote_esgotado();
