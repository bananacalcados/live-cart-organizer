DO $do$
DECLARE
  v_ref timestamptz := '2026-12-12 12:00:00+00';
  r record;
  v_left integer;
BEGIN
  BEGIN
    INSERT INTO public.pos_stores (id, name, is_active, is_simulation) VALUES
      ('30000000-0000-0000-0000-000000000001', 'TESTE EXCESSO', true, false);

    INSERT INTO public.pos_products
      (id, store_id, parent_sku, sku, name, color, size, stock, price, cost_price, is_active, created_at, gender)
    VALUES
      ('40000000-0000-0000-0000-000000000035', '30000000-0000-0000-0000-000000000001', 'TESTE-GIRO', 'TESTE-GIRO-35', 'TESTE giro 35', 'Bege', '35', 20, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('40000000-0000-0000-0000-000000000036', '30000000-0000-0000-0000-000000000001', 'TESTE-GIRO', 'TESTE-GIRO-36', 'TESTE giro 36', 'Bege', '36', 4, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('40000000-0000-0000-0000-000000000020', '30000000-0000-0000-0000-000000000001', 'TESTE-PARCIAL', 'TESTE-PARCIAL-35', 'TESTE período parcial', 'Bege', '35', 3, 100, 50, true, v_ref - interval '20 days', 'Feminino'),
      ('40000000-0000-0000-0000-000000000090', '30000000-0000-0000-0000-000000000001', 'TESTE-SEM-GIRO', 'TESTE-SEM-GIRO-35', 'TESTE sem giro', 'Bege', '35', 5, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('40000000-0000-0000-0000-000000000091', '30000000-0000-0000-0000-000000000001', 'TESTE-OVERLAP', 'TESTE-OVERLAP-35', 'TESTE sobreposição', 'Bege', '35', 9, 100, 50, true, v_ref - interval '200 days', 'Feminino'),
      ('40000000-0000-0000-0000-000000000092', '30000000-0000-0000-0000-000000000001', 'TESTE-NEGATIVO', 'TESTE-NEGATIVO-35', 'TESTE saldo histórico negativo', 'Bege', '35', 5, 100, 50, true, v_ref - interval '100 days', 'Feminino');

    INSERT INTO public.pos_stock_adjustments
      (store_id, product_id, product_name, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at)
    SELECT '30000000-0000-0000-0000-000000000001', v.product_id::uuid, 'TESTE EXCESSO', v.direction, v.quantity,
      v.previous_stock, v.new_stock, v.movement_type, v.reason, v.sale_event, v.created_at
    FROM (VALUES
      ('40000000-0000-0000-0000-000000000035', 'in', 10, 0, 10, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 10, 9, 'venda', 'pos_sale', 'sale', v_ref - interval '80 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 9, 8, 'venda', 'pos_sale', 'sale', v_ref - interval '70 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 8, 7, 'venda', 'pos_sale', 'sale', v_ref - interval '60 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 7, 6, 'venda', 'pos_sale', 'sale', v_ref - interval '50 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 6, 5, 'venda', 'pos_sale', 'sale', v_ref - interval '40 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 5, 4, 'venda', 'pos_sale', 'sale', v_ref - interval '29 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 4, 3, 'venda', 'pos_sale', 'sale', v_ref - interval '19 days'),
      ('40000000-0000-0000-0000-000000000035', 'out', 1, 3, 2, 'venda', 'pos_sale', 'sale', v_ref - interval '9 days'),
      ('40000000-0000-0000-0000-000000000035', 'in', 18, 2, 20, 'entrada', 'teste grade', NULL, v_ref - interval '5 days'),
      ('40000000-0000-0000-0000-000000000036', 'in', 4, 0, 4, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('40000000-0000-0000-0000-000000000036', 'out', 1, 4, 3, 'venda', 'pos_sale', 'sale', v_ref - interval '80 days'),
      ('40000000-0000-0000-0000-000000000036', 'out', 1, 3, 2, 'venda', 'pos_sale', 'sale', v_ref - interval '60 days'),
      ('40000000-0000-0000-0000-000000000036', 'out', 1, 2, 1, 'venda', 'pos_sale', 'sale', v_ref - interval '40 days'),
      ('40000000-0000-0000-0000-000000000036', 'out', 1, 1, 0, 'venda', 'pos_sale', 'sale', v_ref - interval '20 days'),
      ('40000000-0000-0000-0000-000000000036', 'in', 4, 0, 4, 'entrada', 'teste grade', NULL, v_ref - interval '15 days'),
      ('40000000-0000-0000-0000-000000000020', 'in', 5, 0, 5, 'entrada', 'teste', NULL, v_ref - interval '20 days'),
      ('40000000-0000-0000-0000-000000000020', 'out', 1, 5, 4, 'venda', 'pos_sale', 'sale', v_ref - interval '10 days'),
      ('40000000-0000-0000-0000-000000000020', 'out', 1, 4, 3, 'venda', 'pos_sale', 'sale', v_ref - interval '5 days'),
      ('40000000-0000-0000-0000-000000000090', 'in', 5, 0, 5, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('40000000-0000-0000-0000-000000000091', 'in', 10, 0, 10, 'entrada', 'teste', NULL, v_ref - interval '200 days'),
      ('40000000-0000-0000-0000-000000000091', 'out', 1, 10, 9, 'venda', 'pos_sale', 'sale', v_ref - interval '10 days'),
      ('40000000-0000-0000-0000-000000000092', 'in', 6, -1, 5, 'ajuste', 'teste histórico inconsistente', NULL, v_ref - interval '80 days')
    ) AS v(product_id, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at);

    SELECT * INTO r FROM public.campanha_excesso_cobertura(v_ref)
      WHERE product_id = '40000000-0000-0000-0000-000000000035';
    IF r.vendas_30d <> 3 OR r.vendas_60d <> 5 OR r.vendas_90d <> 8
      OR r.entradas_90d <> 18 OR r.saldo_ha_90_dias <> 10 OR NOT r.saldo_90d_reconstruido
      OR r.cobertura_dias <> 225 OR r.cobertura_mediana_outros <> 90
      OR r.excesso_60d <> 14 OR r.excesso_90d <> 12 OR r.excesso_120d <> 9
      OR r.periodo_giro_parcial THEN
      RAISE EXCEPTION 'Falha: giro, cobertura, entradas, saldo histórico, mediana ou alvos.';
    END IF;
    RAISE NOTICE 'OK 1: vendas 30/60/90, entradas, saldo histórico, mediana e excesso 60/90/120.';

    SELECT * INTO r FROM public.campanha_excesso_cobertura(v_ref)
      WHERE product_id = '40000000-0000-0000-0000-000000000020';
    IF NOT r.periodo_giro_parcial OR r.periodo_giro_dias <> 20
      OR r.venda_media_semanal <> 0.70 OR r.cobertura_dias <> 30 OR r.excesso_90d <> 0 THEN
      RAISE EXCEPTION 'Falha: período de existência menor que 90 dias.';
    END IF;
    RAISE NOTICE 'OK 2: média usa os 20 dias de existência e fica marcada como parcial.';

    SELECT * INTO r FROM public.campanha_excesso_cobertura(v_ref)
      WHERE product_id = '40000000-0000-0000-0000-000000000090';
    IF r.giro_status <> 'sem_giro' OR r.cobertura_dias IS NOT NULL
      OR r.excesso_60d <> 0 OR r.excesso_90d <> 0 OR r.excesso_120d <> 0 THEN
      RAISE EXCEPTION 'Falha: sem giro não pode virar excesso novo.';
    END IF;
    RAISE NOTICE 'OK 3: sem venda no período fica sem giro e fora da simulação de excesso.';

    SELECT l.pares_restantes_lote, e.excesso_90d INTO r
      FROM public.campanha_lote_parado(false, v_ref) l
      JOIN public.campanha_excesso_cobertura(v_ref) e USING (product_id, store_id)
      WHERE l.product_id = '40000000-0000-0000-0000-000000000091';
    IF r.pares_restantes_lote <> 9 OR r.excesso_90d <> 8 THEN
      RAISE EXCEPTION 'Falha: sobreposição entre lote parado e excesso.';
    END IF;
    RAISE NOTICE 'OK 4: sobreposição é identificada e não vira caso novo.';

    SELECT * INTO r FROM public.campanha_excesso_cobertura(v_ref)
      WHERE product_id = '40000000-0000-0000-0000-000000000092';
    IF r.saldo_ha_90_dias <> -1 OR r.saldo_90d_reconstruido THEN
      RAISE EXCEPTION 'Falha: saldo histórico negativo precisa ser marcado como não confiável.';
    END IF;
    RAISE NOTICE 'OK 5: saldo histórico negativo fica visível, mas marcado como não confiável.';

    RAISE EXCEPTION 'EXCESSO_PROVA_ROLLBACK';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'EXCESSO_PROVA_ROLLBACK' THEN
        RAISE;
      END IF;
  END;

  SELECT count(*) INTO v_left FROM public.pos_products WHERE store_id = '30000000-0000-0000-0000-000000000001';
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou produto fictício: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.pos_stock_adjustments WHERE store_id = '30000000-0000-0000-0000-000000000001';
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou movimento fictício: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.pos_stores WHERE id = '30000000-0000-0000-0000-000000000001';
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou loja fictícia: %', v_left; END IF;
  RAISE NOTICE 'PROVA DE EXCESSO CONCLUÍDA: 5 grupos passaram; todos os dados fictícios foram desfeitos.';
END;
$do$;
