-- Teste isolado da trava de carrinho por cadastro incompleto.
-- Execute somente no banco local de teste, depois de carregar a migração 0380.
-- Termina com exceção proposital para desfazer todos os dados.
DO $$
DECLARE
  u uuid := '11111111-1111-1111-1111-111111111111';
  ev_old uuid := '22222222-2222-2222-2222-222222222221';
  ev_now uuid := '22222222-2222-2222-2222-222222222222';
  c1 uuid := '33333333-3333-3333-3333-333333333331';
  c2 uuid := '33333333-3333-3333-3333-333333333332';
  c3 uuid := '33333333-3333-3333-3333-333333333333';
  c4 uuid := '33333333-3333-3333-3333-333333333334';
  old_order uuid := '44444444-4444-4444-4444-444444444441';
  current_order uuid := '44444444-4444-4444-4444-444444444442';
  new_order uuid;
  gate jsonb;
  consumed integer;
  results text[] := '{}';
BEGIN
  PERFORM set_config('test.role', 'authenticated', true);
  PERFORM set_config('test.uid', u::text, true);
  INSERT INTO public.events (id, name) VALUES (ev_old, 'Live antiga'), (ev_now, 'Live atual');
  INSERT INTO public.customers (id) VALUES (c1), (c2), (c3), (c4);
  -- A massa antiga entra sem disparar a trava que está sendo testada.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO public.orders (id, event_id, customer_id, products, stage)
  VALUES (current_order, ev_now, c1, '[{"id":"a","quantity":1}]', 'incomplete_order');
  INSERT INTO public.orders (id, event_id, customer_id, products, stage)
  VALUES (old_order, ev_old, c1, '[{"id":"b","quantity":1}]', 'cancelled');
  PERFORM set_config('session_replication_role', 'origin', true);

  gate := public.live_registration_gate(ev_now, c1, NULL);
  IF NOT (gate->>'blocked')::boolean OR (gate->>'past_count')::integer <> 1 THEN
    RAISE EXCEPTION 'FALHOU: cancelado antigo não entrou na checagem: %', gate;
  END IF;
  results := results || ARRAY['OK 1 pedido antigo cancelado bloqueia carrinho novo'];

  BEGIN
    INSERT INTO public.orders (event_id, customer_id, products, stage)
    VALUES (ev_now, c1, '[{"id":"c","quantity":1}]', 'incomplete_order');
    RAISE EXCEPTION 'FALHOU 2: novo carrinho passou sem exceção';
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE 'CADASTRO_PENDENTE:%' THEN RAISE; END IF;
    results := results || ARRAY['OK 2 servidor recusa novo carrinho'];
  END;

  UPDATE public.orders SET products = '[]'::jsonb WHERE id = current_order;
  results := results || ARRAY['OK 3 remover itens continua liberado'];

  BEGIN
    UPDATE public.orders SET products = '[{"id":"a","quantity":2}]'::jsonb WHERE id = current_order;
    RAISE EXCEPTION 'FALHOU 4: acréscimo passou sem exceção';
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE 'CADASTRO_PENDENTE:%' THEN RAISE; END IF;
    results := results || ARRAY['OK 4 acréscimo no carrinho incompleto é recusado'];
  END;

  PERFORM public.live_registration_gate_override(ev_now, c1, current_order, 'Teste de exceção');
  UPDATE public.orders SET products = '[{"id":"a","quantity":2}]'::jsonb WHERE id = current_order;
  SELECT count(*) INTO consumed FROM public.live_registration_gate_overrides
  WHERE customer_id = c1 AND order_id = current_order AND consumed_at IS NOT NULL AND consumed_order_id = current_order;
  IF consumed <> 1 THEN RAISE EXCEPTION 'FALHOU 5: exceção não foi consumida'; END IF;
  results := results || ARRAY['OK 5 exceção permite uma gravação e registra consumo'];

  BEGIN
    UPDATE public.orders SET products = '[{"id":"a","quantity":3}]'::jsonb WHERE id = current_order;
    RAISE EXCEPTION 'FALHOU 6: mesma exceção funcionou duas vezes';
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE 'CADASTRO_PENDENTE:%' THEN RAISE; END IF;
    results := results || ARRAY['OK 6 mesma exceção não funciona duas vezes'];
  END;

  INSERT INTO public.customer_registrations (order_id, full_name, cpf, email, whatsapp, cep, address, address_number, neighborhood, city, state)
  VALUES
    (old_order, 'Cliente Teste', '12345678909', 'teste@example.com', '32999999999', '35000000', 'Rua A', '10', 'Centro', 'Governador Valadares', 'MG'),
    (current_order, 'Cliente Teste', '12345678909', 'teste@example.com', '32999999999', '35000000', 'Rua A', '10', 'Centro', 'Governador Valadares', 'MG');
  UPDATE public.orders SET products = '[{"id":"a","quantity":3}]'::jsonb WHERE id = current_order;
  results := results || ARRAY['OK 7 cadastro completo libera os itens'];

  INSERT INTO public.orders (id, event_id, customer_id, products, stage)
  VALUES ('44444444-4444-4444-4444-444444444443', ev_old, c2, '[{"id":"d","quantity":1}]', 'paid');
  INSERT INTO public.customer_registrations (order_id, full_name, cpf, email, whatsapp, cep, address, address_number, neighborhood, city, state)
  VALUES ('44444444-4444-4444-4444-444444444443', 'Cliente Completa', '12345678909', 'ok@example.com', '32999999999', '35000000', 'Rua B', '20', 'Centro', 'Governador Valadares', 'MG');
  INSERT INTO public.orders (event_id, customer_id, products, stage)
  VALUES (ev_now, c2, '[{"id":"e","quantity":1}]', 'incomplete_order') RETURNING id INTO new_order;
  IF new_order IS NULL THEN RAISE EXCEPTION 'FALHOU 8: cliente sem pendência não criou'; END IF;
  results := results || ARRAY['OK 8 cadastro antigo completo não bloqueia'];

  INSERT INTO public.orders (id, event_id, customer_id, products, stage)
  VALUES ('44444444-4444-4444-4444-444444444444', ev_now, c3, '[{"id":"f","quantity":1}]', 'incomplete_order');
  BEGIN
    UPDATE public.orders SET products = '[{"id":"f","quantity":2}]'::jsonb WHERE id = '44444444-4444-4444-4444-444444444444';
    RAISE EXCEPTION 'FALHOU 9: carrinho atual incompleto recebeu item';
  EXCEPTION WHEN others THEN
    IF SQLERRM NOT LIKE 'CADASTRO_PENDENTE:%' THEN RAISE; END IF;
    results := results || ARRAY['OK 9 carrinho atual incompleto também bloqueia itens'];
  END;

  INSERT INTO public.orders (event_id, customer_id, products, stage)
  VALUES (ev_now, c4, '[{"id":"g","quantity":1}]', 'incomplete_order');
  results := results || ARRAY['OK 10 primeira compra sem histórico cria normalmente'];

  RAISE EXCEPTION 'RESULTADO_TESTES (tudo desfeito): %', array_to_string(results, E'\n');
END $$;
