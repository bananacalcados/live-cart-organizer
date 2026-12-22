-- Valor REALMENTE pago por item devolvido de uma troca/devolução (decisão do dono, 22/12/2026):
-- o crédito/voucher/estorno usa o que a cliente pagou pelo produto, não o preço cheio.
-- O desconto da venda é rateado uma única vez: só quando o item do registro ainda guarda o
-- preço cheio da venda (registros que já nasceram com o valor líquido ficam como estão).
-- Frete não entra. Venda que é reposição de outra troca não tem "desconto" de promoção.
CREATE OR REPLACE FUNCTION public.exchange_returned_paid_items(p_troca_ids uuid[])
RETURNS TABLE(troca_id uuid, item_id uuid, valor_cheio numeric, valor_pago numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public'
AS $$
  WITH s AS (
    SELECT t.id AS troca_id, o.id AS sale_id,
      CASE WHEN COALESCE(o.discount, 0) > 0
             AND COALESCE(o.external_source, '') <> 'troca'
             AND COALESCE(o.sale_type, '') <> 'exchange'
             AND COALESCE(o.payment_details->>'exchange_replacement', '') <> 'true'
           THEN o.discount ELSE 0 END AS disc,
      (SELECT COALESCE(sum(si.unit_price * si.quantity), 0) FROM public.pos_sale_items si WHERE si.sale_id = o.id) AS bruto
    FROM public.trocas_devolucoes t
    JOIN public.pos_sales o ON o.id = t.pedido_original_id
    WHERE t.id = ANY (p_troca_ids[1:50])
  )
  SELECT i.troca_devolucao_id, i.id, COALESCE(i.valor_unitario, 0),
    CASE WHEN s.disc > 0 AND s.bruto > 0
           AND EXISTS (SELECT 1 FROM public.pos_sale_items si
                        WHERE si.sale_id = s.sale_id AND abs(si.unit_price - COALESCE(i.valor_unitario, 0)) < 0.01)
         THEN round(COALESCE(i.valor_unitario, 0) * (1 - LEAST(1, s.disc / s.bruto)), 2)
         ELSE COALESCE(i.valor_unitario, 0) END
  FROM public.trocas_devolucoes_itens i
  LEFT JOIN s ON s.troca_id = i.troca_devolucao_id
  WHERE i.troca_devolucao_id = ANY (p_troca_ids[1:50]) AND i.direcao::text = 'devolvido';
$$;
REVOKE ALL ON FUNCTION public.exchange_returned_paid_items(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_returned_paid_items(uuid[]) TO authenticated, service_role;
