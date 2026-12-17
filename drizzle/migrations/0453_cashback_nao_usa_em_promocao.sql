-- Cashback não é USADO em produto promocional (decisão do Matthews, 17/12/2026). Ganhar cashback em promoção continua valendo.
-- Chave geral em app_settings: cashback_promo_block_enabled (ausente ou false = desligada = valores idênticos aos de hoje).
-- Nada de cobrança, guarda de Pix, void, idempotência ou webhook é alterado: a regra só ajusta o desconto do pedido ainda não pago.

CREATE OR REPLACE FUNCTION public._cashback_num(p text) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN p ~ '^-?[0-9]+(\.[0-9]+)?$' THEN p::numeric END $$;

-- Marca única de "item em promoção" no item gravado do pedido (qualquer fluxo):
-- promo (catálogo/vitrine/oferta por tamanho), promotion/promotion_id/discounted (promoção da live, progressiva, oferta da apresentação),
-- size_offer ativa, ou preço atual abaixo do preço cheio gravado (basePrice).
CREATE OR REPLACE FUNCTION public.cashback_item_promocional(p_item jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(jsonb_typeof(p_item), '') = 'object' AND (
       COALESCE(p_item->>'promo', '') = 'true'
    OR COALESCE(p_item->>'promotion', '') <> ''
    OR COALESCE(p_item->>'promotion_id', '') <> ''
    OR COALESCE(p_item->>'discounted', '') = 'true'
    OR (COALESCE(jsonb_typeof(p_item->'size_offer'), '') = 'object' AND (p_item->'size_offer'->>'ativa') IS DISTINCT FROM 'false')
    OR COALESCE(public._cashback_num(p_item->>'basePrice'), 0) > COALESCE(public._cashback_num(p_item->>'price'), 0) + 0.005) $$;

-- Base elegível para USO de cashback = soma dos itens NÃO promocionais (sem frete).
CREATE OR REPLACE FUNCTION public.cashback_base_elegivel(p_products jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN jsonb_typeof(p_products) = 'array' THEN round(COALESCE((
    SELECT sum(COALESCE(public._cashback_num(x->>'price'), 0) * GREATEST(COALESCE(public._cashback_num(x->>'quantity'), 1), 0))
      FROM jsonb_array_elements(p_products) x WHERE jsonb_typeof(x) = 'object' AND NOT public.cashback_item_promocional(x)), 0), 2) ELSE 0 END $$;

-- Quanto do cashback pode ser abatido: compra mínima vale sobre a base elegível e o abatimento nunca passa dela.
CREATE OR REPLACE FUNCTION public.cashback_uso_permitido(p_products jsonb, p_valor numeric, p_minimo numeric) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN b <= 0 OR b < COALESCE(p_minimo, 0) THEN 0 ELSE round(LEAST(GREATEST(COALESCE(p_valor, 0), 0), b), 2) END
    FROM (SELECT public.cashback_base_elegivel(p_products) AS b) q $$;

CREATE OR REPLACE FUNCTION public.cashback_regra_promocao_ativa() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE((SELECT CASE jsonb_typeof(to_jsonb(s.value)) WHEN 'boolean' THEN to_jsonb(s.value) = 'true'::jsonb
                               WHEN 'object' THEN COALESCE(to_jsonb(s.value)->>'enabled', '') = 'true' ELSE false END
                     FROM public.app_settings s WHERE s.key = 'cashback_promo_block_enabled' LIMIT 1), false) $$;

REVOKE ALL ON FUNCTION public._cashback_num(text), public.cashback_item_promocional(jsonb), public.cashback_base_elegivel(jsonb),
  public.cashback_uso_permitido(jsonb, numeric, numeric), public.cashback_regra_promocao_ativa() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._cashback_num(text), public.cashback_item_promocional(jsonb), public.cashback_base_elegivel(jsonb),
  public.cashback_uso_permitido(jsonb, numeric, numeric), public.cashback_regra_promocao_ativa() TO authenticated, service_role;

-- Tela da equipe (ficha da live): mostra a base antes de abater. Quem garante o valor é o gatilho abaixo.
CREATE OR REPLACE FUNCTION public.cashback_uso_no_pedido(p_order_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p jsonb;
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.is_team_member(auth.uid())) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
  SELECT o.products INTO p FROM public.orders o WHERE o.id = p_order_id;
  RETURN jsonb_build_object('ativa', public.cashback_regra_promocao_ativa(), 'base', public.cashback_base_elegivel(p),
    'tem_promocao', COALESCE((SELECT bool_or(public.cashback_item_promocional(x)) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END) x), false));
END $$;
REVOKE ALL ON FUNCTION public.cashback_uso_no_pedido(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cashback_uso_no_pedido(uuid) TO authenticated, service_role;

-- Trava única para todo fluxo que cobra a partir do pedido (carrinho da live, vitrine, catálogo, checkout, link, pagamento dividido, área de membros):
-- todos leem o desconto gravado no pedido, então o acerto é feito na gravação. Só pedido com cashback e ainda não pago; pago nunca é tocado.
CREATE OR REPLACE FUNCTION public.orders_cashback_promocao_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_min numeric; v_ok numeric; v_diff numeric; v_on boolean := false;
BEGIN
  BEGIN
    v_on := public.cashback_regra_promocao_ativa();
    IF v_on AND NEW.discount_type = 'fixed' THEN
      IF NEW.cashback_id IS NOT NULL THEN SELECT c.min_purchase INTO v_min FROM public.internal_cashback c WHERE c.id = NEW.cashback_id; END IF;
      v_ok := public.cashback_uso_permitido(NEW.products, NEW.cashback_amount, v_min);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Nunca impede a gravação de um pedido: em dúvida, mantém o valor como veio.
    RAISE WARNING 'cashback em promoção não conferido no pedido %: %', NEW.id, SQLERRM;
    RETURN NEW;
  END;
  IF v_ok IS NULL OR v_ok >= NEW.cashback_amount - 0.004 THEN RETURN NEW; END IF;
  v_diff := NEW.cashback_amount - v_ok;
  NEW.discount_value := round(GREATEST(COALESCE(NEW.discount_value, 0) - v_diff, 0), 2);
  IF NEW.discount_value <= 0 THEN NEW.discount_type := NULL; NEW.discount_value := 0; END IF;
  NEW.cashback_amount := v_ok;
  IF v_ok <= 0 THEN NEW.cashback_id := NULL; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orders_cashback_promocao_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_cashback_promocao ON public.orders;
CREATE TRIGGER trg_orders_cashback_promocao
  BEFORE INSERT OR UPDATE OF products, cashback_id, cashback_amount, discount_type, discount_value ON public.orders
  FOR EACH ROW WHEN (NEW.cashback_amount > 0 AND NEW.is_paid IS NOT TRUE AND NEW.paid_externally IS NOT TRUE AND NEW.stage IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.orders_cashback_promocao_guard();

-- OFERTAS POR TAMANHO ------------------------------------------------------------------------------------------------
-- Item de oferta passa a GERAR cashback normalmente (o caso "pago após lote esgotado" continua segurado antes desta conta).
CREATE OR REPLACE FUNCTION public.campanha_oferta_cashback_base(p_order_id uuid, p_paid numeric)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT p_paid $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_cashback_base(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cashback_base(uuid, numeric) TO service_role;

-- Item de oferta NÃO aceita uso de cashback em nenhuma faixa; cupom e prêmio seguem "até 10%" e nunca abaixo do custo.
CREATE OR REPLACE FUNCTION public.campanha_oferta_desconto_base(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; v_modo text; it jsonb; v_price numeric; v_qty numeric; v_line numeric; v_cost numeric;
  v_sub numeric := 0; v_base numeric := 0; v_teto numeric := 0; v_atual numeric := 0; v_perm numeric := 0; v_dv numeric;
  v_normal numeric := 0; v_cb numeric := 0; v_cb_perm numeric;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.products, x.event_id, x.discount_type, x.discount_value, x.cashback_id, x.cashback_amount INTO o FROM public.orders x WHERE x.id = p_order_id;
  IF o.products IS NULL OR jsonb_typeof(o.products) <> 'array' THEN RETURN jsonb_build_object('enabled', false); END IF;
  SELECT e.size_offer_stack_mode INTO v_modo FROM public.events e WHERE e.id = o.event_id AND e.size_offer_enabled;
  IF v_modo IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(o.products) x
       WHERE jsonb_typeof(x) = 'object' AND x ? 'size_offer' AND (x->'size_offer'->>'ativa') IS DISTINCT FROM 'false') THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  FOR it IN SELECT x FROM jsonb_array_elements(o.products) x WHERE jsonb_typeof(x) = 'object' LOOP
    v_price := COALESCE(NULLIF(it->>'price', '')::numeric, 0);
    v_qty := GREATEST(1, COALESCE(NULLIF(it->>'quantity', '')::numeric, 1));
    v_line := v_price * v_qty;
    v_sub := v_sub + v_line;
    IF NOT (it ? 'size_offer') OR (it->'size_offer'->>'ativa') = 'false' THEN
      v_base := v_base + v_line; v_teto := v_teto + v_line; v_normal := v_normal + v_line;
    ELSIF public.campanha_oferta_item_acumula(it, v_modo) THEN
      v_cost := NULL;
      IF COALESCE(it->'size_offer'->>'product_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        SELECT p.cost_price INTO v_cost FROM public.pos_products p WHERE p.id = (it->'size_offer'->>'product_id')::uuid;
      END IF;
      -- Custo não encontrado: fecha a favor da loja (item sem direito).
      IF COALESCE(v_cost, 0) > 0 AND v_price > v_cost THEN
        v_base := v_base + v_line; v_teto := v_teto + (v_price - v_cost) * v_qty;
      END IF;
    END IF;
  END LOOP;
  v_dv := COALESCE(o.discount_value, 0);
  IF o.discount_type = 'percentage' AND v_dv > 0 THEN
    v_atual := v_sub * v_dv / 100; v_perm := LEAST(v_base * v_dv / 100, v_teto);
  ELSIF o.discount_type IS NOT NULL AND v_dv > 0 THEN
    v_atual := v_dv;
    -- Cashback usado nunca vale em item de oferta (decisão de 17/12): só sobre os itens normais do pedido.
    IF o.cashback_id IS NOT NULL OR COALESCE(o.cashback_amount, 0) > 0 THEN v_cb := LEAST(GREATEST(COALESCE(o.cashback_amount, 0), 0), v_dv); END IF;
    v_cb_perm := LEAST(v_cb, v_normal);
    -- Cupom e prêmio seguem a regra de ontem: itens com direito, nunca abaixo do custo.
    v_perm := v_cb_perm + LEAST(v_dv - v_cb, GREATEST(v_teto - v_cb_perm, 0));
  END IF;
  RETURN jsonb_build_object('enabled', true, 'modo', v_modo, 'sub', round(v_sub, 2), 'base', round(v_base, 2), 'teto', round(v_teto, 2),
    'atual', round(v_atual, 2), 'permitido', round(GREATEST(v_perm, 0), 2), 'normal', round(v_normal, 2),
    'cashback_permitido', round(v_cb_perm, 2));
END $$;

CREATE OR REPLACE FUNCTION public.campanha_oferta_cobranca_check(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; v_sync jsonb; d jsonb; it record; v_left integer; v_res integer; v_free timestamptz; v_perm numeric; v_cbp numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = p_order_id AND i.removed_at IS NULL) THEN
    RETURN jsonb_build_object('ok', true, 'offer', false);
  END IF;
  SELECT x.id, x.event_id, x.is_paid, x.paid_externally, x.stage INTO o FROM public.orders x WHERE x.id = p_order_id;
  IF o.id IS NULL OR o.is_paid OR COALESCE(o.paid_externally, false) THEN RETURN jsonb_build_object('ok', true, 'offer', true); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = o.event_id AND e.size_offer_enabled AND e.size_offer_charge_check_enabled) THEN
    RETURN jsonb_build_object('ok', true, 'offer', true, 'checked', false);
  END IF;
  v_sync := public.campanha_oferta_cart_sync(p_order_id);
  IF COALESCE((v_sync->>'changed')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'offer', true, 'checked', true,
      'reason', CASE WHEN COALESCE((v_sync->>'cancelled')::boolean, false) OR jsonb_array_length(COALESCE(v_sync->'removed', '[]'::jsonb)) > 0
                     THEN 'offer_ended' ELSE 'offer_changed' END,
      'sync', v_sync);
  END IF;

  -- Desconto acumulado (cashback usado, cupom): só vale nos itens com direito e nunca abaixo do custo.
  d := public.campanha_oferta_desconto_base(p_order_id);
  IF COALESCE((d->>'enabled')::boolean, false) AND (d->>'permitido')::numeric < (d->>'atual')::numeric THEN
    v_perm := (d->>'permitido')::numeric;
    v_cbp := NULLIF(d->>'cashback_permitido', '')::numeric;
    UPDATE public.orders x SET
      cashback_amount = CASE WHEN x.cashback_id IS NOT NULL AND x.discount_type = 'fixed' THEN LEAST(COALESCE(x.cashback_amount, 0), COALESCE(v_cbp, v_perm)) ELSE x.cashback_amount END,
      cashback_id = CASE WHEN x.cashback_id IS NOT NULL AND x.discount_type = 'fixed' AND LEAST(COALESCE(x.cashback_amount, 0), COALESCE(v_cbp, v_perm)) <= 0 THEN NULL ELSE x.cashback_id END,
      discount_type = CASE WHEN v_perm > 0 THEN 'fixed' END,
      discount_value = v_perm
    WHERE x.id = p_order_id AND NOT x.is_paid;
    RETURN jsonb_build_object('ok', false, 'offer', true, 'checked', true, 'reason', 'offer_discount', 'de', d->'atual', 'para', v_perm);
  END IF;

  -- Reserva do par: outra cliente que já está pagando o último par segura a vez por alguns minutos.
  FOR it IN SELECT i.product_id, i.quantity FROM public.campanha_oferta_pedido_itens i
            WHERE i.order_id = p_order_id AND i.removed_at IS NULL AND i.invalidated_at IS NULL ORDER BY i.product_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('campanha_oferta_lote:' || it.product_id::text, 0));
    v_left := NULL;
    SELECT v.pares_restantes INTO v_left FROM public.campanha_vitrine_itens(o.event_id, NULL, 1, 0, ARRAY[it.product_id], true) v;
    IF v_left IS NULL THEN CONTINUE; END IF;
    SELECT COALESCE(sum(r.quantity), 0)::integer, min(r.expires_at) INTO v_res, v_free
      FROM public.campanha_oferta_reservas r JOIN public.orders ro ON ro.id = r.order_id
     WHERE r.product_id = it.product_id AND r.order_id <> p_order_id AND r.expires_at > now()
       AND NOT (ro.is_paid OR COALESCE(ro.paid_externally, false)) AND ro.stage IS DISTINCT FROM 'cancelled';
    IF v_left - v_res < it.quantity THEN
      RETURN jsonb_build_object('ok', false, 'offer', true, 'checked', true, 'reason', 'offer_reserved', 'product_id', it.product_id, 'libera_em', v_free);
    END IF;
  END LOOP;
  DELETE FROM public.campanha_oferta_reservas r WHERE r.expires_at < now() - interval '1 day'
    AND r.product_id IN (SELECT i.product_id FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = p_order_id);
  INSERT INTO public.campanha_oferta_reservas (order_id, product_id, event_id, quantity, expires_at)
  SELECT p_order_id, i.product_id, o.event_id, i.quantity, now() + interval '30 minutes'
    FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = p_order_id AND i.removed_at IS NULL AND i.invalidated_at IS NULL
  ON CONFLICT (order_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity, expires_at = EXCLUDED.expires_at;
  RETURN jsonb_build_object('ok', true, 'offer', true, 'checked', true);
END $$;

REVOKE ALL ON FUNCTION public.campanha_oferta_desconto_base(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_desconto_base(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.campanha_oferta_cobranca_check(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cobranca_check(uuid) TO service_role;
