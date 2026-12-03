ALTER TABLE public.correios_reverse_shipments
 ADD COLUMN IF NOT EXISTS tracking_status text,
 ADD COLUMN IF NOT EXISTS tracking_posted_at timestamptz,
 ADD COLUMN IF NOT EXISTS tracking_delivered_at timestamptz,
 ADD COLUMN IF NOT EXISTS tracking_last_event text,
 ADD COLUMN IF NOT EXISTS tracking_checked_at timestamptz;
COMMENT ON COLUMN public.correios_reverse_shipments.tracking_status IS 'Cache do rastreio reverso (nao_postado|postado|em_transito|entregue), só exibição; nunca muda a troca.';

CREATE OR REPLACE FUNCTION public.chat_sale_exchanges(p_sale_ids uuid[])
RETURNS TABLE(id uuid, sale_id uuid, codigo text, tipo text, status text, created_at timestamptz, reverse_code text, valid_until date,
  tracking_status text, tracking_posted_at timestamptz, tracking_delivered_at timestamptz, tracking_last_event text, tracking_checked_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF coalesce(array_length(p_sale_ids,1),0)>100 THEN RAISE EXCEPTION 'Máximo de 100 pedidos'; END IF;
 RETURN QUERY
 SELECT t.id, t.pedido_original_id, t.codigo_devolucao, t.tipo::text, t.status::text, t.created_at, t.codigo_postagem_reversa,
  r.valid_until::date, r.tracking_status, r.tracking_posted_at, r.tracking_delivered_at, r.tracking_last_event, r.tracking_checked_at
 FROM public.trocas_devolucoes t
 LEFT JOIN LATERAL (SELECT x.* FROM public.correios_reverse_shipments x WHERE x.codigo_objeto=t.codigo_postagem_reversa ORDER BY x.created_at DESC LIMIT 1) r ON true
 WHERE t.pedido_original_id = ANY(p_sale_ids)
 ORDER BY t.created_at DESC LIMIT 200;
END $$;
REVOKE ALL ON FUNCTION public.chat_sale_exchanges(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_sale_exchanges(uuid[]) TO authenticated, service_role;