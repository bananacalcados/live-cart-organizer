-- Ofertas por tamanho — parte de pagamento (ok do Matthews em 16/12/2026).
-- Tudo atrás de chave própria por evento, desligada por padrão, e só para pedido com item de oferta
-- (marca em campanha_oferta_pedido_itens). Pedido sem item de oferta não muda de valor nem de fluxo.

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS size_offer_pix_rule_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS size_offer_cancel_pix_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS size_offer_charge_check_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.events.size_offer_price_mode IS
  'Decisão do dono (16/12/2026): o carrinho SEMPRE acompanha a oferta do dia. Opção preco_visto fica só no banco, sem tela.';

-- "Pago após lote esgotado": o dinheiro entrou, mas o pedido não segue como venda normal até a equipe resolver.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS size_offer_hold jsonb;

-- Registro de cada tentativa de cancelar no provedor o Pix pendente de um carrinho que perdeu o lote.
CREATE TABLE IF NOT EXISTS public.campanha_oferta_pix_cancelamentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  payment_id text NOT NULL,
  trigger_order_id uuid,
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente','processando','cancelado','pago','nao_cancelavel','falhou')),
  provider_status text,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  UNIQUE (order_id, payment_id)
);
CREATE INDEX IF NOT EXISTS campanha_oferta_pix_cancel_fila_idx
  ON public.campanha_oferta_pix_cancelamentos (created_at) WHERE status IN ('pendente','processando');
ALTER TABLE public.campanha_oferta_pix_cancelamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campanha_oferta_pix_cancelamentos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.campanha_oferta_pix_cancelamentos TO authenticated;
GRANT ALL ON public.campanha_oferta_pix_cancelamentos TO service_role;
CREATE POLICY "Equipe lê cancelamentos de Pix da oferta" ON public.campanha_oferta_pix_cancelamentos
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

-- (a) Contexto da regra do Pix por item: a chave do evento e o custo dos itens de oferta (no máximo 100).
CREATE OR REPLACE FUNCTION public.campanha_oferta_pix_contexto(p_event_id uuid, p_product_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_on boolean;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT (e.size_offer_enabled AND e.size_offer_pix_rule_enabled) INTO v_on FROM public.events e WHERE e.id = p_event_id;
  IF NOT COALESCE(v_on, false) THEN RETURN jsonb_build_object('enabled', false); END IF;
  RETURN jsonb_build_object('enabled', true, 'costs', COALESCE((
    SELECT jsonb_object_agg(p.id::text, p.cost_price) FROM public.pos_products p
    WHERE p.id = ANY ((COALESCE(p_product_ids, '{}'::uuid[]))[1:100]) AND p.cost_price > 0), '{}'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_pix_contexto(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_pix_contexto(uuid, uuid[]) TO authenticated, service_role;

-- (c) Conferência do lote na hora de gerar Pix/cartão. Sem item de oferta ou sem a chave: responde ok e não mexe em nada.
CREATE OR REPLACE FUNCTION public.campanha_oferta_cobranca_check(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o record; v_sync jsonb;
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
  RETURN jsonb_build_object('ok', true, 'offer', true, 'checked', true);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_cobranca_check(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cobranca_check(uuid) TO service_role;

-- (b) Pagamento que chega depois do lote esgotado: marca o pedido antes de qualquer efeito de venda.
-- Só lê o livro-caixa da oferta pelo pedido; pedido normal sai na primeira linha. Nunca bloqueia o registro do pagamento.
CREATE OR REPLACE FUNCTION public.campanha_oferta_pago_apos_lote()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_left integer; v_items jsonb := '[]'::jsonb;
BEGIN
  IF NEW.size_offer_hold IS NOT NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = NEW.id) THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = NEW.event_id AND e.size_offer_enabled AND e.size_offer_cancel_pix_enabled) THEN RETURN NEW; END IF;
  -- Dois pagamentos do mesmo último par ao mesmo tempo: o segundo espera o primeiro terminar.
  FOR r IN SELECT i.product_id FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = NEW.id ORDER BY i.product_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('campanha_oferta_lote:' || r.product_id::text, 0));
  END LOOP;
  FOR r IN SELECT i.product_id, i.quantity, i.invalidated_at, i.removed_at, i.removed_reason
           FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = NEW.id ORDER BY i.product_id LOOP
    IF r.removed_at IS NULL THEN
      IF r.invalidated_at IS NOT NULL THEN
        v_items := v_items || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'motivo', 'lote_esgotado'));
      ELSE
        v_left := NULL;
        SELECT v.pares_restantes INTO v_left FROM public.campanha_vitrine_itens(NEW.event_id, NULL, 1, 0, ARRAY[r.product_id], true) v;
        IF v_left IS NOT NULL AND v_left < r.quantity THEN
          v_items := v_items || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'motivo', 'lote_esgotado', 'restavam', v_left));
        END IF;
      END IF;
    ELSIF r.removed_reason IN ('lote_esgotado', 'sem_estoque')
      AND jsonb_typeof(NEW.gateway_snapshot->'products') = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.gateway_snapshot->'products') g
                  WHERE g->'size_offer'->>'product_id' = r.product_id::text) THEN
      -- A cobrança paga ainda incluía o item que já saiu do carrinho.
      v_items := v_items || jsonb_build_array(jsonb_build_object('product_id', r.product_id, 'motivo', 'item_removido_cobrado'));
    END IF;
  END LOOP;
  IF jsonb_array_length(v_items) = 0 THEN RETURN NEW; END IF;
  NEW.size_offer_hold := jsonb_build_object('motivo', 'pago_apos_lote_esgotado', 'em', now(), 'itens', v_items,
    'pagamento', NEW.mercadopago_payment_id, 'valor_cobrado', NEW.gateway_amount);
  NEW.payment_review_required := true;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'oferta_pago_apos_lote: %', SQLERRM;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_pago_apos_lote() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_size_offer_hold ON public.orders;
CREATE TRIGGER trg_orders_size_offer_hold BEFORE UPDATE ON public.orders FOR EACH ROW
  WHEN ((NEW.is_paid OR COALESCE(NEW.paid_externally, false)) AND NOT (OLD.is_paid OR COALESCE(OLD.paid_externally, false)))
  EXECUTE FUNCTION public.campanha_oferta_pago_apos_lote();

-- Pedido marcado não baixa estoque sozinho (mesma função de sempre; só ganha a condição).
CREATE OR REPLACE TRIGGER trg_online_order_stock_movement AFTER INSERT OR UPDATE OF is_paid ON public.orders
  FOR EACH ROW WHEN (NEW.size_offer_hold IS NULL) EXECUTE FUNCTION public.apply_online_order_stock_movement();

-- Último par pago: além de invalidar os outros carrinhos (já existia), enfileira o cancelamento do Pix pendente deles.
CREATE OR REPLACE FUNCTION public.campanha_oferta_lote_esgotado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_cancel boolean; v_orders uuid[]; v_n integer := 0; v_secret text;
BEGIN
  SELECT e.size_offer_cancel_pix_enabled INTO v_cancel FROM public.events e WHERE e.id = NEW.event_id AND e.size_offer_enabled;
  IF NOT FOUND THEN RETURN NEW; END IF;
  -- Somente itens marcados desta compra, nunca percorre pedidos ou estoque inteiro.
  WITH upd AS (
    UPDATE public.campanha_oferta_pedido_itens target SET invalidated_at = now()
    WHERE target.product_id IN (
      SELECT src.product_id FROM public.campanha_oferta_pedido_itens src
      WHERE src.order_id = NEW.id AND src.removed_at IS NULL
        AND EXISTS (SELECT 1 FROM public.campanha_vitrine_itens(NEW.event_id, NULL, 1, 0, ARRAY[src.product_id], true) r WHERE r.pares_restantes <= 0)
    ) AND target.order_id <> NEW.id AND target.invalidated_at IS NULL AND target.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = target.order_id AND NOT o.is_paid AND NOT COALESCE(o.paid_externally, false) AND o.stage <> 'cancelled')
    RETURNING target.order_id
  ) SELECT array_agg(DISTINCT order_id) INTO v_orders FROM upd;

  IF COALESCE(v_cancel, false) AND v_orders IS NOT NULL THEN
    BEGIN
      INSERT INTO public.campanha_oferta_pix_cancelamentos (order_id, event_id, payment_id, trigger_order_id)
      SELECT o.id, o.event_id, o.mercadopago_payment_id::text, NEW.id FROM public.orders o
      WHERE o.id = ANY (v_orders) AND o.mercadopago_payment_id IS NOT NULL
        AND o.gateway_snapshot->>'method' = 'pix' AND o.gateway_snapshot->>'payment_id' = o.mercadopago_payment_id::text
        AND NOT o.is_paid AND NOT COALESCE(o.paid_externally, false)
      ON CONFLICT (order_id, payment_id) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      v_n := 0;
      RAISE WARNING 'oferta_cancelar_pix_fila: %', SQLERRM; -- o pagamento tardio cai na marca "pago após lote esgotado"
    END;
    IF v_n > 0 THEN
      BEGIN
        SELECT value INTO v_secret FROM public.internal_function_secrets WHERE key = 'cron_secret';
        PERFORM net.http_post(
          url := 'https://tqxhcyuxgqbzqwoidpie.supabase.co/functions/v1/campanha-oferta-cancelar-pix',
          headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', COALESCE(v_secret, '')),
          body := jsonb_build_object('source', 'lote_esgotado', 'order_id', NEW.id));
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'oferta_cancelar_pix_chamada: %', SQLERRM; -- a fila continua pendente e é varrida na próxima chamada
      END;
    END IF;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'oferta_lote_invalidacao: %', SQLERRM;
  RETURN NEW; -- registro de pagamento nunca é bloqueado pela vitrine
END $$;

-- Fila do cancelamento: reserva atômica, no máximo 3 tentativas por cobrança.
CREATE OR REPLACE FUNCTION public.campanha_oferta_pix_cancel_claim(p_limit integer DEFAULT 10)
RETURNS SETOF public.campanha_oferta_pix_cancelamentos LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE public.campanha_oferta_pix_cancelamentos c
     SET status = 'processando', attempts = c.attempts + 1, updated_at = now()
   WHERE c.id IN (
     SELECT x.id FROM public.campanha_oferta_pix_cancelamentos x
     WHERE (x.status = 'pendente' OR (x.status = 'processando' AND x.updated_at < now() - interval '5 minutes')) AND x.attempts < 3
     ORDER BY x.created_at, x.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 20) FOR UPDATE SKIP LOCKED)
  RETURNING c.*;
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_pix_cancel_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_pix_cancel_claim(integer) TO service_role;

-- Equipe (admin) libera para a Expedição um pedido "pago após lote esgotado" que decidiu atender.
CREATE OR REPLACE FUNCTION public.campanha_oferta_hold_liberar(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_hold jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT o.size_offer_hold INTO v_hold FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_hold IS NULL THEN RAISE EXCEPTION 'Pedido sem marca de lote esgotado.'; END IF;
  IF v_hold ? 'liberado_em' THEN RETURN v_hold; END IF;
  v_hold := v_hold || jsonb_build_object('liberado_em', now(), 'liberado_por', auth.uid());
  UPDATE public.orders SET size_offer_hold = v_hold, payment_review_required = false WHERE id = p_order_id;
  RETURN v_hold;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_hold_liberar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_hold_liberar(uuid) TO authenticated, service_role;
