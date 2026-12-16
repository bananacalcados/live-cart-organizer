-- LEITURA FINAL das campanhas por tamanho — UMA execução, somente leitura.
-- Rodar só depois do fechamento da loja, sem live e sem disparo em andamento (leva ~25 s).
-- O resultado (uma linha, coluna j) é salvo em arquivo e entregue ao gerador:
--   python3 docs/campanhas/gerar_relatorio_final.py <arquivo_do_resultado>
-- que escreve OFERTA-POR-TAMANHO-FINAL.md e SEM-FOTO-FINAL.md. Não altera nada no sistema.
SELECT json_build_object(
  'colunas', 'product_id,store_id,parent_sku,sku,produto,cor,tamanho,loja,genero,saldo_atual,preco_cheio,custo,tem_foto,tamanho_status,inicio_periodo_parado,dias_parado,data_estimada,lote_criado_em,pares_lote,pares_lote_vendidos,pares_restantes_lote,faixa_lote_pct,lote_motivo_exclusao,vendas_30d,vendas_60d,vendas_90d,primeira_evidencia_em,periodo_giro_dias,periodo_giro_parcial,venda_media_diaria,cobertura_dias,entradas_reposicao_30d,entradas_balanco_30d,saldo_antigo,pares_excesso,regra_candidata,regra_aplicada,pares_em_oferta,desconto_pct,preco_com_desconto,desconto_efetivo_pct,motivo_exclusao,quantidade_ofertada_no_calculo,calculado_em,lote_origem,entradas_internas_30d',
  'linhas', (
    SELECT json_agg(json_build_array(product_id,store_id,parent_sku,sku,produto,cor,tamanho,loja,genero,saldo_atual,preco_cheio,custo,tem_foto,tamanho_status,inicio_periodo_parado,dias_parado,data_estimada,lote_criado_em,pares_lote,pares_lote_vendidos,pares_restantes_lote,faixa_lote_pct,lote_motivo_exclusao,vendas_30d,vendas_60d,vendas_90d,primeira_evidencia_em,periodo_giro_dias,periodo_giro_parcial,venda_media_diaria,cobertura_dias,entradas_reposicao_30d,entradas_balanco_30d,saldo_antigo,pares_excesso,regra_candidata,regra_aplicada,pares_em_oferta,desconto_pct,preco_com_desconto,desconto_efetivo_pct,motivo_exclusao,quantidade_ofertada_no_calculo,calculado_em,lote_origem,entradas_internas_30d))
    FROM public.campanha_oferta_tamanho()
  ),
  -- Entradas dos últimos 30 dias, no mesmo agrupamento que a função usa (para conferência do Matthews).
  'movimentos', (
    SELECT json_agg(json_build_array(grupo, tipo, motivo, n, pares) ORDER BY grupo, pares DESC)
    FROM (
      SELECT
        CASE
          WHEN COALESCE(a.movement_type, '') IN ('devolucao', 'troca')
            OR COALESCE(a.sale_event, '') IN ('cancel', 'return')
            OR COALESCE(a.reason, '') = 'sale_cancelled'
            OR COALESCE(a.reason, '') ILIKE 'Devolução%'
            OR COALESCE(a.reason, '') ILIKE 'Troca PDV%' THEN '4 retorno de venda (não conta)'
          WHEN COALESCE(a.movement_type, '') = 'balanco'
            OR (a.movement_type IS NULL AND COALESCE(a.reason, '') ILIKE 'Balanço%') THEN '3 balanço/contagem (não conta)'
          WHEN a.movement_type = 'transferencia' AND a.user_id IS NULL AND COALESCE(a.reason, '') !~ '^Transferência T-[0-9]'
            AND (COALESCE(a.reason, '') ILIKE '%Site/Live%' OR COALESCE(a.reason, '') ILIKE '%cadastro duplicado%') THEN '2b movimentação interna (não conta)'
          WHEN a.movement_type = 'transferencia' THEN '2 transferência recebida (conta)'
          WHEN a.movement_type = 'entrada' THEN '1 entrada de mercadoria (conta)'
          WHEN a.movement_type = 'ajuste' THEN '5 ajuste/estorno (conta, lado cauteloso)'
          ELSE '6 sem classificação (conta, lado cauteloso)'
        END AS grupo,
        COALESCE(a.movement_type, '(vazio)') AS tipo,
        left(regexp_replace(COALESCE(a.reason, '(sem motivo)'), '[0-9]+', '#', 'g'), 60) AS motivo,
        count(*) AS n,
        sum(a.quantity) AS pares
      FROM public.pos_stock_adjustments a
      WHERE a.direction = 'in'
        AND a.created_at > now() - interval '30 days'
      GROUP BY 1, 2, 3
    ) m
  ),
  'lido_em', now(),
  'segundos', round(extract(epoch FROM clock_timestamp() - now())::numeric, 1)
)::text AS j;
