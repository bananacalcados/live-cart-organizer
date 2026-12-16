-- Prova da estimativa do "número que calça" pelas compras. Dados fictícios em subtransação desfeita no final.
DO $do$
DECLARE
  c uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 11));
  v_store uuid; v_sale uuid; v_troca uuid; v_n integer; v_left integer; r record;
  v_label text := 'prova_estimativa_teste';

  -- helpers via SQL dinâmico simples não são necessários: inserções diretas abaixo.
BEGIN
  SELECT store_id INTO v_store FROM public.pos_sales ORDER BY created_at DESC LIMIT 1;
  BEGIN
    INSERT INTO public.customers_unified (id, name)
    SELECT c[i], 'TESTE ESTIMATIVA NUMERO ' || i FROM generate_series(1, 11) i;
    UPDATE public.customers_unified SET shoe_size = '40' WHERE id = c[7];                                -- número antigo sem origem
    UPDATE public.customers_unified SET shoe_size = '34', shoe_size_source = 'cliente' WHERE id = c[8];
    UPDATE public.customers_unified SET shoe_size = '35', shoe_size_source = 'equipe' WHERE id = c[10];

    -- 1: um par 37
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[1], 'paid', 0, now() - interval '5 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '37', 1);
    -- 2: 36, 36, 38
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[2], 'completed', 0, now() - interval '9 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '36', 2), (v_sale, 'TESTE', '38', 1);
    -- 3: 35 antes, 36 depois (empate decidido pela compra mais recente)
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[3], 'paid', 0, now() - interval '10 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '35', 1);
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[3], 'paid', 0, now() - interval '2 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '36', 1);
    -- 4: 35 e 36 na mesma compra (empate sem desempate)
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[4], 'paid', 0, now() - interval '3 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '35', 1), (v_sale, 'TESTE', '36', 1);
    -- 5: comprou 37, trocou por 38 (venda original continua ativa) + venda-espelho da reposição
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at) VALUES (v_store, c[5], 'paid', 0, now() - interval '20 days') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '37', 1);
    INSERT INTO public.trocas_devolucoes (tipo, motivo, origem_canal, pedido_original_id, status) VALUES ('troca', 'tamanho', 'fisica', v_sale, 'concluida') RETURNING id INTO v_troca;
    INSERT INTO public.trocas_devolucoes_itens (troca_devolucao_id, direcao, tamanho, quantidade) VALUES (v_troca, 'devolvido', '37', 1), (v_troca, 'reposicao', '38', 1);
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, paid_at, sale_type, external_source, external_order_id) VALUES (v_store, c[5], 'completed', 0, now(), 'exchange', 'troca', v_troca::text) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '38', 1);
    -- 6: só venda cancelada, infantil e numeração dupla
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, status_cancelamento) VALUES (v_store, c[6], 'paid', 0, 'cancelado') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '39', 1);
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total) VALUES (v_store, c[6], 'paid', 0) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '28', 1), (v_sale, 'TESTE', '37/38', 1), (v_sale, 'TESTE', 'Preto', 1);
    -- 7, 8, 10: fichas que já têm número compram 36
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total) VALUES (v_store, c[7], 'paid', 0) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '36', 1);
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total) VALUES (v_store, c[8], 'paid', 0) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '36', 1);
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total) VALUES (v_store, c[10], 'paid', 0) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '36', 1);
    -- 9: compra de 25 meses atrás
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total, created_at) VALUES (v_store, c[9], 'paid', 0, now() - interval '25 months') RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '37', 1);
    -- 11: devolveu o único par (devolução sem reposição, venda ainda ativa)
    INSERT INTO public.pos_sales (store_id, customer_unified_id, status, total) VALUES (v_store, c[11], 'paid', 0) RETURNING id INTO v_sale;
    INSERT INTO public.pos_sale_items (sale_id, product_name, size, quantity) VALUES (v_sale, 'TESTE', '37', 1);
    INSERT INTO public.trocas_devolucoes (tipo, motivo, origem_canal, pedido_original_id, status) VALUES ('devolucao', 'arrependimento', 'fisica', v_sale, 'aguardando_retorno') RETURNING id INTO v_troca;
    INSERT INTO public.trocas_devolucoes_itens (troca_devolucao_id, direcao, tamanho, quantidade) VALUES (v_troca, 'devolvido', '37', 1);

    -- As vendas de teste têm de ter ficado ligadas às fichas de teste (algum gatilho poderia mexer nisso)
    IF (SELECT count(*) FROM public.pos_sales WHERE customer_unified_id = ANY (c)) <> 14 THEN RAISE EXCEPTION 'FALHA: vendas de teste não ficaram ligadas às fichas'; END IF;

    CREATE TEMP TABLE _est ON COMMIT DROP AS
      SELECT e.* FROM public.shoe_size_estimate_from_purchases(24) e WHERE e.customer_id = ANY (c);

    SELECT * INTO r FROM _est WHERE customer_id = c[1];
    IF r.shoe_size IS DISTINCT FROM 37 OR r.grupo <> 'um_par' THEN RAISE EXCEPTION 'FALHA E1: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK E1: 1 par só -> o número desse par';
    SELECT * INTO r FROM _est WHERE customer_id = c[2];
    IF r.shoe_size IS DISTINCT FROM 36 OR r.grupo <> 'predominancia' OR r.pares <> 3 THEN RAISE EXCEPTION 'FALHA E2: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK E2: 2 ou mais -> o número mais comprado';
    SELECT * INTO r FROM _est WHERE customer_id = c[3];
    IF r.shoe_size IS DISTINCT FROM 36 OR r.grupo <> 'desempate' THEN RAISE EXCEPTION 'FALHA E3: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK E3: empate -> o número da compra mais recente';
    SELECT * INTO r FROM _est WHERE customer_id = c[4];
    IF r.grupo IS DISTINCT FROM 'empate_sem_desempate' THEN RAISE EXCEPTION 'FALHA E4: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK E4: empate na mesma compra fica marcado como sem desempate';
    SELECT * INTO r FROM _est WHERE customer_id = c[5];
    IF r.shoe_size IS DISTINCT FROM 38 OR r.grupo <> 'um_par' OR r.pares <> 1 THEN RAISE EXCEPTION 'FALHA E5: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK E5: troca -> vale o número que ficou com ela, e a venda-espelho não conta em dobro';
    IF EXISTS (SELECT 1 FROM _est WHERE customer_id IN (c[6], c[9], c[11])) THEN RAISE EXCEPTION 'FALHA E6'; END IF;
    RAISE NOTICE 'OK E6: venda cancelada, infantil, numeração dupla, compra com mais de 24 meses e par devolvido não geram número';

    v_n := public.shoe_size_fill_from_purchases(500, v_label, c);
    IF v_n <> 4 THEN RAISE EXCEPTION 'FALHA E7: preencheu % (esperado 4)', v_n; END IF;
    IF (SELECT count(*) FROM public.customers_unified WHERE id IN (c[1], c[2], c[3], c[5]) AND shoe_size_source = 'inferido' AND shoe_size_updated_at IS NOT NULL
          AND shoe_size = CASE id WHEN c[1] THEN '37' WHEN c[2] THEN '36' WHEN c[3] THEN '36' ELSE '38' END) <> 4 THEN RAISE EXCEPTION 'FALHA E7: valores gravados'; END IF;
    IF (SELECT count(*) FROM public._backup_shoe_size_estimate_fill WHERE run_label = v_label) <> 4 THEN RAISE EXCEPTION 'FALHA E7: backup'; END IF;
    RAISE NOTICE 'OK E7: carga grava só as fichas sem número, como estimado, com data e lista de backup';

    IF (SELECT count(*) FROM public.customers_unified WHERE (id = c[7] AND shoe_size = '40' AND shoe_size_source IS NULL)
          OR (id = c[8] AND shoe_size = '34' AND shoe_size_source = 'cliente') OR (id = c[10] AND shoe_size = '35' AND shoe_size_source = 'equipe')
          OR (id = c[4] AND shoe_size IS NULL)) <> 4 THEN RAISE EXCEPTION 'FALHA E8'; END IF;
    RAISE NOTICE 'OK E8: número antigo, informado pela cliente ou pela equipe não é sobrescrito; empate sem desempate fica vazio';

    IF public.shoe_size_fill_from_purchases(500, v_label, c) <> 0 THEN RAISE EXCEPTION 'FALHA E9'; END IF;
    RAISE NOTICE 'OK E9: rodar de novo não regrava nada';

    -- Desfazer: a cliente 2 informou outro número depois; só as outras 3 são limpas
    UPDATE public.customers_unified SET shoe_size = '39', shoe_size_source = 'cliente' WHERE id = c[2];
    UPDATE public.customers_unified cu SET shoe_size = NULL, shoe_size_source = NULL, shoe_size_updated_at = NULL
      FROM public._backup_shoe_size_estimate_fill b
     WHERE b.run_label = v_label AND cu.id = b.customer_id AND cu.shoe_size_source = 'inferido' AND cu.shoe_size = b.shoe_size;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 3 OR (SELECT shoe_size FROM public.customers_unified WHERE id = c[2]) <> '39' THEN RAISE EXCEPTION 'FALHA E10: %', v_n; END IF;
    RAISE NOTICE 'OK E10: desfazer limpa só o que a carga gravou e ninguém alterou depois';

    IF has_function_privilege('authenticated', 'public.shoe_size_fill_from_purchases(integer, text, uuid[])', 'EXECUTE')
       OR has_function_privilege('anon', 'public.shoe_size_fill_from_purchases(integer, text, uuid[])', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.shoe_size_estimate_from_purchases(integer)', 'EXECUTE')
       OR has_table_privilege('authenticated', 'public._backup_shoe_size_estimate_fill', 'SELECT') THEN RAISE EXCEPTION 'FALHA E11'; END IF;
    RAISE NOTICE 'OK E11: usuário logado ou anônimo não executa a carga nem lê a lista';

    RAISE EXCEPTION 'ESTIMATIVA_PROVA_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'ESTIMATIVA_PROVA_ROLLBACK' THEN RAISE; END IF;
  END;
  SELECT (SELECT count(*) FROM public.customers_unified WHERE id = ANY (c))
       + (SELECT count(*) FROM public.pos_sales WHERE customer_unified_id = ANY (c))
       + (SELECT count(*) FROM public._backup_shoe_size_estimate_fill WHERE run_label = v_label) INTO v_left;
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou dado fictício'; END IF;
  RAISE NOTICE 'PROVA DA ESTIMATIVA CONCLUÍDA: 11 grupos passaram; dados fictícios desfeitos.';
END;
$do$;
