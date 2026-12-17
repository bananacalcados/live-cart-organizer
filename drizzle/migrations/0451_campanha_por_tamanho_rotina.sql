-- Campanha por tamanho (17/12/2026): rotina automática, reserva de par, regra de descontos acumulados
-- e bloqueios do pedido "pago após lote esgotado". Tudo nasce desligado: nenhuma rotina é criada aqui.

-- 1) Regra de descontos acumulados por evento ------------------------------------------------
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS size_offer_stack_mode text NOT NULL DEFAULT 'ate_10';
ALTER TABLE public.events ADD CONSTRAINT events_size_offer_stack_mode_chk CHECK (size_offer_stack_mode IN ('ate_10', 'nao'));

-- 2) Tabelas -----------------------------------------------------------------------------------
CREATE TABLE public.campanha_tamanho_rotinas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome text NOT NULL,
  event_id uuid NOT NULL REFERENCES public.events(id),
  tamanhos text[] NOT NULL,
  whatsapp_number_id uuid NOT NULL,
  template_name text NOT NULL,
  template_language text NOT NULL DEFAULT 'pt_BR',
  template_category text,
  template_components jsonb NOT NULL DEFAULT '[]'::jsonb,
  variables_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  has_dynamic_vars boolean NOT NULL DEFAULT false,
  header_media_url text,
  intervalo_dias integer NOT NULL DEFAULT 7 CHECK (intervalo_dias BETWEEN 1 AND 90),
  hora integer NOT NULL DEFAULT 10 CHECK (hora BETWEEN 8 AND 19),
  minuto integer NOT NULL DEFAULT 0 CHECK (minuto BETWEEN 0 AND 59),
  dias_semana integer[] NOT NULL DEFAULT '{1,2,3,4,5}',
  max_clientes integer NOT NULL DEFAULT 200 CHECK (max_clientes BETWEEN 1 AND 5000),
  acumula text NOT NULL DEFAULT 'ate_10' CHECK (acumula IN ('ate_10', 'nao')),
  controle boolean NOT NULL DEFAULT false,
  ativa boolean NOT NULL DEFAULT false,
  proxima_data date,
  ultima_execucao_em timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.campanha_tamanho_execucoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rotina_id uuid NOT NULL REFERENCES public.campanha_tamanho_rotinas(id) ON DELETE CASCADE,
  dia date NOT NULL,
  status text NOT NULL,
  motivo text,
  campanha text,
  dispatch_id uuid,
  publico integer NOT NULL DEFAULT 0,
  controle integer NOT NULL DEFAULT 0,
  adiamentos integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rotina_id, dia)
);
CREATE INDEX campanha_tamanho_execucoes_dispatch_idx ON public.campanha_tamanho_execucoes (dispatch_id) WHERE dispatch_id IS NOT NULL;
CREATE TABLE public.campanha_oferta_reservas (
  order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  event_id uuid,
  quantity integer NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX campanha_oferta_reservas_product_idx ON public.campanha_oferta_reservas (product_id, expires_at);

ALTER TABLE public.campanha_tamanho_rotinas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campanha_tamanho_execucoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campanha_oferta_reservas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campanha_tamanho_rotinas, public.campanha_tamanho_execucoes, public.campanha_oferta_reservas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.campanha_tamanho_rotinas, public.campanha_tamanho_execucoes TO authenticated;
GRANT ALL ON public.campanha_tamanho_rotinas, public.campanha_tamanho_execucoes, public.campanha_oferta_reservas TO service_role;
CREATE POLICY "Administrador vê as campanhas por tamanho" ON public.campanha_tamanho_rotinas FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::public.app_role));
CREATE POLICY "Administrador vê as execuções" ON public.campanha_tamanho_execucoes FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::public.app_role));
-- campanha_oferta_reservas: sem política = só o servidor.

-- 3) Regra de descontos acumulados -------------------------------------------------------------
-- Item normal sempre aceita. Item de oferta só aceita com a opção "só até 10%" e desconto de até 10% (mesma conta em centavos do Pix).
CREATE OR REPLACE FUNCTION public.campanha_oferta_item_acumula(p_item jsonb, p_modo text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN NOT (p_item ? 'size_offer') OR (p_item->'size_offer'->>'ativa') = 'false' THEN true
    WHEN COALESCE(p_modo, 'ate_10') <> 'ate_10' THEN false
    ELSE round(COALESCE(NULLIF(p_item->>'price', '')::numeric, 0) * 100)
         >= floor(round(COALESCE(NULLIF(p_item->'size_offer'->>'preco_cheio', '')::numeric, NULLIF(p_item->>'basePrice', '')::numeric,
                                 NULLIF(p_item->>'price', '')::numeric, 0) * 100) * 0.9)
  END
$$;

-- Quanto de desconto (cashback usado, cupom, prêmio) o pedido aceita: itens com direito, e nunca abaixo do custo do item de oferta.
CREATE OR REPLACE FUNCTION public.campanha_oferta_desconto_base(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; v_modo text; it jsonb; v_price numeric; v_qty numeric; v_line numeric; v_cost numeric;
  v_sub numeric := 0; v_base numeric := 0; v_teto numeric := 0; v_atual numeric := 0; v_perm numeric := 0; v_dv numeric;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.products, x.event_id, x.discount_type, x.discount_value INTO o FROM public.orders x WHERE x.id = p_order_id;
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
      v_base := v_base + v_line; v_teto := v_teto + v_line;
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
    v_atual := v_dv; v_perm := LEAST(v_dv, v_teto);
  END IF;
  RETURN jsonb_build_object('enabled', true, 'modo', v_modo, 'sub', round(v_sub, 2), 'base', round(v_base, 2), 'teto', round(v_teto, 2),
    'atual', round(v_atual, 2), 'permitido', round(GREATEST(v_perm, 0), 2));
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_desconto_base(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_desconto_base(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.campanha_oferta_item_acumula(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_item_acumula(jsonb, text) TO authenticated, service_role;

-- Cashback ganho: item de oferta com direito passa a contar; os outros continuam fora.
CREATE OR REPLACE FUNCTION public.campanha_oferta_cashback_base(p_order_id uuid, p_paid numeric)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE items jsonb; v_modo text; total numeric; eligible numeric;
BEGIN
  SELECT o.products, e.size_offer_stack_mode INTO items, v_modo FROM public.orders o JOIN public.events e ON e.id = o.event_id
   WHERE o.id = p_order_id AND e.size_offer_enabled AND EXISTS (SELECT 1 FROM jsonb_array_elements(o.products) x WHERE x ? 'size_offer');
  IF items IS NULL THEN RETURN p_paid; END IF;
  SELECT sum((x->>'price')::numeric * COALESCE((x->>'quantity')::numeric, 1)),
         sum((x->>'price')::numeric * COALESCE((x->>'quantity')::numeric, 1)) FILTER (WHERE public.campanha_oferta_item_acumula(x, v_modo))
    INTO total, eligible FROM jsonb_array_elements(items) x;
  RETURN CASE WHEN COALESCE(total, 0) > 0 THEN round(p_paid * COALESCE(eligible, 0) / total, 2) ELSE 0 END;
END $$;

-- 4) Conferência antes da cobrança: acerta o desconto acumulado e reserva o par ---------------
CREATE OR REPLACE FUNCTION public.campanha_oferta_cobranca_check(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; v_sync jsonb; d jsonb; it record; v_left integer; v_res integer; v_free timestamptz; v_perm numeric;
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
    UPDATE public.orders x SET
      cashback_amount = CASE WHEN x.cashback_id IS NOT NULL AND x.discount_type = 'fixed' AND x.cashback_amount = x.discount_value THEN v_perm ELSE x.cashback_amount END,
      cashback_id = CASE WHEN x.cashback_id IS NOT NULL AND x.discount_type = 'fixed' AND x.cashback_amount = x.discount_value AND v_perm <= 0 THEN NULL ELSE x.cashback_id END,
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
REVOKE ALL ON FUNCTION public.campanha_oferta_cobranca_check(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cobranca_check(uuid) TO service_role;

-- 5) Pedido "pago após lote esgotado": sem convite do catálogo; compra só vai para a Meta depois de liberado ---
DO $$
DECLARE d text;
BEGIN
  IF to_regprocedure('public.live_catalog_schedule_invite()') IS NULL THEN RETURN; END IF;
  d := pg_get_functiondef('public.live_catalog_schedule_invite()'::regprocedure);
  IF position('size_offer_hold' IN d) > 0 THEN RETURN; END IF;
  d := replace(d, E' IF NEW.stage = ''cancelled''',
    E' IF NEW.size_offer_hold IS NOT NULL AND NOT (NEW.size_offer_hold ? ''liberado_em'') THEN RETURN NEW; END IF;\n IF NEW.stage = ''cancelled''');
  IF position('size_offer_hold' IN d) = 0 THEN RAISE EXCEPTION 'ajuste do convite do catálogo não aplicado'; END IF;
  EXECUTE d;
END $$;

CREATE OR REPLACE FUNCTION public.campanha_oferta_hold_liberar(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_hold jsonb; v_event uuid; v_pickup uuid; v_check boolean; o record; v_total numeric;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT x.size_offer_hold, x.event_id, x.pickup_store_id INTO v_hold, v_event, v_pickup FROM public.orders x WHERE x.id = p_order_id FOR UPDATE;
  IF v_hold IS NULL THEN RAISE EXCEPTION 'Pedido sem marca de lote esgotado.'; END IF;
  -- Mesma ordem do roteamento para a Expedição: loja da retirada, senão loja padrão do evento.
  v_check := v_pickup IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = v_event AND e.default_store_id IS NOT NULL);
  IF NOT (v_hold ? 'liberado_em') THEN
    v_hold := v_hold || jsonb_build_object('liberado_em', now(), 'liberado_por', auth.uid());
    UPDATE public.orders SET size_offer_hold = v_hold, payment_review_required = false WHERE id = p_order_id;
    -- A compra só vai para a Meta agora que a equipe confirmou o pedido (mesma conta e mesma chave do envio normal).
    BEGIN
      SELECT x.products, x.discount_type, x.discount_value, x.free_shipping, x.shipping_cost, x.meta_capi_purchase_sent_at INTO o
        FROM public.orders x WHERE x.id = p_order_id;
      IF o.meta_capi_purchase_sent_at IS NULL THEN
        SELECT COALESCE(sum((i->>'price')::numeric * (i->>'quantity')::numeric), 0) INTO v_total FROM jsonb_array_elements(COALESCE(o.products, '[]'::jsonb)) i;
        IF o.discount_type = 'fixed' THEN v_total := v_total - COALESCE(o.discount_value, 0);
        ELSIF o.discount_type = 'percentage' THEN v_total := v_total - round(v_total * COALESCE(o.discount_value, 0) / 100, 2); END IF;
        IF NOT COALESCE(o.free_shipping, false) THEN v_total := v_total + COALESCE(o.shipping_cost, 0); END IF;
        IF v_total > 0 THEN
          PERFORM net.http_post(
            url := 'https://tqxhcyuxgqbzqwoidpie.supabase.co/functions/v1/meta-capi-event',
            headers := jsonb_build_object('Content-Type', 'application/json'),
            body := jsonb_build_object('event_name', 'Purchase', 'event_id', 'purchase_order_' || p_order_id::text, 'order_id', p_order_id::text,
                                       'value', v_total, 'currency', 'BRL', 'action_source', 'website', 'from_server', true));
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'hold_liberar meta: %', SQLERRM;
    END;
  END IF;
  RETURN v_hold || jsonb_build_object('conferir_estoque', v_check);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_hold_liberar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_hold_liberar(uuid) TO authenticated, service_role;

-- 6) Número da cliente pelo código de rastreio do disparo --------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_oferta_tamanho_por_codigo(p_event_id uuid, p_code text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.tamanho FROM public.dispatch_recipients dr
    JOIN public.campanha_oferta_publico m ON m.dispatch_id = dr.dispatch_id AND m.phone_key = public.automation_phone_key(dr.phone)
   WHERE dr.tracking_code = p_code AND p_code ~ '^[a-z0-9]{6,8}$' AND m.event_id = p_event_id AND NOT m.is_test
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_tamanho_por_codigo(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_tamanho_por_codigo(uuid, text) TO service_role;

-- 7) Rotina ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_proxima_data(p_from date, p_dias integer[])
RETURNS date LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT d::date FROM generate_series(p_from::timestamp, p_from::timestamp + interval '13 days', interval '1 day') d
   WHERE extract(dow FROM d)::integer = ANY (p_dias) ORDER BY d LIMIT 1
$$;

-- Cancela um envio da rotina que ainda não saiu: ninguém fica contado na cota nem preso na regra de "não repetir".
CREATE OR REPLACE FUNCTION public.campanha_tamanho_limpar_envio(p_dispatch_id uuid, p_motivo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE public.dispatch_recipients SET status = 'blocked', last_error = 'campanha por tamanho: ' || COALESCE(p_motivo, 'cancelada'), lease_until = NULL
   WHERE dispatch_id = p_dispatch_id AND status = 'pending';
  DELETE FROM public.campanha_oferta_publico WHERE dispatch_id = p_dispatch_id AND NOT is_test AND quero_at IS NULL AND nao_quero_at IS NULL;
  UPDATE public.campanha_tamanho_execucoes SET status = 'cancelado', motivo = p_motivo, updated_at = now() WHERE dispatch_id = p_dispatch_id;
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_limpar_envio(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.campanha_tamanho_executar(p_rotina uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r public.campanha_tamanho_rotinas%ROWTYPE; ev record;
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_camp text; v_sizes text[]; v_disp uuid; v_cand jsonb; v_when timestamptz; v_pct numeric; v_ins integer; v_ctrl integer;
  v_next date;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_rotina FOR UPDATE;
  IF r.id IS NULL OR NOT r.ativa THEN RETURN 'desligada'; END IF;
  IF r.proxima_data IS NULL OR r.proxima_data > v_today THEN RETURN 'nao_e_dia'; END IF;
  v_next := public.campanha_tamanho_proxima_data(v_today + 1, r.dias_semana);
  IF NOT (extract(dow FROM v_today)::integer = ANY (r.dias_semana)) THEN
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'dia_nao_permitido';
  END IF;
  IF EXISTS (SELECT 1 FROM public.campanha_tamanho_execucoes x WHERE x.rotina_id = r.id AND x.dia = v_today) THEN RETURN 'ja_executou'; END IF;
  -- Sem foto do dia não há envio; a rotina tenta de novo na próxima foto.
  IF NOT EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date = v_today) THEN RETURN 'sem_foto'; END IF;

  SELECT e.id, e.self_service_slug, e.size_offer_enabled, e.public_catalog_enabled, e.public_catalog_until INTO ev FROM public.events e WHERE e.id = r.event_id;
  IF ev.id IS NULL OR NOT COALESCE(ev.size_offer_enabled, false) OR NOT COALESCE(ev.public_catalog_enabled, false) OR ev.self_service_slug IS NULL
     OR (ev.public_catalog_until IS NOT NULL AND ev.public_catalog_until <= now())
     OR NOT EXISTS (SELECT 1 FROM public.whatsapp_numbers w WHERE w.id = r.whatsapp_number_id AND w.provider = 'meta' AND COALESCE(w.is_active, true)) THEN
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo) VALUES (r.id, v_today, 'pulou', 'vitrine_ou_instancia_desligada');
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'vitrine_ou_instancia_desligada';
  END IF;

  -- Só números que têm produto em oferta hoje: quem calça um número sem oferta não recebe nada.
  SELECT array_agg(t.tamanho) INTO v_sizes FROM public.campanha_vitrine_tamanhos(r.event_id) t WHERE t.tamanho = ANY (r.tamanhos) AND t.itens > 0;
  IF v_sizes IS NULL THEN
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo) VALUES (r.id, v_today, 'pulou', 'sem_oferta_nos_numeros');
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'sem_oferta_nos_numeros';
  END IF;

  v_camp := 'rotina:' || left(r.id::text, 8) || ':' || to_char(v_today, 'YYYYMMDD');
  v_pct := CASE WHEN r.controle THEN 10 ELSE 0 END;
  INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo)
  SELECT v_camp, r.event_id, c.shoe_size, c.id, c.phone_e164, k.key, c.name, c.classificacao_disparo,
    CASE WHEN (abs(hashtextextended(c.id::text || ':' || v_camp, 0)) % 10000) < round(v_pct * 100) THEN 'controle' ELSE 'envio' END
  FROM public.customers_unified c
  CROSS JOIN LATERAL (SELECT public.automation_phone_key(c.phone_e164) AS key) k
  WHERE c.shoe_size = ANY (v_sizes) AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
    AND c.phone_e164 IS NOT NULL AND length(k.key) = 10
    AND NOT COALESCE(c.opt_out_mass_dispatch, false) AND NOT COALESCE(c.is_banned, false)
    AND c.classificacao_disparo = ANY (ARRAY['quente', 'morno'])
    AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)
    -- Não repete para a mesma cliente antes de X dias (vale também para quem ficou no grupo de comparação).
    AND NOT EXISTS (SELECT 1 FROM public.campanha_oferta_publico m
       WHERE m.phone_key = k.key AND m.event_id = r.event_id AND NOT m.is_test
         AND (m.created_at AT TIME ZONE 'America/Sao_Paulo')::date > v_today - r.intervalo_dias)
    AND NOT EXISTS (
      SELECT 1 FROM public.dispatch_touch_limits lim
      WHERE lim.classificacao = c.classificacao_disparo
        AND (NOT ('oferta' = ANY (lim.tipos_permitidos))
          OR (SELECT count(*) FROM public.dispatch_recipients dr WHERE dr.unified_customer_id = c.id
               AND dr.status IN ('sent', 'delivered', 'read', 'pending', 'leased')
               AND dr.created_at >= date_trunc('month', now())) >= lim.cota_mensal
          OR EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.unified_customer_id = c.id
               AND dr.status IN ('sent', 'delivered', 'read', 'pending', 'leased')
               AND COALESCE(dr.sent_at, dr.created_at) > now() - make_interval(days => lim.min_dias_entre_toques))))
  ORDER BY hashtextextended(c.id::text || ':' || v_camp, 1)
  LIMIT r.max_clientes
  ON CONFLICT (campanha, phone_key) DO NOTHING;

  SELECT jsonb_agg(jsonb_build_object('unified_id', m.customer_id, 'phone', m.phone, 'name', m.nome)) INTO v_cand
    FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp AND m.grupo = 'envio' AND NOT m.is_test AND m.dispatch_id IS NULL;
  IF v_cand IS NULL THEN
    DELETE FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id IS NULL;
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, campanha) VALUES (r.id, v_today, 'pulou', 'sem_clientes', v_camp);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'sem_clientes';
  END IF;

  -- Disparo normal, criado parado; os destinatários entram pelo mesmo motor de cota de todo disparo.
  INSERT INTO public.dispatch_history (template_name, campaign_name, template_language, whatsapp_number_id, audience_source, audience_filters,
      total_recipients, variables_config, force_resend, track_clicks, status, template_components, has_dynamic_vars, header_media_url,
      template_category, tipo_comunicacao, provider)
  VALUES (r.template_name, 'Campanha por tamanho — ' || r.nome || ' — ' || to_char(v_today, 'DD/MM'), r.template_language, r.whatsapp_number_id,
      'oferta_tamanho', jsonb_build_object('rotina_id', r.id, 'campanha', v_camp, 'tamanhos', to_jsonb(v_sizes)),
      0, r.variables_config, false, true, 'scheduled_paused', r.template_components, r.has_dynamic_vars, r.header_media_url,
      COALESCE(r.template_category, 'MARKETING'), 'oferta', 'meta_cloud')
  RETURNING id INTO v_disp;
  PERFORM public.enqueue_dispatch_recipients_guarded(v_disp, v_cand, 'oferta', 'meta_cloud');

  DELETE FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp AND m.grupo = 'envio' AND NOT m.is_test AND m.dispatch_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.dispatch_id = v_disp AND dr.unified_customer_id = m.customer_id);
  UPDATE public.campanha_oferta_publico SET dispatch_id = v_disp WHERE campanha = v_camp AND NOT is_test AND dispatch_id IS NULL;
  SELECT count(*) FILTER (WHERE grupo = 'envio'), count(*) FILTER (WHERE grupo = 'controle') INTO v_ins, v_ctrl
    FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id = v_disp;
  IF v_ins = 0 THEN
    UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = v_disp;
    DELETE FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id = v_disp;
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, campanha, dispatch_id) VALUES (r.id, v_today, 'pulou', 'sem_clientes', v_camp, v_disp);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'sem_clientes';
  END IF;

  v_when := GREATEST((v_today + make_time(r.hora, r.minuto, 0)) AT TIME ZONE 'America/Sao_Paulo', now() + interval '5 minutes');
  UPDATE public.dispatch_history SET status = 'scheduled', scheduled_at = v_when WHERE id = v_disp;
  INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, campanha, dispatch_id, publico, controle)
  VALUES (r.id, v_today, 'agendado', v_camp, v_disp, v_ins, v_ctrl);
  UPDATE public.campanha_tamanho_rotinas
     SET ultima_execucao_em = now(), proxima_data = public.campanha_tamanho_proxima_data(v_today + r.intervalo_dias, r.dias_semana), updated_at = now()
   WHERE id = r.id;
  RETURN 'agendado';
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_executar(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_executar(uuid) TO service_role;

-- A foto do dia é o evento que acorda as rotinas (sem agendador novo). Erro aqui nunca derruba a foto.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_rotinas_do_dia()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  FOR r IN SELECT x.id FROM public.campanha_tamanho_rotinas x WHERE x.ativa AND x.proxima_data <= v_today ORDER BY x.created_at LOOP
    BEGIN
      PERFORM public.campanha_tamanho_executar(r.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'campanha por tamanho %: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'campanha por tamanho: %', SQLERRM;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_campanha_tamanho_rotinas AFTER INSERT ON public.campanha_oferta_snapshot
  FOR EACH STATEMENT EXECUTE FUNCTION public.campanha_tamanho_rotinas_do_dia();

-- Na hora de sair: nunca durante live nem junto de outro disparo. Adia 30 min; depois das 20h fica para o próximo dia permitido.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_disparo_gate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x record; v_busy text;
  -- Relógio: sempre o do banco; o ajuste abaixo só existe para a prova em banco de teste (ninguém consegue defini-lo pelo aplicativo).
  v_now timestamptz := COALESCE(NULLIF(current_setting('campanha_tamanho.agora', true), '')::timestamptz, now());
  v_sp timestamp;
BEGIN
  v_sp := v_now AT TIME ZONE 'America/Sao_Paulo';
  SELECT e.id, e.rotina_id, rt.ativa, rt.dias_semana INTO x
    FROM public.campanha_tamanho_execucoes e JOIN public.campanha_tamanho_rotinas rt ON rt.id = e.rotina_id
   WHERE e.dispatch_id = NEW.id;
  IF x.id IS NULL THEN RETURN NEW; END IF;
  IF NOT x.ativa THEN
    PERFORM public.campanha_tamanho_limpar_envio(NEW.id, 'rotina_desligada');
    NEW.status := 'cancelled'; NEW.completed_at := now();
    RETURN NEW;
  END IF;
  v_busy := CASE
    WHEN EXISTS (SELECT 1 FROM public.events ev WHERE ev.is_live_broadcasting OR (ev.live_active_until IS NOT NULL AND ev.live_active_until > now())) THEN 'live_no_ar'
    WHEN EXISTS (SELECT 1 FROM public.dispatch_history d WHERE d.id <> NEW.id AND d.status IN ('sending', 'processing')) THEN 'disparo_saindo'
    WHEN EXISTS (SELECT 1 FROM public.event_bulk_sends b WHERE b.status IN ('queued', 'processing')) THEN 'envio_da_live'
  END;
  IF v_busy IS NULL AND v_sp::time < time '20:00' THEN
    UPDATE public.campanha_tamanho_execucoes SET status = 'enviando', motivo = NULL, updated_at = now() WHERE id = x.id;
    RETURN NEW;
  END IF;
  IF (v_sp + interval '30 minutes')::time >= time '20:00' OR (v_sp + interval '30 minutes')::date <> v_sp::date THEN
    PERFORM public.campanha_tamanho_limpar_envio(NEW.id, COALESCE(v_busy, 'fora_do_horario'));
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = public.campanha_tamanho_proxima_data(v_sp::date + 1, x.dias_semana), updated_at = now()
     WHERE id = x.rotina_id;
    NEW.status := 'cancelled'; NEW.completed_at := now();
    RETURN NEW;
  END IF;
  UPDATE public.campanha_tamanho_execucoes SET status = 'adiado', motivo = v_busy, adiamentos = adiamentos + 1, updated_at = now() WHERE id = x.id;
  NEW.status := 'scheduled';
  NEW.scheduled_at := v_now + interval '30 minutes';
  NEW.started_at := OLD.started_at;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_campanha_tamanho_disparo_gate BEFORE UPDATE OF status ON public.dispatch_history
  FOR EACH ROW WHEN (OLD.status = 'scheduled' AND NEW.status = 'sending' AND NEW.audience_source = 'oferta_tamanho')
  EXECUTE FUNCTION public.campanha_tamanho_disparo_gate();

-- 8) Tela -----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_resumo(p_event_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_day date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT max(s.snapshot_date) INTO v_day FROM public.campanha_oferta_snapshot s;
  RETURN jsonb_build_object(
    'foto', v_day,
    'foto_de_hoje', v_day IS NOT NULL AND v_day = (now() AT TIME ZONE 'America/Sao_Paulo')::date,
    'tamanhos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('tamanho', n.t, 'clientes', COALESCE(c.n, 0), 'produtos', COALESCE(i.itens, 0), 'pares', COALESCE(p.pares, 0)) ORDER BY n.t)
      FROM (SELECT to_char(g, 'FM00') AS t FROM generate_series(33, 44) g) n
      LEFT JOIN (
        SELECT cu.shoe_size AS t, count(*) AS n FROM public.customers_unified cu
         WHERE cu.shoe_size IS NOT NULL AND cu.merged_into_id IS NULL AND cu.shoe_size ~ '^[0-9]{2}$'
           AND cu.classificacao_disparo IN ('quente', 'morno') AND cu.phone_e164 IS NOT NULL
           AND NOT COALESCE(cu.is_archived, false) AND NOT COALESCE(cu.opt_out_mass_dispatch, false) AND NOT COALESCE(cu.is_banned, false)
         GROUP BY cu.shoe_size) c ON c.t = n.t
      LEFT JOIN (SELECT v.tamanho AS t, v.itens FROM public.campanha_vitrine_tamanhos(p_event_id) v) i ON i.t = n.t
      LEFT JOIN (
        SELECT s.tamanho AS t, sum(s.pares_em_oferta) AS pares FROM public.campanha_oferta_snapshot s
         WHERE s.snapshot_date = v_day AND s.store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND s.regra_aplicada IS NOT NULL
           AND s.pares_em_oferta > 0 AND COALESCE(s.tem_foto, false)
         GROUP BY s.tamanho) p ON p.t = n.t), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_resumo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_resumo(uuid) TO authenticated, service_role;

-- Salvar: cria/usa sozinha o evento da campanha e deixa a vitrine, os botões e as travas de lote e Pix ligados nele.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_salvar(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_id uuid := NULLIF(p->>'id', '')::uuid; r public.campanha_tamanho_rotinas%ROWTYPE;
  v_nome text := btrim(COALESCE(p->>'nome', '')); v_sizes text[]; v_num uuid := NULLIF(p->>'whatsapp_number_id', '')::uuid;
  v_tpl text := btrim(COALESCE(p->>'template_name', '')); v_comps jsonb := COALESCE(p->'template_components', '[]'::jsonb);
  v_vars jsonb := COALESCE(p->'variables_config', '{}'::jsonb); v_dias integer[]; v_int integer := COALESCE((p->>'intervalo_dias')::integer, 7);
  v_hora integer := COALESCE((p->>'hora')::integer, 10); v_min integer := COALESCE((p->>'minuto')::integer, 0);
  v_max integer := COALESCE((p->>'max_clientes')::integer, 200); v_acumula text := COALESCE(NULLIF(p->>'acumula', ''), 'ate_10');
  v_controle boolean := COALESCE((p->>'controle')::boolean, false);
  v_event uuid; v_slug text; v_btns jsonb; v_b jsonb; v_i integer := 0; v_dyn boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  IF v_nome = '' OR length(v_nome) > 60 THEN RAISE EXCEPTION 'Dê um nome para a campanha (até 60 letras).'; END IF;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_sizes FROM jsonb_array_elements_text(COALESCE(p->'tamanhos', '[]'::jsonb)) x WHERE x ~ '^[0-9]{2}$';
  IF v_sizes IS NULL OR array_length(v_sizes, 1) > 20 THEN RAISE EXCEPTION 'Marque pelo menos um número.'; END IF;
  IF v_num IS NULL OR NOT EXISTS (SELECT 1 FROM public.whatsapp_numbers w WHERE w.id = v_num AND w.provider = 'meta' AND COALESCE(w.is_active, true)) THEN
    RAISE EXCEPTION 'Escolha um WhatsApp oficial ativo.';
  END IF;
  IF v_tpl = '' OR jsonb_typeof(v_comps) <> 'array' OR jsonb_typeof(v_vars) <> 'object' THEN RAISE EXCEPTION 'Escolha a mensagem aprovada.'; END IF;
  SELECT array_agg(DISTINCT x::integer ORDER BY x::integer) INTO v_dias FROM jsonb_array_elements_text(COALESCE(p->'dias_semana', '[]'::jsonb)) x WHERE x ~ '^[0-6]$';
  IF v_dias IS NULL THEN RAISE EXCEPTION 'Marque pelo menos um dia da semana.'; END IF;
  IF v_int NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'O intervalo fica entre 1 e 90 dias.'; END IF;
  IF v_hora NOT BETWEEN 8 AND 19 OR v_min NOT BETWEEN 0 AND 59 THEN RAISE EXCEPTION 'O horário fica entre 8h e 19h59.'; END IF;
  IF v_max NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'O máximo de clientes por envio fica entre 1 e 5000.'; END IF;
  IF v_acumula NOT IN ('ate_10', 'nao') THEN RAISE EXCEPTION 'Opção de descontos inválida.'; END IF;

  IF v_id IS NOT NULL THEN
    SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = v_id FOR UPDATE;
    IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
    v_event := r.event_id;
    SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = v_event;
  END IF;
  IF v_event IS NULL THEN
    LOOP
      v_slug := 'ofertas-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.events e WHERE e.self_service_slug = v_slug);
    END LOOP;
    -- Data antiga de propósito: telas que seguem "o evento mais novo" (overlay da live) não podem pegar a campanha.
    INSERT INTO public.events (name, operation_mode, self_service_slug, whatsapp_number_id, public_catalog_enabled, live_followup_enabled,
                               catalog_enabled, catalog_auto_invite, created_at)
    VALUES ('Campanha por tamanho — ' || v_nome, 'whatsapp_autoatendimento', v_slug, v_num, true, false, false, false, timestamptz '2020-01-01 12:00+00')
    RETURNING id INTO v_event;
  END IF;
  IF v_slug IS NULL THEN RAISE EXCEPTION 'O evento da campanha está sem endereço da vitrine.'; END IF;

  -- O sistema preenche sozinho o endereço da vitrine (o número de cada cliente é resolvido pelo código de rastreio).
  v_vars := replace(v_vars::text, '{{link_vitrine}}', 'https://checkout.bananacalcados.com.br/pedido/' || v_slug || '/vitrine')::jsonb;
  SELECT c->'buttons' INTO v_btns FROM jsonb_array_elements(v_comps) c WHERE upper(c->>'type') = 'BUTTONS' LIMIT 1;
  FOR v_b IN SELECT x FROM jsonb_array_elements(COALESCE(v_btns, '[]'::jsonb)) x LOOP
    IF upper(v_b->>'type') = 'URL' AND position('{{' IN COALESCE(v_b->>'url', '')) > 0 THEN
      IF v_b->>'url' ~ 'checkout\.bananacalcados\.com\.br/pedido/\{\{1\}\}$' THEN
        v_vars := v_vars || jsonb_build_object('button_url_' || v_i, jsonb_build_object('mode', '__static__', 'staticValue', v_slug || '/vitrine'));
      END IF;
      v_i := v_i + 1;
    END IF;
  END LOOP;
  SELECT EXISTS (SELECT 1 FROM jsonb_each(v_vars) kv WHERE COALESCE(kv.value->>'mode', '__static__') NOT IN ('__static__', '__external__')) INTO v_dyn;

  UPDATE public.events SET
    name = 'Campanha por tamanho — ' || v_nome, whatsapp_number_id = v_num, public_catalog_enabled = true,
    size_offer_enabled = true, size_offer_buttons_enabled = true, size_offer_pix_rule_enabled = true,
    size_offer_cancel_pix_enabled = true, size_offer_charge_check_enabled = true,
    size_offer_control_pct = CASE WHEN v_controle THEN 10 ELSE 0 END, size_offer_stack_mode = v_acumula
  WHERE id = v_event;

  IF v_id IS NULL THEN
    INSERT INTO public.campanha_tamanho_rotinas (nome, event_id, tamanhos, whatsapp_number_id, template_name, template_language, template_category,
      template_components, variables_config, has_dynamic_vars, header_media_url, intervalo_dias, hora, minuto, dias_semana, max_clientes, acumula, controle, created_by)
    VALUES (v_nome, v_event, v_sizes, v_num, v_tpl, COALESCE(NULLIF(p->>'template_language', ''), 'pt_BR'), NULLIF(p->>'template_category', ''),
      v_comps, v_vars, v_dyn, NULLIF(p->>'header_media_url', ''), v_int, v_hora, v_min, v_dias, v_max, v_acumula, v_controle, auth.uid())
    RETURNING * INTO r;
  ELSE
    UPDATE public.campanha_tamanho_rotinas SET nome = v_nome, tamanhos = v_sizes, whatsapp_number_id = v_num, template_name = v_tpl,
      template_language = COALESCE(NULLIF(p->>'template_language', ''), 'pt_BR'), template_category = NULLIF(p->>'template_category', ''),
      template_components = v_comps, variables_config = v_vars, has_dynamic_vars = v_dyn, header_media_url = NULLIF(p->>'header_media_url', ''),
      intervalo_dias = v_int, hora = v_hora, minuto = v_min, dias_semana = v_dias, max_clientes = v_max, acumula = v_acumula, controle = v_controle,
      proxima_data = CASE WHEN ativa AND proxima_data IS NOT NULL THEN public.campanha_tamanho_proxima_data(proxima_data, v_dias) ELSE proxima_data END,
      updated_at = now()
    WHERE id = v_id RETURNING * INTO r;
  END IF;
  RETURN to_jsonb(r) || jsonb_build_object('slug', v_slug);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_salvar(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_salvar(jsonb) TO authenticated, service_role;

-- Ligar/desligar. Desligar cancela o envio do dia que ainda não saiu.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_ligar(p_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; v_from date; x record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  IF COALESCE(p_on, false) THEN
    v_from := CASE WHEN EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date = v_today) THEN v_today + 1 ELSE v_today END;
    IF r.ultima_execucao_em IS NOT NULL THEN
      v_from := GREATEST(v_from, (r.ultima_execucao_em AT TIME ZONE 'America/Sao_Paulo')::date + r.intervalo_dias);
    END IF;
    UPDATE public.campanha_tamanho_rotinas SET ativa = true, proxima_data = public.campanha_tamanho_proxima_data(v_from, r.dias_semana), updated_at = now()
     WHERE id = p_id RETURNING * INTO r;
  ELSE
    UPDATE public.campanha_tamanho_rotinas SET ativa = false, proxima_data = NULL, updated_at = now() WHERE id = p_id RETURNING * INTO r;
    FOR x IN SELECT e.dispatch_id FROM public.campanha_tamanho_execucoes e JOIN public.dispatch_history d ON d.id = e.dispatch_id
              WHERE e.rotina_id = p_id AND d.status = 'scheduled' LOOP
      UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = x.dispatch_id AND status = 'scheduled';
      PERFORM public.campanha_tamanho_limpar_envio(x.dispatch_id, 'rotina_desligada');
    END LOOP;
  END IF;
  RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_ligar(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_ligar(uuid, boolean) TO authenticated, service_role;

-- Campanhas com a próxima execução e o histórico com o funil (enviadas, cliques, pedidos, pagos, valor).
CREATE OR REPLACE FUNCTION public.campanha_tamanho_painel()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object(
      'slug', ev.self_service_slug,
      'proxima_execucao', CASE WHEN r.ativa AND r.proxima_data IS NOT NULL THEN (r.proxima_data + make_time(r.hora, r.minuto, 0)) AT TIME ZONE 'America/Sao_Paulo' END,
      'historico', COALESCE((
        SELECT jsonb_agg(h ORDER BY (h->>'dia') DESC) FROM (
          SELECT jsonb_build_object('dia', x.dia, 'status', CASE WHEN d.status IN ('completed', 'failed') THEN d.status ELSE x.status END, 'motivo', x.motivo,
            'publico', x.publico, 'controle', x.controle, 'adiamentos', x.adiamentos, 'saida', d.scheduled_at,
            'enviadas', COALESCE(d.sent_count, 0), 'falhas', COALESCE(d.failed_count, 0),
            'cliques', (SELECT count(DISTINCT c.recipient_id) FROM public.dispatch_link_clicks c WHERE c.dispatch_id = x.dispatch_id),
            'pedidos', COALESCE(o.pedidos, 0), 'pagos', COALESCE(o.pagos, 0), 'valor', COALESCE(o.valor, 0)) AS h
          FROM public.campanha_tamanho_execucoes x
          LEFT JOIN public.dispatch_history d ON d.id = x.dispatch_id
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE oo.stage IS DISTINCT FROM 'cancelled') AS pedidos,
                   count(*) FILTER (WHERE oo.is_paid OR COALESCE(oo.paid_externally, false)) AS pagos,
                   round(sum(public.bc_order_total(oo.products, oo.discount_type, oo.discount_value)) FILTER (WHERE oo.is_paid OR COALESCE(oo.paid_externally, false)), 2) AS valor
              FROM public.orders oo WHERE oo.dispatch_id = x.dispatch_id AND x.dispatch_id IS NOT NULL) o ON true
          WHERE x.rotina_id = r.id ORDER BY x.dia DESC LIMIT 12) q), '[]'::jsonb)) ORDER BY r.created_at DESC)
    FROM (SELECT * FROM public.campanha_tamanho_rotinas ORDER BY created_at DESC LIMIT 50) r
    LEFT JOIN public.events ev ON ev.id = r.event_id), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_painel() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_painel() TO authenticated, service_role;

-- Teste individual: só o telefone digitado, fora da medição e da cota (reaproveita o modo teste que já existia).
CREATE OR REPLACE FUNCTION public.campanha_tamanho_teste(p_id uuid, p_phone text, p_size text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_slug text; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Salve a campanha antes de testar.'; END IF;
  SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = r.event_id;
  v_res := public.campanha_oferta_publico_montar('teste-' || r.event_id::text || '-' || to_char(now(), 'YYYY-MM-DD'), r.event_id, p_size, NULL, NULL, 1, p_phone);
  RETURN v_res || jsonb_build_object('slug', v_slug,
    'link', 'https://checkout.bananacalcados.com.br/pedido/' || v_slug || '/vitrine?n=' || p_size || '&t=' || (v_res->>'token'));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_teste(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_teste(uuid, text, text) TO authenticated, service_role;
