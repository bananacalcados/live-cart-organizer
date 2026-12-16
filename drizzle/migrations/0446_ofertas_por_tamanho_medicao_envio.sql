CREATE OR REPLACE FUNCTION public.campanha_oferta_resultado(p_campanha text, p_days integer DEFAULT 7) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_days integer := LEAST(GREATEST(COALESCE(p_days, 7), 1), 60); v_grupos jsonb; v_vitrine jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT COALESCE(jsonb_object_agg(g.grupo, jsonb_build_object(
           'clientes', g.clientes, 'receberam',g.receberam,'compraram', g.compraram, 'compraram_receberam',g.compraram_receberam,'receita', g.receita,
           'taxa_pct', CASE WHEN g.clientes > 0 THEN round(g.compraram::numeric * 100 / g.clientes, 2) ELSE 0 END)), '{}'::jsonb)
    INTO v_grupos
    FROM (
      SELECT m.grupo, count(*) AS clientes, count(*) FILTER(WHERE received.yes) AS receberam,
        count(*) FILTER(WHERE received.yes AND b.n>0) AS compraram_receberam,
        count(*) FILTER (WHERE b.n > 0) AS compraram, COALESCE(round(sum(b.total), 2), 0) AS receita
      FROM public.campanha_oferta_publico m
      LEFT JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM public.dispatch_recipients_all dr
        WHERE dr.dispatch_id=m.dispatch_id AND dr.phone=m.phone AND dr.status IN ('sent','delivered','read')) AS yes) received ON true
      LEFT JOIN LATERAL (
        SELECT count(*) AS n, sum(s.total) AS total FROM public.pos_sales s
        WHERE s.phone_suffix8 = right(m.phone_key, 8)
          AND COALESCE(s.status_cancelamento::text, 'ativo') = 'ativo' AND s.status IN ('paid', 'completed')
          AND COALESCE(s.sale_type, '') <> 'exchange'
          AND s.created_at >= m.created_at AND s.created_at < m.created_at + make_interval(days => v_days)
      ) b ON true
      WHERE m.campanha = p_campanha AND NOT m.is_test
      GROUP BY m.grupo
    ) g;
  SELECT jsonb_build_object(
           'pedidos', count(DISTINCT o.id) FILTER (WHERE o.stage IS DISTINCT FROM 'cancelled'),
           'pagos', count(DISTINCT o.id) FILTER (WHERE o.is_paid),
           'pares_pagos', COALESCE(sum(i.quantity) FILTER (WHERE o.is_paid AND i.removed_at IS NULL), 0),
           'receita_itens_oferta', COALESCE(round(sum(i.quantity * i.unit_price) FILTER (WHERE o.is_paid AND i.removed_at IS NULL), 2), 0))
    INTO v_vitrine
    FROM public.campanha_oferta_pedido_itens i JOIN public.orders o ON o.id = i.order_id
   WHERE i.event_id IN (SELECT DISTINCT m.event_id FROM public.campanha_oferta_publico m WHERE m.campanha = p_campanha)
     AND i.created_at >= (SELECT min(m.created_at) FROM public.campanha_oferta_publico m WHERE m.campanha = p_campanha)
     AND i.created_at < (SELECT min(m.created_at)+make_interval(days=>v_days) FROM public.campanha_oferta_publico m WHERE m.campanha=p_campanha)
     AND COALESCE(o.attribution->>'size_offer_test', '') <> 'true';
  RETURN jsonb_build_object('campanha', p_campanha, 'dias', v_days, 'grupos', v_grupos, 'vitrine', v_vitrine);
END $fn$;
