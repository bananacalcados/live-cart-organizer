-- Ofertas por tamanho — ajustes da revisão na parte de pagamento (17/12/2026). Chaves seguem desligadas por padrão.
-- Pedido sem item de oferta não passa por nada daqui.

ALTER TABLE public.campanha_oferta_pix_cancelamentos
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS expected_reference text;
COMMENT ON COLUMN public.campanha_oferta_pix_cancelamentos.next_attempt_at IS 'Nova tentativa só depois desta hora (45 s, depois 90 s; no máximo 3 tentativas).';
COMMENT ON COLUMN public.campanha_oferta_pix_cancelamentos.expected_reference IS 'Referência que a cobrança tem no provedor. Vazio = o próprio pedido; parte de pagamento dividido = split:<id da parte>.';

-- Fila do cancelamento: reserva atômica, respeita a espera entre tentativas e encerra o que travou na última.
DROP FUNCTION IF EXISTS public.campanha_oferta_pix_cancel_claim(integer);
CREATE FUNCTION public.campanha_oferta_pix_cancel_claim(p_limit integer DEFAULT 10)
RETURNS SETOF public.campanha_oferta_pix_cancelamentos LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  -- Travou na 3ª tentativa (função caiu no meio): encerra como não cancelado e avisa a equipe.
  WITH dead AS (
    UPDATE public.campanha_oferta_pix_cancelamentos c
       SET status = 'falhou', done_at = now(), updated_at = now(),
           last_error = COALESCE(c.last_error, 'cancelador não respondeu')
     WHERE c.status IN ('pendente', 'processando') AND c.attempts >= 3 AND c.updated_at < now() - interval '5 minutes'
    RETURNING c.order_id)
  UPDATE public.orders o SET payment_review_required = true
    FROM dead d WHERE o.id = d.order_id AND NOT o.payment_review_required;

  RETURN QUERY
  UPDATE public.campanha_oferta_pix_cancelamentos c
     SET status = 'processando', attempts = c.attempts + 1, updated_at = now()
   WHERE c.id IN (
     SELECT x.id FROM public.campanha_oferta_pix_cancelamentos x
     WHERE ((x.status = 'pendente' AND x.next_attempt_at <= now())
            OR (x.status = 'processando' AND x.updated_at < now() - interval '5 minutes')) AND x.attempts < 3
     ORDER BY x.created_at, x.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 20) FOR UPDATE SKIP LOCKED)
  RETURNING c.*;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_pix_cancel_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_pix_cancel_claim(integer) TO service_role;

-- Último par pago: invalida os outros carrinhos (já existia) e enfileira o Pix pendente deles — agora também
-- as partes de pagamento dividido (Pix pendente é cancelado; parte já paga vira aviso para a equipe).
CREATE OR REPLACE FUNCTION public.campanha_oferta_lote_esgotado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_cancel boolean; v_orders uuid[]; v_n integer := 0; v_m integer := 0; v_secret text;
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
      INSERT INTO public.campanha_oferta_pix_cancelamentos (order_id, event_id, payment_id, trigger_order_id, expected_reference)
      SELECT o.id, o.event_id, s.gateway_tx_id, NEW.id, 'split:' || s.id::text
      FROM public.payment_splits s JOIN public.orders o ON o.id = s.order_id
      WHERE s.order_id = ANY (v_orders) AND s.gateway = 'mercadopago' AND s.gateway_tx_id IS NOT NULL
        AND s.status IN ('pending', 'approved')
        AND NOT o.is_paid AND NOT COALESCE(o.paid_externally, false)
      ON CONFLICT (order_id, payment_id) DO NOTHING;
      GET DIAGNOSTICS v_m = ROW_COUNT;
      v_n := v_n + v_m;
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
        RAISE WARNING 'oferta_cancelar_pix_chamada: %', SQLERRM; -- a fila continua pendente e aparece para a equipe
      END;
    END IF;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'oferta_lote_invalidacao: %', SQLERRM;
  RETURN NEW; -- registro de pagamento nunca é bloqueado pela vitrine
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_lote_esgotado() FROM PUBLIC, anon, authenticated;

-- Liberar para a Expedição: avisa quando o evento não cria venda na loja padrão (a equipe confere a baixa do par).
CREATE OR REPLACE FUNCTION public.campanha_oferta_hold_liberar(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_hold jsonb; v_event uuid; v_pickup uuid; v_check boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT o.size_offer_hold, o.event_id, o.pickup_store_id INTO v_hold, v_event, v_pickup FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_hold IS NULL THEN RAISE EXCEPTION 'Pedido sem marca de lote esgotado.'; END IF;
  v_check := v_pickup IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = v_event AND e.default_store_id IS NOT NULL AND e.channel::text IS DISTINCT FROM 'site');
  IF NOT (v_hold ? 'liberado_em') THEN
    v_hold := v_hold || jsonb_build_object('liberado_em', now(), 'liberado_por', auth.uid());
    UPDATE public.orders SET size_offer_hold = v_hold, payment_review_required = false WHERE id = p_order_id;
  END IF;
  RETURN v_hold || jsonb_build_object('conferir_estoque', v_check);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_hold_liberar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_hold_liberar(uuid) TO authenticated, service_role;