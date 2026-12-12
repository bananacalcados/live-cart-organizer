DO $do$
DECLARE v_report jsonb;
BEGIN
  WITH a AS MATERIALIZED (SELECT * FROM public.campanha_lote_parado(false)),
  e AS MATERIALIZED (SELECT * FROM public.campanha_excesso_cobertura()),
  x AS MATERIALIZED (SELECT a.*,e.vendas_30d,e.vendas_60d,e.vendas_90d,e.periodo_giro_dias,
    e.periodo_giro_parcial,e.venda_media_semanal,e.cobertura_dias,e.entradas_90d,
    e.saldo_ha_90_dias,e.saldo_90d_reconstruido,e.cobertura_mediana_outros,e.excesso_90d
    FROM a JOIN e USING(product_id,store_id)),
  top AS (SELECT * FROM x WHERE excesso_90d>0 AND pares_restantes_lote<=0
    ORDER BY excesso_90d DESC,saldo_atual DESC,produto,cor,tamanho,loja LIMIT 10 OFFSET 10)
  SELECT jsonb_agg(jsonb_build_object('produto',produto,'parent_sku',parent_sku,'cor',cor,'tamanho',tamanho,
    'loja',loja,'saldo',saldo_atual,'v30',vendas_30d,'v60',vendas_60d,'v90',vendas_90d,
    'periodo',periodo_giro_dias,'parcial',periodo_giro_parcial,'media',venda_media_semanal,
    'cobertura',cobertura_dias,'mediana',cobertura_mediana_outros,'entradas90',entradas_90d,
    'saldo90',saldo_ha_90_dias,'excesso90',excesso_90d,'preco',preco_atual,'custo',custo,'genero',genero)
    ORDER BY excesso_90d DESC,saldo_atual DESC,produto,cor,tamanho,loja) INTO v_report FROM top;
  RAISE EXCEPTION 'EXCESSO_TOP2_JSON %',v_report::text;
END;
$do$;
