-- Prova das ofertas por tamanho. Dados fictícios em subtransação desfeita no final.
DO $do$
DECLARE
  c_store CONSTANT uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2';
  c_centro CONSTANT uuid := '4ade7b44-5043-4ab1-a124-7a6ab5468e29';
  v_day date := current_date + 400;
  v_ev uuid; v_p uuid[]; v_nofoto uuid; v_centro uuid;
  k uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 4));   -- clientes dos pedidos
  o uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 4));   -- pedidos A, B, C, D
  c uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 12));  -- fichas do público
  r record; j jsonb; v_n integer; v_n2 integer; v_left integer;
  v_of1 numeric; v_full1 numeric; v_cost2 numeric; v_full2 numeric; v_of2 numeric; v_full3 numeric; v_code text; v_disp uuid;
BEGIN
  SELECT e.id INTO v_ev FROM public.events e
   WHERE e.operation_mode = 'whatsapp_autoatendimento' AND e.self_service_slug IS NOT NULL ORDER BY e.created_at DESC LIMIT 1;
  SELECT array_agg(x.id) INTO v_p FROM (
    SELECT p.id FROM public.pos_products p JOIN public.products_master m ON m.sku_root = p.parent_sku
     WHERE p.store_id = c_store AND p.is_active AND p.stock >= 2 AND p.size = '36' AND p.cost_price > 0 AND p.price > p.cost_price * 1.4
       AND EXISTS (SELECT 1 FROM public.product_color_photos f WHERE f.master_id = m.id
                    AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral') AND f.url_medium IS NOT NULL)
     ORDER BY p.id LIMIT 3) x;
  SELECT p.id INTO v_nofoto FROM public.pos_products p
   WHERE p.store_id = c_store AND p.is_active AND p.stock > 0 AND p.size = '36' AND p.cost_price > 0
     AND NOT EXISTS (SELECT 1 FROM public.products_master m JOIN public.product_color_photos f ON f.master_id = m.id WHERE m.sku_root = p.parent_sku)
   ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_centro FROM public.pos_products p
   WHERE p.store_id = c_centro AND p.is_active AND p.stock > 0 AND p.cost_price > 0 AND p.price > p.cost_price ORDER BY p.id LIMIT 1;
  IF v_ev IS NULL OR COALESCE(array_length(v_p, 1), 0) < 3 OR v_nofoto IS NULL OR v_centro IS NULL THEN
    RAISE EXCEPTION 'Prova sem dados de base: evento %, itens %, sem foto %, centro %', v_ev, v_p, v_nofoto, v_centro;
  END IF;
  SELECT round(p.price * 0.8, 2), p.price INTO v_of1, v_full1 FROM public.pos_products p WHERE p.id = v_p[1];
  SELECT round(p.price * 0.8, 2), p.price, p.cost_price INTO v_of2, v_full2, v_cost2 FROM public.pos_products p WHERE p.id = v_p[2];
  SELECT p.price INTO v_full3 FROM public.pos_products p WHERE p.id = v_p[3];

  BEGIN
    UPDATE public.events SET size_offer_enabled = true, size_offer_buttons_enabled = false, size_offer_price_mode = 'acompanha_oferta',
           public_catalog_enabled = true, public_catalog_until = NULL WHERE id = v_ev;
    INSERT INTO public.campanha_oferta_snapshot (snapshot_date, lido_em, product_id, store_id, regra_aplicada, pares_em_oferta, preco_cheio, preco_com_desconto, loja, tem_foto, desconto_pct, tamanho)
    SELECT v_day, now() - interval '1 hour', p.id, p.store_id, 'lote_parado', CASE WHEN p.id = v_p[2] THEN 1 ELSE 2 END, p.price, round(p.price * 0.8, 2), 'PROVA', true, 20, p.size
      FROM public.pos_products p WHERE p.id IN (v_p[1], v_p[2]);
    INSERT INTO public.campanha_oferta_snapshot (snapshot_date, lido_em, product_id, store_id, regra_aplicada, pares_em_oferta, preco_cheio, preco_com_desconto, loja, tem_foto, desconto_pct, tamanho)
    SELECT v_day, now() - interval '1 hour', p.id, p.store_id, 'lote_parado', 2, p.price, round(p.price * 0.9, 2), 'PROVA', (p.id = v_centro), 10, p.size
      FROM public.pos_products p WHERE p.id IN (v_nofoto, v_centro);

    -- T1: só Pérola, só com foto; lote de 1 par entra; preço da oferta e imagem vêm do servidor
    SELECT count(*), count(*) FILTER (WHERE x.product_id = v_p[2] AND x.pares_lote = 1 AND x.pares_restantes = 1 AND x.preco_oferta = v_of2 AND x.preco_cheio = v_full2 AND x.imagem IS NOT NULL AND NOT x.manual)
      INTO v_n, v_n2 FROM public.campanha_vitrine_itens(v_ev, NULL) x;
    IF v_n <> 2 OR v_n2 <> 1 THEN RAISE EXCEPTION 'FALHA T1: % itens, % conferem', v_n, v_n2; END IF;
    IF (SELECT count(*) FROM public.campanha_vitrine_itens(v_ev, '36')) <> 2 OR (SELECT count(*) FROM public.campanha_vitrine_itens(v_ev, '35')) <> 0 THEN RAISE EXCEPTION 'FALHA T1: filtro por número'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.campanha_vitrine_tamanhos(v_ev) t WHERE t.tamanho = '36' AND t.itens = 2) THEN RAISE EXCEPTION 'FALHA T1: lista de números'; END IF;
    RAISE NOTICE 'OK T1: vitrine do número só com itens da Pérola com foto, lote de 1 par entra, de/por do servidor';

    -- T2: esconder
    INSERT INTO public.campanha_oferta_vitrine_ajustes (event_id, product_id, hidden) VALUES (v_ev, v_p[1], true);
    IF EXISTS (SELECT 1 FROM public.campanha_vitrine_itens(v_ev, '36') x WHERE x.product_id = v_p[1])
       OR NOT EXISTS (SELECT 1 FROM public.campanha_vitrine_itens(v_ev, '36', 200, 0, NULL, true) x WHERE x.product_id = v_p[1] AND x.hidden) THEN RAISE EXCEPTION 'FALHA T2'; END IF;
    UPDATE public.campanha_oferta_vitrine_ajustes SET hidden = false WHERE event_id = v_ev AND product_id = v_p[1];
    RAISE NOTICE 'OK T2: item escondido pela equipe some da vitrine e continua na lista da equipe';

    -- T3: preço alterado pela equipe nunca abaixo do custo nem acima do cheio
    BEGIN
      INSERT INTO public.campanha_oferta_vitrine_ajustes (event_id, product_id, offer_price) VALUES (v_ev, v_p[2], v_cost2 - 0.01);
      RAISE EXCEPTION 'FALHA T3a: aceitou abaixo do custo';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'OFERTA_ABAIXO_DO_CUSTO%' THEN RAISE; END IF; END;
    BEGIN
      INSERT INTO public.campanha_oferta_vitrine_ajustes (event_id, product_id, offer_price) VALUES (v_ev, v_p[2], v_full2 + 1);
      RAISE EXCEPTION 'FALHA T3b: aceitou acima do preço cheio';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'OFERTA_PRECO_INVALIDO%' THEN RAISE; END IF; END;
    UPDATE public.campanha_oferta_vitrine_ajustes SET offer_price = v_of1 - 1 WHERE event_id = v_ev AND product_id = v_p[1];
    IF (SELECT x.preco_oferta FROM public.campanha_vitrine_itens(v_ev, '36') x WHERE x.product_id = v_p[1]) <> v_of1 - 1 THEN RAISE EXCEPTION 'FALHA T3c'; END IF;
    UPDATE public.campanha_oferta_vitrine_ajustes SET offer_price = NULL WHERE event_id = v_ev AND product_id = v_p[1];
    RAISE NOTICE 'OK T3: preço alterado pela equipe vale na vitrine; abaixo do custo ou acima do cheio é recusado';

    -- T4: acrescentar à mão (só Pérola)
    INSERT INTO public.campanha_oferta_vitrine_ajustes (event_id, product_id, added, offer_price, pairs_limit) VALUES (v_ev, v_p[3], true, round(v_full3 * 0.9, 2), 1);
    IF NOT EXISTS (SELECT 1 FROM public.campanha_vitrine_itens(v_ev, '36') x WHERE x.product_id = v_p[3] AND x.manual AND x.preco_oferta = round(v_full3 * 0.9, 2) AND x.pares_restantes = 1) THEN RAISE EXCEPTION 'FALHA T4a'; END IF;
    BEGIN
      INSERT INTO public.campanha_oferta_vitrine_ajustes (event_id, product_id, added, offer_price)
      SELECT v_ev, v_centro, true, p.price FROM public.pos_products p WHERE p.id = v_centro;
      RAISE EXCEPTION 'FALHA T4b: aceitou item da Loja Centro';
    EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'OFERTA_SO_PEROLA%' THEN RAISE; END IF; END;
    RAISE NOTICE 'OK T4: item acrescentado à mão aparece com o preço digitado; item de outra loja é recusado';

    -- Pedidos fictícios (sem disparar automações de pedido real)
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, instagram_handle, whatsapp)
    SELECT k[i], '__prova_oferta_' || i || '__', '55119000099' || lpad(i::text, 2, '0') FROM generate_series(1, 4) i;
    INSERT INTO public.orders (id, event_id, customer_id, origin, stage, is_paid, paid_at, products) VALUES
      (o[1], v_ev, k[1], 'catalog', 'paid', true, now(), jsonb_build_array(jsonb_build_object('id', 'oferta-' || v_p[2], 'title', 'PROVA', 'variant', 'x / 36', 'price', v_of2, 'basePrice', v_full2, 'quantity', 1, 'promo', true, 'size_offer', jsonb_build_object('product_id', v_p[2], 'ativa', true, 'preco_cheio', v_full2, 'preco_oferta', v_of2)))),
      (o[2], v_ev, k[2], 'catalog', 'awaiting_payment', false, NULL, jsonb_build_array(jsonb_build_object('id', 'oferta-' || v_p[2], 'title', 'PROVA', 'variant', 'x / 36', 'price', v_of2, 'basePrice', v_full2, 'quantity', 1, 'promo', true, 'size_offer', jsonb_build_object('product_id', v_p[2], 'ativa', true, 'preco_cheio', v_full2, 'preco_oferta', v_of2)))),
      (o[3], v_ev, k[3], 'catalog', 'awaiting_payment', false, NULL, jsonb_build_array(
         jsonb_build_object('id', 'oferta-' || v_p[1], 'title', 'PROVA', 'variant', 'x / 36', 'price', v_of1 - 10, 'basePrice', v_full1, 'quantity', 1, 'promo', true, 'size_offer', jsonb_build_object('product_id', v_p[1], 'ativa', true, 'preco_cheio', v_full1, 'preco_oferta', v_of1 - 10)),
         jsonb_build_object('id', 'outro', 'title', 'OUTRO ITEM', 'price', 50, 'quantity', 1))),
      (o[4], v_ev, k[4], 'catalog', 'awaiting_payment', false, NULL, jsonb_build_array(jsonb_build_object('id', 'oferta-' || v_p[1], 'title', 'PROVA', 'variant', 'x / 36', 'price', v_of1 - 5, 'basePrice', v_full1, 'quantity', 1, 'promo', true, 'size_offer', jsonb_build_object('product_id', v_p[1], 'ativa', true, 'preco_cheio', v_full1, 'preco_oferta', v_of1 - 5))));
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.campanha_oferta_pedido_itens (order_id, product_id, event_id, quantity, unit_price, full_price) VALUES
      (o[1], v_p[2], v_ev, 1, v_of2, v_full2), (o[2], v_p[2], v_ev, 1, v_of2, v_full2), (o[3], v_p[1], v_ev, 1, v_of1 - 10, v_full1), (o[4], v_p[1], v_ev, 1, v_of1 - 5, v_full1);

    -- T5: par pago consome o lote
    IF (SELECT x.pares_restantes FROM public.campanha_vitrine_itens(v_ev, NULL, 1, 0, ARRAY[v_p[2]]) x) <> 0 THEN RAISE EXCEPTION 'FALHA T5'; END IF;
    RAISE NOTICE 'OK T5: par pago baixa o lote (lote de 1 par fica esgotado)';

    -- T6: lote esgotado → outra cliente perde o carrinho
    j := public.campanha_oferta_cart_sync(o[2]);
    IF NOT (j->>'changed')::boolean OR NOT (j->>'cancelled')::boolean OR j->'removed'->0->>'motivo' <> 'lote_esgotado'
       OR (SELECT x.stage FROM public.orders x WHERE x.id = o[2]) <> 'cancelled'
       OR (SELECT jsonb_array_length(x.products) FROM public.orders x WHERE x.id = o[2]) <> 0
       OR NOT EXISTS (SELECT 1 FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = o[2] AND i.removed_reason = 'lote_esgotado') THEN RAISE EXCEPTION 'FALHA T6: %', j; END IF;
    IF (public.campanha_oferta_cart_sync(o[1])->>'changed')::boolean THEN RAISE EXCEPTION 'FALHA T6: mexeu em pedido pago'; END IF;
    RAISE NOTICE 'OK T6: lote esgotado tira o item, encerra o carrinho que ficou vazio e nunca mexe em pedido pago';

    -- T7: preço acompanha a oferta do dia; item comum fica intocado
    j := public.campanha_oferta_cart_sync(o[3]);
    IF NOT (j->>'changed')::boolean OR (j->>'cancelled')::boolean OR j->'repriced'->0->>'motivo' <> 'oferta_do_dia'
       OR (SELECT (x.products->0->>'price')::numeric FROM public.orders x WHERE x.id = o[3]) <> v_of1
       OR (SELECT x.products->1 FROM public.orders x WHERE x.id = o[3]) <> jsonb_build_object('id', 'outro', 'title', 'OUTRO ITEM', 'price', 50, 'quantity', 1)
       OR (SELECT i.unit_price FROM public.campanha_oferta_pedido_itens i WHERE i.order_id = o[3]) <> v_of1 THEN RAISE EXCEPTION 'FALHA T7: %', j; END IF;
    IF (public.campanha_oferta_cart_sync(o[3])->>'changed')::boolean THEN RAISE EXCEPTION 'FALHA T7: regravou sem mudança'; END IF;
    RAISE NOTICE 'OK T7: preço do carrinho acompanha a oferta do dia, item comum não é tocado e nada é regravado sem mudança';

    -- T8: modo "fica o preço que ela viu"
    UPDATE public.events SET size_offer_price_mode = 'preco_visto' WHERE id = v_ev;
    IF (public.campanha_oferta_cart_sync(o[4])->>'changed')::boolean OR (SELECT (x.products->0->>'price')::numeric FROM public.orders x WHERE x.id = o[4]) <> v_of1 - 5 THEN RAISE EXCEPTION 'FALHA T8'; END IF;
    UPDATE public.events SET size_offer_price_mode = 'acompanha_oferta' WHERE id = v_ev;
    RAISE NOTICE 'OK T8: no modo "fica o preço que ela viu" o preço do carrinho não muda';

    -- T9: saiu da oferta → volta ao preço normal; voltou → preço da oferta
    UPDATE public.campanha_oferta_vitrine_ajustes SET hidden = true WHERE event_id = v_ev AND product_id = v_p[1];
    j := public.campanha_oferta_cart_sync(o[3]);
    IF j->'repriced'->0->>'motivo' <> 'saiu_da_oferta' OR (SELECT (x.products->0->>'price')::numeric FROM public.orders x WHERE x.id = o[3]) <> v_full1
       OR (SELECT (x.products->0->'size_offer'->>'ativa')::boolean FROM public.orders x WHERE x.id = o[3]) THEN RAISE EXCEPTION 'FALHA T9a: %', j; END IF;
    UPDATE public.campanha_oferta_vitrine_ajustes SET hidden = false WHERE event_id = v_ev AND product_id = v_p[1];
    j := public.campanha_oferta_cart_sync(o[3]);
    IF (SELECT (x.products->0->>'price')::numeric FROM public.orders x WHERE x.id = o[3]) <> v_of1 THEN RAISE EXCEPTION 'FALHA T9b: %', j; END IF;
    RAISE NOTICE 'OK T9: item que sai da oferta volta ao preço normal; se volta para a oferta, volta o preço da oferta';

    -- T10: evento sem a chave fica idêntico
    UPDATE public.events SET size_offer_enabled = false WHERE id = v_ev;
    UPDATE public.orders SET products = jsonb_set(products, '{0,price}', to_jsonb(1.23)) WHERE id = o[4];
    IF (public.campanha_oferta_cart_sync(o[4])->>'changed')::boolean OR (SELECT (x.products->0->>'price')::numeric FROM public.orders x WHERE x.id = o[4]) <> 1.23 THEN RAISE EXCEPTION 'FALHA T10'; END IF;
    UPDATE public.events SET size_offer_enabled = true WHERE id = v_ev;
    RAISE NOTICE 'OK T10: com a chave do evento desligada a conferência não altera nenhum carrinho';

    -- T11: público por número na ficha + grupo de comparação + teste individual
    INSERT INTO public.customers_unified (id, name, phone_e164, shoe_size, classificacao_disparo)
    SELECT c[i], 'PROVA OFERTA ' || i, '55119000000' || lpad(i::text, 2, '0'), '48', CASE WHEN i = 11 THEN 'frio' WHEN i % 2 = 0 THEN 'morno' ELSE 'quente' END FROM generate_series(1, 12) i;
    INSERT INTO public.automation_opt_outs (phone, source) VALUES ('5511900000012', 'prova');
    j := public.campanha_oferta_publico_montar('__prova_a__', v_ev, '48');
    IF (SELECT count(*) FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_a__' AND m.customer_id = ANY (c) AND m.grupo = 'envio') <> 10
       OR EXISTS (SELECT 1 FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_a__' AND (m.customer_id IN (c[11], c[12]) OR m.grupo = 'controle')) THEN RAISE EXCEPTION 'FALHA T11a: %', j; END IF;
    j := public.campanha_oferta_publico_montar('__prova_b__', v_ev, '48', ARRAY['quente', 'morno'], 50);
    SELECT count(*) FILTER (WHERE m.grupo = 'controle'), count(*) INTO v_n, v_n2 FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_b__' AND m.customer_id = ANY (c);
    PERFORM public.campanha_oferta_publico_montar('__prova_b__', v_ev, '48', ARRAY['quente', 'morno'], 50);
    IF v_n2 <> 10 OR (SELECT count(*) FILTER (WHERE m.grupo = 'controle') FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_b__' AND m.customer_id = ANY (c)) <> v_n
       OR (SELECT count(*) FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_b__') <> 10 THEN RAISE EXCEPTION 'FALHA T11b: controle % de %', v_n, v_n2; END IF;
    j := public.campanha_oferta_publico_montar('__prova_t__', v_ev, '48', NULL, NULL, 500, '(11) 90000-0099');
    IF NOT (j->>'teste')::boolean OR NOT EXISTS (SELECT 1 FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_t__' AND m.is_test AND m.phone_key = '1100000099' AND m.grupo = 'envio')
       OR (SELECT count(*) FROM public.campanha_oferta_publico m WHERE m.campanha = '__prova_t__') <> 1 THEN RAISE EXCEPTION 'FALHA T11c: %', j; END IF;
    RAISE NOTICE 'OK T11: público só com o número na ficha, quente/morno e sem descadastro; grupo de comparação fixo (% de 10 com 50%%); teste individual grava um único telefone', v_n;

    -- T12: botões
    IF public.campanha_oferta_botao_claim('5511900000099', 'quero', 'm1')->>'reason' <> 'chave_desligada' THEN RAISE EXCEPTION 'FALHA T12a'; END IF;
    UPDATE public.events SET size_offer_buttons_enabled = true WHERE id = v_ev;
    j := public.campanha_oferta_botao_claim('5511900000099', 'quero', 'm1');
    IF j->>'action' <> 'send_link' OR j->>'size' <> '48' OR NOT (j->>'is_test')::boolean OR j->>'slug' IS NULL OR j->>'code' IS NOT NULL THEN RAISE EXCEPTION 'FALHA T12b: %', j; END IF;
    IF public.campanha_oferta_botao_claim('5511900000099', 'quero', 'm1')->>'reason' <> 'repetido'
       OR public.campanha_oferta_botao_claim('5511900000099', 'quero', 'm2')->>'reason' <> 'ja_enviado' THEN RAISE EXCEPTION 'FALHA T12c'; END IF;
    j := public.campanha_oferta_botao_claim('5511900000099', 'nao_quero', 'm3');
    IF j->>'action' <> 'opt_out' OR NOT (j->>'first')::boolean OR (public.campanha_oferta_botao_claim('5511900000099', 'nao_quero', 'm4')->>'first')::boolean THEN RAISE EXCEPTION 'FALHA T12d: %', j; END IF;
    IF public.campanha_oferta_botao_claim('5511988887777', 'quero', 'm5')->>'reason' <> 'sem_campanha' THEN RAISE EXCEPTION 'FALHA T12e'; END IF;
    RAISE NOTICE 'OK T12: botão só age com a chave ligada; "quero" libera o link uma única vez; "não quero" marca o descadastro uma vez; telefone fora da campanha não recebe nada';

    -- T13: pedido da vitrine ligado ao disparo pelo código
    SELECT dr.tracking_code, dr.dispatch_id INTO v_code, v_disp FROM public.dispatch_recipients dr WHERE dr.tracking_code IS NOT NULL ORDER BY dr.tracking_code LIMIT 1;
    IF v_code IS NOT NULL THEN
      j := public.dispatch_link_order(o[3], v_code);
      IF (SELECT x.dispatch_id FROM public.orders x WHERE x.id = o[3]) IS DISTINCT FROM v_disp
         OR (SELECT x.attribution->'dispatch_touch'->>'code' FROM public.orders x WHERE x.id = o[3]) <> v_code THEN RAISE EXCEPTION 'FALHA T13a: %', j; END IF;
      IF public.dispatch_link_order(o[4], 'CODIGO INVALIDO') IS NOT NULL OR (SELECT x.dispatch_id FROM public.orders x WHERE x.id = o[4]) IS NOT NULL THEN RAISE EXCEPTION 'FALHA T13b'; END IF;
      -- O funil do disparo conta os pedidos por orders.dispatch_id (mesma condição da função dispatch_tracking_funnel).
      IF NOT EXISTS (SELECT 1 FROM public.orders x WHERE x.dispatch_id = v_disp AND x.id = o[3] AND x.stage IS DISTINCT FROM 'cancelled') THEN RAISE EXCEPTION 'FALHA T13c'; END IF;
      RAISE NOTICE 'OK T13: pedido da vitrine fica ligado ao disparo pelo código e entra na conta do funil; código inválido não liga nada';
    ELSE
      RAISE NOTICE 'T13 pulado: nenhum código de rastreio na base';
    END IF;

    -- T14: recebeu × comparação
    INSERT INTO public.pos_sales (store_id, status, total, customer_phone, paid_at) VALUES (c_store, 'paid', 100, '5511900000001', now());
    j := public.campanha_oferta_resultado('__prova_a__', 7);
    IF (j->'grupos'->'envio'->>'clientes')::integer <> 10 OR (j->'grupos'->'envio'->>'compraram')::integer <> 1 OR (j->'grupos'->'envio'->>'receita')::numeric <> 100 THEN RAISE EXCEPTION 'FALHA T14a: %', j; END IF;
    IF public.campanha_oferta_resultado('__prova_t__', 7)->'grupos' <> '{}'::jsonb THEN RAISE EXCEPTION 'FALHA T14b: teste entrou na medição'; END IF;
    RAISE NOTICE 'OK T14: a medição conta quem comprou em cada grupo e o teste individual fica fora';

    -- T15: acesso
    IF has_function_privilege('anon', 'public.campanha_vitrine_itens(uuid, text, integer, integer, uuid[], boolean)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.campanha_oferta_publico_montar(text, uuid, text, text[], numeric, integer, text)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.campanha_oferta_resultado(text, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.campanha_oferta_cart_sync(uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.campanha_oferta_botao_claim(text, text, text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.dispatch_link_order(uuid, text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.campanha_vitrine_tamanhos(uuid)', 'EXECUTE')
       OR has_table_privilege('anon', 'public.campanha_oferta_vitrine_ajustes', 'SELECT')
       OR has_table_privilege('anon', 'public.campanha_oferta_pedido_itens', 'SELECT')
       OR has_table_privilege('anon', 'public.campanha_oferta_publico', 'SELECT')
       OR has_table_privilege('authenticated', 'public.campanha_oferta_publico', 'INSERT')
       OR has_table_privilege('authenticated', 'public.campanha_oferta_pedido_itens', 'INSERT')
       OR has_table_privilege('authenticated', 'public.campanha_oferta_vitrine_ajustes', 'TRUNCATE') THEN RAISE EXCEPTION 'FALHA T15'; END IF;
    RAISE NOTICE 'OK T15: visitante sem login não executa nem lê nada; usuário logado não confere carrinho, não trata botão e não grava público';

    RAISE EXCEPTION 'OFERTA_TAMANHO_PROVA_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'OFERTA_TAMANHO_PROVA_ROLLBACK' THEN RAISE; END IF;
  END;
  SELECT (SELECT count(*) FROM public.campanha_oferta_snapshot WHERE snapshot_date = v_day)
       + (SELECT count(*) FROM public.campanha_oferta_vitrine_ajustes WHERE event_id = v_ev)
       + (SELECT count(*) FROM public.orders WHERE id = ANY (o))
       + (SELECT count(*) FROM public.customers WHERE id = ANY (k))
       + (SELECT count(*) FROM public.customers_unified WHERE id = ANY (c))
       + (SELECT count(*) FROM public.campanha_oferta_publico WHERE campanha LIKE '\_\_prova\__\_\_')
       + (SELECT count(*) FROM public.campanha_oferta_pedido_itens WHERE order_id = ANY (o))
       + (SELECT count(*) FROM public.events WHERE id = v_ev AND (size_offer_enabled OR size_offer_buttons_enabled)) INTO v_left;
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou dado fictício: %', v_left; END IF;
  RAISE NOTICE 'PROVA DAS OFERTAS POR TAMANHO CONCLUÍDA: 15 grupos passaram; dados fictícios desfeitos.';
END;
$do$;