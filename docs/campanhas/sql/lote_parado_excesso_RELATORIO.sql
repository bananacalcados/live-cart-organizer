DO $do$
DECLARE v_report jsonb;
BEGIN
  WITH a AS MATERIALIZED (SELECT * FROM public.campanha_lote_parado(false)),
  e AS MATERIALIZED (SELECT * FROM public.campanha_excesso_cobertura()),
  x AS MATERIALIZED (
    SELECT a.*, e.vendas_30d,e.vendas_60d,e.vendas_90d,e.periodo_giro_dias,
      e.periodo_giro_parcial,e.venda_media_semanal,e.cobertura_dias,e.entradas_90d,
      e.saldo_ha_90_dias,e.saldo_90d_reconstruido,e.cobertura_mediana_outros,
      e.excesso_60d,e.excesso_90d,e.excesso_120d
    FROM a JOIN e USING(product_id,store_id)
  ),
  totals AS (
    SELECT v.alvo,x.genero,count(*) FILTER(WHERE v.excesso>0) variations,
      COALESCE(sum(v.excesso) FILTER(WHERE v.excesso>0),0) pairs,
      round(COALESCE(sum(v.excesso*x.preco_atual) FILTER(WHERE v.excesso>0),0),2) full_value,
      count(*) FILTER(WHERE v.excesso>0 AND x.pares_restantes_lote>0) overlap_variations,
      COALESCE(sum(v.excesso) FILTER(WHERE v.excesso>0 AND x.pares_restantes_lote>0),0) overlap_pairs,
      count(*) FILTER(WHERE v.excesso>0 AND x.pares_restantes_lote<=0) new_variations,
      COALESCE(sum(v.excesso) FILTER(WHERE v.excesso>0 AND x.pares_restantes_lote<=0),0) new_pairs
    FROM x CROSS JOIN LATERAL(VALUES(60,x.excesso_60d),(90,x.excesso_90d),(120,x.excesso_120d)) v(alvo,excesso)
    GROUP BY v.alvo,x.genero
  )
  SELECT jsonb_build_object(
    'generated_at',now(),
    'summary',(SELECT jsonb_build_object('rows',count(*),'with_sales',count(*) FILTER(WHERE vendas_90d>0),
      'without_sales',count(*) FILTER(WHERE vendas_90d=0),'partial',count(*) FILTER(WHERE periodo_giro_parcial),
      'low_sales',count(*) FILTER(WHERE vendas_90d BETWEEN 1 AND 2),
      'stock90_unavailable',count(*) FILTER(WHERE NOT saldo_90d_reconstruido)) FROM x),
    'totals',(SELECT jsonb_agg(t ORDER BY t.alvo,t.genero) FROM totals t),
    'case9060',(SELECT jsonb_agg(jsonb_build_object('produto',produto,'parent_sku',parent_sku,'cor',cor,
      'tamanho',tamanho,'loja',loja,'saldo',saldo_atual,'v30',vendas_30d,'v60',vendas_60d,'v90',vendas_90d,
      'periodo',periodo_giro_dias,'parcial',periodo_giro_parcial,'media_semanal',venda_media_semanal,
      'cobertura',cobertura_dias,'mediana',cobertura_mediana_outros,'entradas90',entradas_90d,
      'saldo90',saldo_ha_90_dias,'e60',excesso_60d,'e90',excesso_90d,'e120',excesso_120d,
      'lote',pares_restantes_lote,'preco',preco_atual,'custo',custo) ORDER BY loja,cor)
      FROM x WHERE (produto ILIKE '%9060%' OR parent_sku ILIKE '%9060%') AND btrim(tamanho)='35')
  ) INTO v_report;
  RAISE EXCEPTION 'EXCESSO_RESUMO_JSON %',v_report::text;
END;
$do$;
