-- Trocas/Devoluções: avisar quando a reversa já chegou na loja (18/12/2026).
-- Só leitura: nada aqui muda status de troca, estoque, reposição ou estorno. A finalização continua manual.

-- Reversas que a rotina diária precisa consultar: ligadas a troca/devolução aberta, ainda não entregues
-- e sem consulta nas últimas 20 horas. As nunca consultadas vêm primeiro.
CREATE OR REPLACE FUNCTION public.reverse_tracking_due(p_limit integer DEFAULT 40)
 RETURNS TABLE(codigo text, last_checked timestamptz)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
  SELECT r.codigo_objeto, CASE WHEN bool_or(r.tracking_checked_at IS NULL) THEN NULL ELSE min(r.tracking_checked_at) END
    FROM public.correios_reverse_shipments r
   WHERE r.codigo_objeto ~ '^[A-Z]{2}[0-9]{9}[A-Z]{2}$'
     AND r.status <> ALL (ARRAY['cancelada','erro'])
     AND r.tracking_status IS DISTINCT FROM 'entregue'
     AND (r.tracking_checked_at IS NULL OR r.tracking_checked_at < now() - interval '20 hours')
     AND EXISTS (SELECT 1 FROM public.trocas_devolucoes t
                  WHERE t.status IN ('iniciada','aguardando_retorno')
                    AND upper(btrim(t.codigo_postagem_reversa)) = r.codigo_objeto)
   GROUP BY r.codigo_objeto
   ORDER BY 2 ASC NULLS FIRST, 1
   LIMIT least(greatest(coalesce(p_limit, 40), 1), 200);
$function$;
REVOKE ALL ON FUNCTION public.reverse_tracking_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_tracking_due(integer) TO service_role;

-- Situação da reversa das trocas/devoluções pedidas (por troca ou pela venda de reposição), numa leitura só.
CREATE OR REPLACE FUNCTION public.exchange_reverse_states(p_td_ids uuid[] DEFAULT NULL, p_replacement_sale_ids uuid[] DEFAULT NULL)
 RETURNS TABLE(td_id uuid, pedido_novo_id uuid, pedido_original_id uuid, codigo_devolucao text, tipo text, status text, modo_expedicao text,
               reverse_code text, tracked boolean, label_at timestamptz, tracking_status text, tracking_posted_at timestamptz, tracking_delivered_at timestamptz, tracking_checked_at timestamptz)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT public.is_team_member((SELECT auth.uid())) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
  IF coalesce(array_length(p_td_ids, 1), 0) > 200 OR coalesce(array_length(p_replacement_sale_ids, 1), 0) > 200 THEN RAISE EXCEPTION 'Máximo de 200 por consulta'; END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT t.id FROM public.trocas_devolucoes t WHERE t.id = ANY(coalesce(p_td_ids, ARRAY[]::uuid[]))
    UNION
    SELECT t.id FROM public.trocas_devolucoes t WHERE t.pedido_novo_id = ANY(coalesce(p_replacement_sale_ids, ARRAY[]::uuid[]))
  )
  SELECT t.id, t.pedido_novo_id, t.pedido_original_id, t.codigo_devolucao, t.tipo::text, t.status::text, t.modo_expedicao::text,
         nullif(btrim(coalesce(t.codigo_postagem_reversa, '')), ''), r.id IS NOT NULL, coalesce(r.sent_at, r.created_at),
         r.tracking_status, r.tracking_posted_at, r.tracking_delivered_at, r.tracking_checked_at
    FROM picked p JOIN public.trocas_devolucoes t ON t.id = p.id
    LEFT JOIN LATERAL (SELECT x.* FROM public.correios_reverse_shipments x
                        WHERE x.codigo_objeto = upper(btrim(t.codigo_postagem_reversa))
                        ORDER BY (x.status = ANY (ARRAY['cancelada','erro'])), x.created_at DESC LIMIT 1) r ON true
   LIMIT 400;
END $function$;
REVOKE ALL ON FUNCTION public.exchange_reverse_states(uuid[], uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_reverse_states(uuid[], uuid[]) TO authenticated, service_role;

-- Fila "Chegaram e não foram finalizadas": reversa entregue e troca/devolução ainda aberta, da mais antiga para a mais nova.
CREATE OR REPLACE FUNCTION public.exchange_arrived_queue(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(td_id uuid, codigo_devolucao text, tipo text, status text, sale_id uuid, replacement_sale_id uuid, customer_name text,
               reverse_code text, delivered_at timestamptz, returned jsonb, has_replacement boolean, refund_state text, total bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT public.is_team_member((SELECT auth.uid())) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
  RETURN QUERY
  WITH arrived AS (
    SELECT t.id, t.codigo_devolucao, t.tipo::text AS tipo, t.status::text AS status, t.pedido_original_id, t.pedido_novo_id, t.voucher_id, t.gateway_refund_id,
           nullif(btrim(coalesce(t.codigo_postagem_reversa, '')), '') AS code, r.tracking_delivered_at AS delivered
      FROM public.trocas_devolucoes t
      JOIN LATERAL (SELECT x.tracking_status, x.tracking_delivered_at FROM public.correios_reverse_shipments x
                     WHERE x.codigo_objeto = upper(btrim(t.codigo_postagem_reversa))
                     ORDER BY (x.status = ANY (ARRAY['cancelada','erro'])), x.created_at DESC LIMIT 1) r ON r.tracking_status = 'entregue'
     WHERE t.status IN ('iniciada','aguardando_retorno')
  ), page AS (
    SELECT a.*, count(*) OVER () AS total FROM arrived a ORDER BY a.delivered ASC NULLS FIRST, a.id
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200) OFFSET greatest(coalesce(p_offset, 0), 0)
  )
  SELECT p.id, p.codigo_devolucao, p.tipo, p.status, p.pedido_original_id, p.pedido_novo_id, s.customer_name, p.code, p.delivered,
         coalesce((SELECT jsonb_agg(jsonb_build_object('nome', i.produto_nome, 'tamanho', i.tamanho, 'sku', i.sku, 'qtd', i.quantidade) ORDER BY i.created_at)
                     FROM public.trocas_devolucoes_itens i WHERE i.troca_devolucao_id = p.id AND i.direcao::text = 'devolvido'), '[]'::jsonb),
         p.pedido_novo_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.trocas_devolucoes_itens i WHERE i.troca_devolucao_id = p.id AND i.direcao::text = 'reposicao'),
         CASE
           WHEN p.tipo <> 'devolucao' THEN 'nao_se_aplica'
           WHEN p.voucher_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.vouchers v WHERE v.troca_devolucao_id = p.id) THEN 'vale'
           WHEN EXISTS (SELECT 1 FROM public.gateway_refunds g WHERE (g.id = p.gateway_refund_id OR (g.source = 'pos_sale' AND g.source_id = p.pedido_original_id)) AND g.status IN ('concluido','concluido_manual')) THEN 'estornado'
           WHEN EXISTS (SELECT 1 FROM public.gateway_refunds g WHERE (g.id = p.gateway_refund_id OR (g.source = 'pos_sale' AND g.source_id = p.pedido_original_id)) AND g.status IN ('aguardando_aprovacao','processando','verificar')) THEN 'em_andamento'
           ELSE 'falta' END,
         p.total
    FROM page p LEFT JOIN public.pos_sales s ON s.id = p.pedido_original_id
   ORDER BY p.delivered ASC NULLS FIRST, p.id;
END $function$;
REVOKE ALL ON FUNCTION public.exchange_arrived_queue(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_arrived_queue(integer, integer) TO authenticated, service_role;
