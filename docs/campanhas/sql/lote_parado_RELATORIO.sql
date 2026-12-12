-- Leitura do relatório sem tabela de apoio. O erro especial no final devolve o JSON
-- pela ferramenta de migração e desfaz a transação; nenhum dado é gravado.
DO $do$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_report jsonb;
BEGIN
  WITH
  a AS MATERIALIZED (SELECT * FROM public.campanha_lote_parado(false)),
  b AS MATERIALIZED (SELECT * FROM public.campanha_lote_parado(true)),
  excesso AS MATERIALIZED (SELECT * FROM public.campanha_excesso_cobertura()),
  x AS MATERIALIZED (
    SELECT a.*, e.vendas_30d, e.vendas_60d, e.vendas_90d, e.primeira_evidencia_em,
      e.periodo_giro_dias, e.periodo_giro_parcial, e.venda_media_diaria, e.venda_media_semanal,
      e.cobertura_dias, e.giro_status, e.entradas_90d, e.saldo_ha_90_dias, e.saldo_90d_reconstruido,
      e.cobertura_mediana_outros, e.excesso_60d, e.excesso_90d, e.excesso_120d
    FROM a JOIN excesso e USING (product_id, store_id)
  ),
  top40 AS (
    SELECT * FROM a WHERE pares_restantes_lote > 0
    ORDER BY pares_restantes_lote DESC, saldo_atual DESC, produto, cor, tamanho, loja
    LIMIT 40
  ),
  no_cost AS (
    SELECT * FROM a WHERE motivo_exclusao = 'sem_custo'
    ORDER BY pares_restantes_lote DESC, produto, cor, tamanho, loja
  ),
  case_a AS (
    SELECT * FROM a
    WHERE (produto ILIKE '%9060%' OR parent_sku ILIKE '%9060%')
      AND lower(COALESCE(cor, '')) LIKE '%bege%' AND btrim(tamanho) = '35'
  ),
  case_b AS (
    SELECT * FROM b
    WHERE (produto ILIKE '%9060%' OR parent_sku ILIKE '%9060%')
      AND lower(COALESCE(cor, '')) LIKE '%bege%' AND btrim(tamanho) = '35'
  ),
  top40_new_excess AS (
    SELECT * FROM x
    WHERE excesso_90d > 0 AND pares_restantes_lote <= 0
    ORDER BY excesso_90d DESC, saldo_atual DESC, produto, cor, tamanho, loja
    LIMIT 40
  ),
  case_9060_excess AS (
    SELECT * FROM x
    WHERE (produto ILIKE '%9060%' OR parent_sku ILIKE '%9060%')
      AND btrim(tamanho) = '35'
  ),
  excess_totals AS (
    SELECT v.alvo, x.genero,
      count(*) FILTER (WHERE v.excesso > 0) AS variations,
      COALESCE(sum(v.excesso) FILTER (WHERE v.excesso > 0), 0) AS pairs,
      round(COALESCE(sum(v.excesso * x.preco_atual) FILTER (WHERE v.excesso > 0), 0), 2) AS full_value,
      count(*) FILTER (WHERE v.excesso > 0 AND x.pares_restantes_lote > 0) AS overlap_variations,
      COALESCE(sum(v.excesso) FILTER (WHERE v.excesso > 0 AND x.pares_restantes_lote > 0), 0) AS overlap_pairs,
      count(*) FILTER (WHERE v.excesso > 0 AND x.pares_restantes_lote <= 0) AS new_variations,
      COALESCE(sum(v.excesso) FILTER (WHERE v.excesso > 0 AND x.pares_restantes_lote <= 0), 0) AS new_pairs
    FROM x
    CROSS JOIN LATERAL (VALUES
      (60, x.excesso_60d), (90, x.excesso_90d), (120, x.excesso_120d)
    ) AS v(alvo, excesso)
    GROUP BY v.alvo, x.genero
  ),
  return_diff AS (
    SELECT
      count(*) FILTER (
        WHERE a.inicio_periodo_parado IS DISTINCT FROM b.inicio_periodo_parado
           OR a.pares_lote IS DISTINCT FROM b.pares_lote
           OR a.pares_restantes_lote IS DISTINCT FROM b.pares_restantes_lote
           OR a.faixa IS DISTINCT FROM b.faixa
           OR a.elegivel IS DISTINCT FROM b.elegivel
      ) AS changed_rows,
      count(*) FILTER (WHERE a.elegivel AND NOT b.elegivel) AS eligible_only_false,
      count(*) FILTER (WHERE b.elegivel AND NOT a.elegivel) AS eligible_only_true
    FROM a JOIN b USING (product_id)
  ),
  band_a AS (
    SELECT faixa, count(*) AS variations, sum(pares_restantes_lote) AS pairs,
      round(sum(pares_restantes_lote * preco_atual), 2) AS full_value,
      round(sum(pares_restantes_lote * preco_com_desconto), 2) AS discounted_value,
      count(*) FILTER (WHERE data_estimada) AS estimated,
      count(*) FILTER (WHERE NOT tem_foto) AS no_photo
    FROM a WHERE elegivel GROUP BY faixa
  ),
  band_b AS (
    SELECT faixa, count(*) AS variations, sum(pares_restantes_lote) AS pairs,
      round(sum(pares_restantes_lote * preco_atual), 2) AS full_value,
      round(sum(pares_restantes_lote * preco_com_desconto), 2) AS discounted_value,
      count(*) FILTER (WHERE data_estimada) AS estimated,
      count(*) FILTER (WHERE NOT tem_foto) AS no_photo
    FROM b WHERE elegivel GROUP BY faixa
  ),
  gender_a AS (
    SELECT genero, count(*) AS variations, sum(pares_restantes_lote) AS pairs,
      round(sum(pares_restantes_lote * preco_atual), 2) AS full_value,
      round(sum(pares_restantes_lote * preco_com_desconto), 2) AS discounted_value,
      count(*) FILTER (WHERE data_estimada) AS estimated,
      count(*) FILTER (WHERE NOT tem_foto) AS no_photo
    FROM a WHERE elegivel GROUP BY genero
  ),
  gender_b AS (
    SELECT genero, count(*) AS variations, sum(pares_restantes_lote) AS pairs,
      round(sum(pares_restantes_lote * preco_atual), 2) AS full_value,
      round(sum(pares_restantes_lote * preco_com_desconto), 2) AS discounted_value,
      count(*) FILTER (WHERE data_estimada) AS estimated,
      count(*) FILTER (WHERE NOT tem_foto) AS no_photo
    FROM b WHERE elegivel GROUP BY genero
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    'summary_false', (SELECT jsonb_build_object(
      'active_positive_rows', count(*),
      'eligible_variations', count(*) FILTER (WHERE elegivel),
      'eligible_pairs', COALESCE(sum(pares_restantes_lote) FILTER (WHERE elegivel), 0),
      'full_value', COALESCE(sum(pares_restantes_lote * preco_atual) FILTER (WHERE elegivel), 0),
      'discounted_value', COALESCE(sum(pares_restantes_lote * preco_com_desconto) FILTER (WHERE elegivel), 0),
      'estimated_eligible', count(*) FILTER (WHERE elegivel AND data_estimada),
      'no_photo_eligible', count(*) FILTER (WHERE elegivel AND NOT tem_foto),
      'floor_blocked', count(*) FILTER (WHERE motivo_exclusao = 'piso_custo'),
      'no_cost', count(*) FILTER (WHERE motivo_exclusao = 'sem_custo'),
      'lot_zero', count(*) FILTER (WHERE motivo_exclusao = 'lote_zerado'),
      'remaining_above_stock', count(*) FILTER (WHERE pares_restantes_lote > saldo_atual)
    ) FROM a),
    'summary_true', (SELECT jsonb_build_object(
      'active_positive_rows', count(*),
      'eligible_variations', count(*) FILTER (WHERE elegivel),
      'eligible_pairs', COALESCE(sum(pares_restantes_lote) FILTER (WHERE elegivel), 0),
      'full_value', COALESCE(sum(pares_restantes_lote * preco_atual) FILTER (WHERE elegivel), 0),
      'discounted_value', COALESCE(sum(pares_restantes_lote * preco_com_desconto) FILTER (WHERE elegivel), 0),
      'estimated_eligible', count(*) FILTER (WHERE elegivel AND data_estimada),
      'no_photo_eligible', count(*) FILTER (WHERE elegivel AND NOT tem_foto),
      'floor_blocked', count(*) FILTER (WHERE motivo_exclusao = 'piso_custo'),
      'no_cost', count(*) FILTER (WHERE motivo_exclusao = 'sem_custo'),
      'lot_zero', count(*) FILTER (WHERE motivo_exclusao = 'lote_zerado'),
      'remaining_above_stock', count(*) FILTER (WHERE pares_restantes_lote > saldo_atual)
    ) FROM b),
    'bands_false', (SELECT jsonb_agg(jsonb_build_object(
      'faixa', q.faixa, 'variations', q.variations, 'pairs', q.pairs,
      'full_value', q.full_value, 'discounted_value', q.discounted_value,
      'estimated', q.estimated, 'no_photo', q.no_photo
    ) ORDER BY q.faixa) FROM band_a q),
    'bands_true', (SELECT jsonb_agg(jsonb_build_object(
      'faixa', q.faixa, 'variations', q.variations, 'pairs', q.pairs,
      'full_value', q.full_value, 'discounted_value', q.discounted_value,
      'estimated', q.estimated, 'no_photo', q.no_photo
    ) ORDER BY q.faixa) FROM band_b q),
    'genders_false', (SELECT jsonb_agg(jsonb_build_object(
      'genero', q.genero, 'variations', q.variations, 'pairs', q.pairs,
      'full_value', q.full_value, 'discounted_value', q.discounted_value,
      'estimated', q.estimated, 'no_photo', q.no_photo
    ) ORDER BY q.genero) FROM gender_a q),
    'genders_true', (SELECT jsonb_agg(jsonb_build_object(
      'genero', q.genero, 'variations', q.variations, 'pairs', q.pairs,
      'full_value', q.full_value, 'discounted_value', q.discounted_value,
      'estimated', q.estimated, 'no_photo', q.no_photo
    ) ORDER BY q.genero) FROM gender_b q),
    'return_diff', (SELECT jsonb_build_object(
      'changed_rows', q.changed_rows,
      'eligible_only_false', q.eligible_only_false,
      'eligible_only_true', q.eligible_only_true
    ) FROM return_diff q),
    'case_9060_false', (SELECT jsonb_agg(jsonb_build_object(
      'product_id', q.product_id, 'parent_sku', q.parent_sku, 'produto', q.produto,
      'cor', q.cor, 'tamanho', q.tamanho, 'loja', q.loja, 'saldo_atual', q.saldo_atual,
      'inicio', q.inicio_periodo_parado, 'dias', q.dias_parado,
      'lote', q.pares_lote, 'vendidos', q.pares_lote_vendidos,
      'restantes', q.pares_restantes_lote, 'faixa', q.faixa,
      'preco', q.preco_atual, 'custo', q.custo, 'descontado', q.preco_com_desconto,
      'efetivo', q.desconto_efetivo_pct, 'estimada', q.data_estimada,
      'foto', q.tem_foto, 'elegivel', q.elegivel, 'motivo', q.motivo_exclusao
    )) FROM case_a q),
    'case_9060_true', (SELECT jsonb_agg(jsonb_build_object(
      'product_id', q.product_id, 'parent_sku', q.parent_sku, 'produto', q.produto,
      'cor', q.cor, 'tamanho', q.tamanho, 'loja', q.loja, 'saldo_atual', q.saldo_atual,
      'inicio', q.inicio_periodo_parado, 'dias', q.dias_parado,
      'lote', q.pares_lote, 'vendidos', q.pares_lote_vendidos,
      'restantes', q.pares_restantes_lote, 'faixa', q.faixa,
      'preco', q.preco_atual, 'custo', q.custo, 'descontado', q.preco_com_desconto,
      'efetivo', q.desconto_efetivo_pct, 'estimada', q.data_estimada,
      'foto', q.tem_foto, 'elegivel', q.elegivel, 'motivo', q.motivo_exclusao
    )) FROM case_b q),
    'top40_false', (SELECT jsonb_agg(jsonb_build_object(
      'parent_sku', q.parent_sku, 'produto', q.produto, 'cor', q.cor,
      'tamanho', q.tamanho, 'loja', q.loja, 'saldo', q.saldo_atual,
      'inicio', q.inicio_periodo_parado, 'dias', q.dias_parado,
      'lote', q.pares_lote, 'vendidos', q.pares_lote_vendidos,
      'restantes', q.pares_restantes_lote, 'faixa', q.faixa,
      'preco', q.preco_atual, 'custo', q.custo, 'descontado', q.preco_com_desconto,
      'efetivo', q.desconto_efetivo_pct, 'estimada', q.data_estimada,
      'foto', q.tem_foto, 'genero', q.genero, 'elegivel', q.elegivel,
      'motivo', q.motivo_exclusao
    )) FROM top40 q),
    'no_cost_false', (SELECT jsonb_agg(jsonb_build_object(
      'parent_sku', q.parent_sku, 'produto', q.produto, 'cor', q.cor,
      'tamanho', q.tamanho, 'loja', q.loja, 'saldo', q.saldo_atual,
      'dias', q.dias_parado, 'lote', q.pares_lote,
      'restantes', q.pares_restantes_lote, 'faixa', q.faixa,
      'preco', q.preco_atual, 'estimada', q.data_estimada, 'foto', q.tem_foto
    )) FROM no_cost q),
    'excess_summary', (SELECT jsonb_build_object(
      'active_positive_rows', count(*),
      'with_sales_90d', count(*) FILTER (WHERE vendas_90d > 0),
      'without_sales_90d', count(*) FILTER (WHERE vendas_90d = 0),
      'partial_period', count(*) FILTER (WHERE periodo_giro_parcial),
      'low_sales_1_or_2', count(*) FILTER (WHERE vendas_90d BETWEEN 1 AND 2),
      'stock90_unavailable', count(*) FILTER (WHERE NOT saldo_90d_reconstruido)
    ) FROM x),
    'excess_totals', (SELECT jsonb_agg(jsonb_build_object(
      'alvo', q.alvo, 'genero', q.genero, 'variations', q.variations, 'pairs', q.pairs,
      'full_value', q.full_value, 'overlap_variations', q.overlap_variations,
      'overlap_pairs', q.overlap_pairs, 'new_variations', q.new_variations, 'new_pairs', q.new_pairs
    ) ORDER BY q.alvo, q.genero) FROM excess_totals q),
    'excess_top40_new', (SELECT jsonb_agg(jsonb_build_object(
      'parent_sku', q.parent_sku, 'produto', q.produto, 'cor', q.cor, 'tamanho', q.tamanho,
      'loja', q.loja, 'saldo', q.saldo_atual, 'vendas30', q.vendas_30d,
      'vendas60', q.vendas_60d, 'vendas90', q.vendas_90d, 'periodo', q.periodo_giro_dias,
      'parcial', q.periodo_giro_parcial, 'media_semanal', q.venda_media_semanal,
      'cobertura', q.cobertura_dias, 'mediana_outros', q.cobertura_mediana_outros,
      'entradas90', q.entradas_90d, 'saldo90', q.saldo_ha_90_dias,
      'saldo90_ok', q.saldo_90d_reconstruido, 'excesso90', q.excesso_90d,
      'preco', q.preco_atual, 'custo', q.custo, 'genero', q.genero
    )) FROM top40_new_excess q),
    'excess_case_9060', (SELECT jsonb_agg(jsonb_build_object(
      'parent_sku', q.parent_sku, 'produto', q.produto, 'cor', q.cor, 'tamanho', q.tamanho,
      'loja', q.loja, 'saldo', q.saldo_atual, 'vendas30', q.vendas_30d,
      'vendas60', q.vendas_60d, 'vendas90', q.vendas_90d, 'periodo', q.periodo_giro_dias,
      'parcial', q.periodo_giro_parcial, 'media_semanal', q.venda_media_semanal,
      'cobertura', q.cobertura_dias, 'mediana_outros', q.cobertura_mediana_outros,
      'entradas90', q.entradas_90d, 'saldo90', q.saldo_ha_90_dias,
      'saldo90_ok', q.saldo_90d_reconstruido, 'excesso60', q.excesso_60d,
      'excesso90', q.excesso_90d, 'excesso120', q.excesso_120d,
      'lote_restante', q.pares_restantes_lote, 'preco', q.preco_atual, 'custo', q.custo
    )) FROM case_9060_excess q),
    'elapsed_ms', round(extract(epoch FROM (clock_timestamp() - v_started)) * 1000, 1)
  ) INTO v_report;

  RAISE EXCEPTION 'LOTE_REPORT_JSON %', v_report::text;
END;
$do$;
