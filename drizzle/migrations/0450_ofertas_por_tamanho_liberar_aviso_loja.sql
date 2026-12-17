CREATE OR REPLACE FUNCTION public.campanha_oferta_hold_liberar(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_hold jsonb; v_event uuid; v_pickup uuid; v_check boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT o.size_offer_hold, o.event_id, o.pickup_store_id INTO v_hold, v_event, v_pickup FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_hold IS NULL THEN RAISE EXCEPTION 'Pedido sem marca de lote esgotado.'; END IF;
  -- Mesma ordem do roteamento para a Expedição: loja da retirada, senão loja padrão do evento.
  v_check := v_pickup IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = v_event AND e.default_store_id IS NOT NULL);
  IF NOT (v_hold ? 'liberado_em') THEN
    v_hold := v_hold || jsonb_build_object('liberado_em', now(), 'liberado_por', auth.uid());
    UPDATE public.orders SET size_offer_hold = v_hold, payment_review_required = false WHERE id = p_order_id;
  END IF;
  RETURN v_hold || jsonb_build_object('conferir_estoque', v_check);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_hold_liberar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_hold_liberar(uuid) TO authenticated, service_role;