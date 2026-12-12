DO $do$
DECLARE
  v_ref timestamptz := '2026-12-12 12:00:00+00';
  r record;
  v_left integer;
BEGIN
  BEGIN
    INSERT INTO public.pos_stores (id, name, is_active, is_simulation) VALUES
      ('10000000-0000-0000-0000-000000000001', 'TESTE LOTE A', true, false),
      ('10000000-0000-0000-0000-000000000002', 'TESTE LOTE B', true, false);

    INSERT INTO public.pos_products
      (id, store_id, parent_sku, sku, name, color, size, stock, price, cost_price, is_active, created_at, gender)
    VALUES
      ('20000000-0000-0000-0000-000000000031', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-31', 'TESTE 31 dias', 'Bege', '35', 4, 100, 50, true, v_ref - interval '31 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000032', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-REPOSICAO', 'TESTE reposição sem zerar', 'Bege', '35', 8, 100, 50, true, v_ref - interval '80 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000033', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-ZEROU', 'TESTE zerou e repôs', 'Bege', '35', 2, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000034', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-VENDA-DEPOIS', 'TESTE venda depois do lote', 'Bege', '35', 4, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000035', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-LOTE-ZERO', 'TESTE lote zerado com pares novos', 'Bege', '35', 3, 100, 50, true, v_ref - interval '120 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000061', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-61', 'TESTE 61 dias', 'Bege', '35', 1, 100, 50, true, v_ref - interval '61 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000091', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-91', 'TESTE 91 dias', 'Bege', '35', 1, 100, 50, true, v_ref - interval '91 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000181', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-PISO', 'TESTE piso de custo', 'Bege', '35', 1, 100, 94, true, v_ref - interval '181 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000182', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-PISO-ZERO', 'TESTE piso zero', 'Bege', '35', 1, 100, 100, true, v_ref - interval '181 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000183', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-SEM-CUSTO', 'TESTE sem custo', 'Bege', '35', 1, 100, NULL, true, v_ref - interval '91 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000201', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-TRANSF-ORIGEM', 'TESTE transferência origem', 'Bege', '35', 2, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000202', '10000000-0000-0000-0000-000000000002', 'TESTE-LOTE', 'TESTE-TRANSF-DESTINO', 'TESTE transferência destino', 'Bege', '35', 5, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000300', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-ESTIMADO', 'TESTE sem movimento', 'Bege', '35', 3, 100, 50, true, v_ref - interval '45 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000400', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-DEVOLUCAO', 'TESTE devolução', 'Bege', '35', 2, 100, 50, true, v_ref - interval '100 days', 'Feminino'),
      ('20000000-0000-0000-0000-000000000401', '10000000-0000-0000-0000-000000000001', 'TESTE-LOTE', 'TESTE-MOTIVO-NULO', 'TESTE entrada sem motivo', 'Bege', '35', 2, 100, 50, true, v_ref - interval '100 days', 'Feminino');

    INSERT INTO public.pos_stock_adjustments
      (store_id, product_id, product_name, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at)
    SELECT v.store_id::uuid, v.product_id::uuid, 'TESTE', v.direction, v.quantity, v.previous_stock, v.new_stock,
      v.movement_type, v.reason, v.sale_event, v.created_at
    FROM (VALUES
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000031', 'in', 4, 0, 4, 'entrada', 'teste', NULL, v_ref - interval '31 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000032', 'in', 5, 0, 5, 'entrada', 'teste', NULL, v_ref - interval '80 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000032', 'in', 3, 5, 8, 'entrada', 'teste reposição sem zerar', NULL, v_ref - interval '20 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000033', 'in', 3, 0, 3, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000033', 'out', 3, 3, 0, 'venda', 'pos_sale', 'sale', v_ref - interval '70 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000033', 'in', 2, 0, 2, 'entrada', 'teste reposição', NULL, v_ref - interval '20 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000034', 'in', 5, 0, 5, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000034', 'out', 1, 5, 4, 'venda', 'pos_sale', 'sale', v_ref - interval '10 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000035', 'in', 2, 0, 2, 'entrada', 'teste', NULL, v_ref - interval '120 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000035', 'in', 3, 2, 5, 'entrada', 'teste pares novos', NULL, v_ref - interval '85 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000035', 'out', 2, 5, 3, 'venda', 'pos_sale', 'sale', v_ref - interval '80 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000061', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '61 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000091', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '91 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000181', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '181 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000182', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '181 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000183', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '91 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000201', 'in', 5, 0, 5, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000201', 'out', 5, 5, 0, 'transferencia', 'teste transferência', NULL, v_ref - interval '80 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000201', 'in', 2, 0, 2, 'entrada', 'teste reposição', NULL, v_ref - interval '10 days'),
      ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000202', 'in', 5, 0, 5, 'transferencia', 'teste transferência', NULL, v_ref - interval '80 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000400', 'in', 2, 0, 2, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000400', 'out', 2, 2, 0, 'venda', 'pos_sale', 'sale', v_ref - interval '70 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000400', 'in', 2, 0, 2, 'devolucao', 'Devolução troca (retorno vendável)', NULL, v_ref - interval '50 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000401', 'in', 1, 0, 1, 'entrada', 'teste', NULL, v_ref - interval '100 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000401', 'out', 1, 1, 0, 'venda', 'pos_sale', 'sale', v_ref - interval '80 days'),
      ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000401', 'in', 2, 0, 2, 'entrada', NULL, NULL, v_ref - interval '20 days')
    ) AS v(store_id, product_id, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at);

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000031';
    IF r.pares_lote <> 4 OR r.pares_restantes_lote <> 4 OR r.faixa <> '10%' THEN RAISE EXCEPTION 'Falha: 31 dias sem venda.'; END IF;
    RAISE NOTICE 'OK 1: 31 dias sem venda cria lote de 4 e faixa 10%%.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000032';
    IF r.pares_lote <> 5 OR r.pares_restantes_lote <> 5 OR r.saldo_atual <> 8 OR r.faixa <> '15%' THEN RAISE EXCEPTION 'Falha: reposição sem zerar.'; END IF;
    RAISE NOTICE 'OK 2: reposição sem zerar não aumenta o lote (5; saldo atual 8).';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000033';
    IF r.pares_lote <> 0 OR r.dias_parado <> 20 THEN RAISE EXCEPTION 'Falha: zerou e repôs.'; END IF;
    RAISE NOTICE 'OK 3: zerou e repôs reinicia o relógio (20 dias, sem lote).';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000034';
    IF r.pares_lote <> 5 OR r.pares_lote_vendidos <> 1 OR r.pares_restantes_lote <> 4 OR r.dias_parado <> 100 OR r.faixa <> '25%' THEN RAISE EXCEPTION 'Falha: venda depois do lote.'; END IF;
    RAISE NOTICE 'OK 4: venda depois do lote desconta 1 e mantém 100 dias/faixa 25%%.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000035';
    IF r.pares_lote <> 2 OR r.pares_lote_vendidos <> 2 OR r.pares_restantes_lote <> 0 OR r.saldo_atual <> 3 OR r.motivo_exclusao <> 'lote_zerado' THEN RAISE EXCEPTION 'Falha: lote zerado.'; END IF;
    RAISE NOTICE 'OK 5: lote zerado sai da oferta mesmo com 3 pares novos.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000061';
    IF r.faixa <> '15%' THEN RAISE EXCEPTION 'Falha: faixa 61 dias.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000091';
    IF r.faixa <> '25%' THEN RAISE EXCEPTION 'Falha: faixa 91 dias.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000181';
    IF r.faixa <> '50%' OR r.preco_com_desconto <> 94 OR r.desconto_efetivo_pct <> 6 OR NOT r.elegivel THEN RAISE EXCEPTION 'Falha: 181/piso.'; END IF;
    RAISE NOTICE 'OK 6: faixas 61/91/181 dias = 15%%/25%%/50%%; piso segura R$ 94 e desconto efetivo 6%%.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000182';
    IF r.preco_com_desconto <> 100 OR r.desconto_efetivo_pct <> 0 OR r.elegivel OR r.motivo_exclusao <> 'piso_custo' THEN RAISE EXCEPTION 'Falha: piso zero.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000183';
    IF r.preco_com_desconto IS NOT NULL OR r.elegivel OR r.motivo_exclusao <> 'sem_custo' THEN RAISE EXCEPTION 'Falha: sem custo.'; END IF;
    RAISE NOTICE 'OK 7: piso com desconto zero fica fora; sem custo fica fora e identificado.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000201';
    IF r.pares_lote <> 0 OR r.dias_parado <> 10 THEN RAISE EXCEPTION 'Falha: transferência origem.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000202';
    IF r.pares_lote <> 5 OR r.dias_parado <> 80 OR r.faixa <> '15%' THEN RAISE EXCEPTION 'Falha: transferência destino.'; END IF;
    RAISE NOTICE 'OK 8: transferência zera origem e inicia relógio no destino; reposição posterior recomeça na origem.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000300';
    IF r.pares_lote <> 3 OR NOT r.data_estimada OR r.dias_parado <> 45 THEN RAISE EXCEPTION 'Falha: data estimada.'; END IF;
    RAISE NOTICE 'OK 9: sem movimento usa criação do produto e marca data estimada.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000400';
    IF r.dias_parado <> 70 OR r.faixa <> '15%' OR r.pares_lote <> 2 THEN RAISE EXCEPTION 'Falha: devolução cenário false.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(true, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000400';
    IF r.dias_parado <> 50 OR r.faixa <> '10%' OR r.pares_lote <> 2 THEN RAISE EXCEPTION 'Falha: devolução cenário true.'; END IF;
    RAISE NOTICE 'OK 10: devolução fica explicitamente nos dois cenários, sem decisão escondida.';

    SELECT * INTO r FROM public.campanha_lote_parado(false, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000401';
    IF r.dias_parado <> 20 OR r.pares_lote <> 0 THEN RAISE EXCEPTION 'Falha: motivo nulo no cenário false.'; END IF;
    SELECT * INTO r FROM public.campanha_lote_parado(true, v_ref) WHERE product_id = '20000000-0000-0000-0000-000000000401';
    IF r.dias_parado <> 20 OR r.pares_lote <> 0 THEN RAISE EXCEPTION 'Falha: motivo nulo no cenário true.'; END IF;
    RAISE NOTICE 'OK 11: entrada sem motivo reinicia o relógio nos dois cenários.';

    RAISE EXCEPTION 'LOTE_PROVA_ROLLBACK';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'LOTE_PROVA_ROLLBACK' THEN
        RAISE;
      END IF;
  END;

  SELECT count(*) INTO v_left FROM public.pos_stores WHERE id IN (
    '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002'
  );
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou loja fictícia: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.pos_stock_adjustments WHERE store_id IN (
    '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002'
  );
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou movimento fictício: %', v_left; END IF;
  RAISE NOTICE 'PROVA CONCLUÍDA: 11 grupos de regras passaram; todos os dados fictícios foram desfeitos.';
END;
$do$;
