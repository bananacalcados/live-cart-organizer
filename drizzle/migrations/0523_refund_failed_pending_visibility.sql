CREATE OR REPLACE VIEW public.refund_pending_actions WITH (security_invoker=true) AS
SELECT r.* FROM public.gateway_refunds r
WHERE r.status = 'aguardando_aprovacao' OR (r.status='falhou' AND NOT EXISTS (
 SELECT 1 FROM public.gateway_refunds n WHERE n.source=r.source AND n.source_id=r.source_id
 AND (n.created_at,n.id)>(r.created_at,r.id)
 AND n.status IN ('aguardando_aprovacao','processando','verificar','concluido','concluido_manual','falhou')
));
REVOKE ALL ON public.refund_pending_actions FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.refund_pending_actions TO service_role;
CREATE OR REPLACE FUNCTION public.refund_financial_totals(p_from timestamptz DEFAULT NULL,p_to timestamptz DEFAULT NULL,p_source text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
WITH pending_rows AS (SELECT amount FROM public.refund_pending_actions),
open_rows AS (SELECT amount FROM pending_rows UNION ALL SELECT amount FROM public.gateway_refunds WHERE status IN ('processando','verificar')),
completed AS (SELECT r.amount FROM public.gateway_refunds r WHERE r.status IN ('concluido','concluido_manual') AND (p_source IS NULL OR r.source=p_source) AND (p_from IS NULL OR coalesce(r.completed_at,r.approved_at,r.created_at)>=p_from) AND (p_to IS NULL OR coalesce(r.completed_at,r.approved_at,r.created_at)<=p_to))
SELECT jsonb_build_object('pending_amount',coalesce((SELECT sum(amount) FROM pending_rows),0),'pending_count',(SELECT count(*) FROM pending_rows),'open_amount',coalesce((SELECT sum(amount) FROM open_rows),0),'open_count',(SELECT count(*) FROM open_rows),'completed_amount',coalesce((SELECT sum(amount) FROM completed),0),'completed_count',(SELECT count(*) FROM completed));
$$;
REVOKE ALL ON FUNCTION public.refund_financial_totals(timestamptz,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.refund_financial_totals(timestamptz,timestamptz,text) TO service_role;