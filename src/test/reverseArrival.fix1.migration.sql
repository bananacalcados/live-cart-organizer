-- Revisão do aviso de reversa entregue: a fila também mostra a troca com par já conferido e finalização pendente,
-- e as leituras por código da reversa passam a usar índice (rodam a cada carga da Expedição e do menu de Trocas).
CREATE INDEX IF NOT EXISTS correios_reverse_codigo_idx ON public.correios_reverse_shipments (codigo_objeto, created_at DESC) WHERE codigo_objeto IS NOT NULL;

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
     WHERE t.status IN ('iniciada','aguardando_retorno','recebido_conferencia')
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
