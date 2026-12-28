CREATE OR REPLACE FUNCTION public.expedition_refund_flags(p_sale_ids uuid[])
RETURNS TABLE(sale_id uuid, state text, amount numeric, full_refund boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF NOT (public.has_role(v_uid, 'admin'::public.app_role)
       OR public.has_module_access(v_uid, 'expedition')
       OR public.has_module_access(v_uid, 'pos')
       OR public.has_module_access(v_uid, 'estornos')) THEN
    RAISE EXCEPTION 'Sem permissão';
  END IF;
  IF coalesce(array_length(p_sale_ids, 1), 0) = 0 THEN RETURN; END IF;
  IF array_length(p_sale_ids, 1) > 200 THEN RAISE EXCEPTION 'Muitos pedidos de uma vez'; END IF;
  RETURN QUERY
  WITH r AS (
    SELECT s.id AS sid, s.total, g.id AS gid, g.status, g.amount AS amt, g.refund_type
    FROM public.pos_sales s
    JOIN public.gateway_refunds g ON g.source = 'pos_sale' AND g.source_id = s.id
    WHERE s.id = ANY(p_sale_ids)
    UNION ALL
    SELECT s.id, s.total, g.id, g.status, g.amount, g.refund_type
    FROM public.pos_sales s
    JOIN public.gateway_refunds g ON g.source = 'order' AND g.source_id = s.source_order_id
    WHERE s.id = ANY(p_sale_ids) AND s.source_order_id IS NOT NULL
  ), c AS (
    SELECT r.sid, r.total, r.amt, r.refund_type,
      CASE
        WHEN r.status IN ('aguardando_aprovacao', 'processando', 'verificar') THEN 'pendente'
        WHEN r.status = 'falhou' AND EXISTS (SELECT 1 FROM public.refund_pending_actions p WHERE p.id = r.gid) THEN 'falhou'
        WHEN r.status IN ('concluido', 'concluido_manual') THEN 'feito'
      END AS st
    FROM r
  ), a AS (
    SELECT c.sid, c.st, max(c.total) AS total, sum(c.amt) AS amt, bool_or(c.refund_type = 'integral') AS integral
    FROM c WHERE c.st IS NOT NULL GROUP BY c.sid, c.st
  )
  SELECT DISTINCT ON (a.sid) a.sid, a.st, a.amt,
         (a.integral OR a.amt >= coalesce(a.total, 0) - 0.01)
  FROM a
  ORDER BY a.sid, CASE a.st WHEN 'pendente' THEN 1 WHEN 'falhou' THEN 2 ELSE 3 END;
END $$;
REVOKE ALL ON FUNCTION public.expedition_refund_flags(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_refund_flags(uuid[]) TO authenticated, service_role;