\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção nem cria pedido/comentário em live real.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION has_module_access(u uuid, m text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u = '00000000-0000-0000-0000-0000000000a1'::uuid $$;
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u IS NOT NULL $$;
CREATE TABLE events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), default_store_id uuid);
CREATE TABLE app_settings(key text PRIMARY KEY, value jsonb);
CREATE TABLE products_master(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, shopify_product_id text);
CREATE TABLE product_color_codes(code text PRIMARY KEY, master_id uuid, color text, shopify_ok boolean DEFAULT true);
CREATE TABLE product_variants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), master_id uuid, color text, size text, gtin text, sku text, is_active boolean DEFAULT true);
CREATE TABLE pos_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, barcode text DEFAULT '', sku text, stock numeric);
CREATE TABLE live_shown_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, code text, shown_at timestamptz DEFAULT now(), shown_by text, source text, is_current boolean, stopped_at timestamptz, UNIQUE(event_id, code));
CREATE TABLE live_comments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, comment_id text, username text, created_at timestamptz);
CREATE TABLE customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instagram_handle text);
CREATE TABLE live_code_parse_log(id bigserial PRIMARY KEY, comment_id text UNIQUE, outcome text, parsed jsonb);
CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, customer_id uuid, products jsonb, created_at timestamptz);
CREATE FUNCTION search_product_code_keys(p_query text, p_limit int) RETURNS SETOF text LANGUAGE sql STABLE AS $$
  SELECT c.code FROM product_color_codes c JOIN products_master m ON m.id = c.master_id WHERE m.name ILIKE '%' || p_query || '%' ORDER BY c.code LIMIT p_limit $$;
\ir livePace.migration.sql
\ir livePace.fix.migration.sql
-- marca uma cor como a tela faz hoje (set_live_shown_product), com hora controlada
CREATE FUNCTION t_show(e uuid, c text, t timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE live_shown_products SET is_current = false WHERE event_id = e AND is_current AND code <> c;
  INSERT INTO live_shown_products(event_id, code, source, is_current, shown_at) VALUES (e, c, 'manual', true, t)
  ON CONFLICT (event_id, code) DO UPDATE SET shown_at = t, is_current = true, stopped_at = NULL, source = 'manual' $$;
CREATE FUNCTION t_comment(e uuid, cid text, t timestamptz, o text, p jsonb, u text DEFAULT '') RETURNS void LANGUAGE sql AS $$
  INSERT INTO live_comments(event_id, comment_id, created_at, username) VALUES (e, cid, t, u); INSERT INTO live_code_parse_log(comment_id, outcome, parsed) VALUES (cid, o, p) $$;
DO $$
DECLARE e uuid; st uuid := gen_random_uuid(); a uuid; b uuid; ana uuid; j jsonb; s1 uuid; s2 uuid; t0 timestamptz := now() - interval '40 minutes';
BEGIN
  INSERT INTO events(default_store_id) VALUES (st) RETURNING id INTO e;
  INSERT INTO products_master(name, shopify_product_id) VALUES ('Tênis 530', 'gid://shopify/Product/111') RETURNING id INTO a;
  INSERT INTO products_master(name, shopify_product_id) VALUES ('Sandália Lia', NULL) RETURNING id INTO b;
  INSERT INTO product_color_codes(code, master_id, color) VALUES ('T280', a, 'Verde'), ('T281', a, 'Branco'), ('T282', a, 'Preto'), ('S100', b, 'Nude');
  INSERT INTO product_variants(master_id, color, size, gtin, sku) VALUES
    (a, 'Verde', '35', '7001', 'v35'), (a, 'Verde', '36', '7002', 'v36'), (a, 'Verde', '39', '', 'v39'),
    (a, 'Branco', '35', '7011', 'b35'), (a, 'Branco', '37', '7012', 'b37'), (a, 'Preto', '37', '7021', 'p37'), (b, 'Nude', '36', '7031', 'n36');
  INSERT INTO pos_products(store_id, barcode, sku, stock) VALUES (st, '7001', 'x', 2), (st, '7002', 'x', 0), (st, '', 'v39', 1), (st, '7011', 'x', 0), (st, '7012', 'x', 3),
    (gen_random_uuid(), '7021', 'x', 9), (st, '7031', 'x', 1);

  -- 1) só a equipe da live
  PERFORM set_config('test.uid', '00000000-0000-0000-0000-0000000000ff', true);
  BEGIN PERFORM live_pace_sync(e); RAISE EXCEPTION 'fora da equipe passou'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', true);

  -- 2) nada no ar: sem período; configuração padrão ligada sem ninguém ligar
  j := live_pace_sync(e);
  IF j->'session' <> 'null'::jsonb OR NOT (j->'config'->>'enabled')::boolean OR (j->'config'->>'no_order_red')::int <> 6 OR (j->'config'->>'stalled_red')::int <> 10 THEN RAISE EXCEPTION 'vazio: %', j; END IF;

  -- 3) primeira cor do modelo abre o período; outra cor do MESMO modelo não zera o relógio
  PERFORM t_show(e, 'T280', t0);
  j := live_pace_sync(e); s1 := (j->'session'->>'id')::uuid;
  IF (j->'session'->>'started_at')::timestamptz <> t0 OR j->'session'->'codes' <> '["T280"]'::jsonb THEN RAISE EXCEPTION 'abertura: %', j; END IF;
  PERFORM t_show(e, 'T281', t0 + interval '3 minutes');
  j := live_pace_sync(e);
  IF (j->'session'->>'id')::uuid <> s1 OR (j->'session'->>'started_at')::timestamptz <> t0 OR j->'session'->'codes' <> '["T280","T281"]'::jsonb THEN RAISE EXCEPTION 'outra cor zerou o relógio: %', j; END IF;
  -- voltar para uma cor já mostrada do mesmo modelo também não zera
  PERFORM t_show(e, 'T280', t0 + interval '4 minutes');
  j := live_pace_sync(e);
  IF (j->'session'->>'id')::uuid <> s1 OR jsonb_array_length(j->'session'->'codes') <> 2 THEN RAISE EXCEPTION 'voltar cor zerou: %', j; END IF;

  -- grade do modelo: estoque da loja da live (por código de barras, senão SKU); outra loja não conta
  IF j->'model'->>'name' <> 'Tênis 530' OR j->'model'->>'shopify_product_id' <> '111'
     OR j->'model'->'codes'->0 <> '{"code":"T280","color":"Verde","sizes":[{"size":"35","stock":2},{"size":"36","stock":0},{"size":"39","stock":1}]}'::jsonb
     OR j->'model'->'codes'->2->'sizes' <> '[{"size":"37","stock":0}]'::jsonb THEN RAISE EXCEPTION 'grade: %', j->'model'; END IF;

  -- 4) sinal de pedido: código+número de qualquer cor do modelo, ou pedido com item do modelo. Comentário comum e outro modelo não contam.
  PERFORM t_comment(e, 'c1', t0 + interval '1 minute', 'ignored', '{"codes":[],"sizes":[]}');
  PERFORM t_comment(e, 'c2', t0 + interval '2 minutes', 'created', '{"codes":["T281"],"sizes":[]}');            -- código sem número
  PERFORM t_comment(e, 'c3', t0 + interval '5 minutes', 'created', '{"codes":["T282"],"sizes":["37"]}', '@Ana');        -- outra cor do mesmo modelo
  PERFORM t_comment(e, 'c4', t0 + interval '6 minutes', 'created', '{"codes":["S100"],"sizes":["36"]}');        -- outro modelo
  PERFORM t_comment(e, 'c5', t0 - interval '5 minutes', 'created', '{"codes":["T280"],"sizes":["35"]}');        -- antes do período
  INSERT INTO customers(instagram_handle) VALUES ('ana') RETURNING id INTO ana;
  -- carrinho da MESMA cliente e modelo do comentário c3 (sem cadastro do ERP no item: casa pelo produto da Shopify)
  INSERT INTO orders(event_id, customer_id, products, created_at) VALUES (e, ana, '[{"id":"gid://shopify/Product/111-gid://shopify/ProductVariant/9","quantity":1}]', t0 + interval '7 minutes');
  INSERT INTO orders(event_id, products, created_at) VALUES
    (e, jsonb_build_array(jsonb_build_object('id', 'x', 'erp_master_id', b)), t0 + interval '8 minutes'),
    (e, '[{"id":"gid://shopify/Product/1112-gid://shopify/ProductVariant/9"}]', t0 + interval '8 minutes');
  j := live_pace_sync(e);
  IF jsonb_array_length(j->'signals') <> 2 OR j->'signals'->0->>'kind' <> 'comentario' OR j->'signals'->1->>'kind' <> 'pedido'
     OR (j->'signals'->0->>'at')::timestamptz <> t0 + interval '5 minutes' THEN RAISE EXCEPTION 'sinais: %', j->'signals'; END IF;

  -- 5) registro do aviso: uma vez por nível/tipo, mesmo com duas telas abertas
  IF NOT live_pace_alert(s1, 'amarelo', 'sem_pedido', 4.1, '') OR live_pace_alert(s1, 'amarelo', 'sem_pedido', 4.2, '') OR NOT live_pace_alert(s1, 'vermelho', 'sem_pedido', 6, '') THEN RAISE EXCEPTION 'aviso duplicou ou não gravou'; END IF;
  BEGIN PERFORM live_pace_alert(s1, 'roxo', 'sem_pedido', 1, ''); RAISE EXCEPTION 'nível inventado passou'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Aviso inválido.' THEN RAISE; END IF; END;

  -- 6) cor de OUTRO modelo fecha o período e abre o novo, com relógio zerado
  PERFORM t_show(e, 'S100', t0 + interval '12 minutes');
  j := live_pace_sync(e); s2 := (j->'session'->>'id')::uuid;
  IF s2 = s1 OR (j->'session'->>'started_at')::timestamptz <> t0 + interval '12 minutes' OR j->'model'->>'name' <> 'Sandália Lia' OR jsonb_array_length(j->'signals') <> 0
     OR (SELECT ended_at FROM live_model_sessions WHERE id = s1) <> t0 + interval '12 minutes' THEN RAISE EXCEPTION 'troca de modelo: %', j; END IF;
  IF live_pace_alert(s1, 'vermelho', 'parou', 10, 'x') THEN RAISE EXCEPTION 'aviso gravado em período fechado'; END IF;
  -- duas telas chamando ao mesmo tempo não criam dois períodos
  PERFORM live_pace_sync(e); PERFORM live_pace_sync(e);
  IF (SELECT count(*) FROM live_model_sessions WHERE event_id = e) <> 2 THEN RAISE EXCEPTION 'período duplicado'; END IF;

  -- 7) voltar ao primeiro modelo abre período novo (relógio começa na nova marcação, não na antiga)
  PERFORM t_show(e, 'T281', t0 + interval '20 minutes');
  j := live_pace_sync(e);
  IF (j->'session'->>'started_at')::timestamptz <> t0 + interval '20 minutes' OR j->'session'->'codes' <> '["T281"]'::jsonb THEN RAISE EXCEPTION 'volta ao modelo: %', j; END IF;
  -- parar a apresentação fecha o período
  UPDATE live_shown_products SET is_current = false, stopped_at = t0 + interval '25 minutes' WHERE event_id = e AND is_current;
  j := live_pace_sync(e);
  IF j->'session' <> 'null'::jsonb OR (SELECT count(*) FROM live_model_sessions WHERE event_id = e AND ended_at IS NULL) <> 0
     OR (SELECT max(ended_at) FROM live_model_sessions WHERE event_id = e) <> t0 + interval '25 minutes' THEN RAISE EXCEPTION 'parar: %', j; END IF;

  -- 8) resumo: por modelo e totais
  j := live_pace_summary(e);
  -- total = todos os pedidos da live: 1 do produto no ar (comentário + carrinho da Ana contam uma vez) e 3 de outros (2 da sandália fora da marcação, 1 sem produto identificado)
  IF (j->'totais'->>'pedidos')::int <> 4 OR (j->'totais'->>'pedidos_no_ar')::int <> 1 OR (j->'totais'->>'pedidos_outros')::int <> 3 OR (j->'totais'->>'carrinhos')::int <> 3
     OR (j->'modelos'->1->>'modelo') <> 'Sandália Lia' OR (j->'modelos'->1->>'pedidos_fora')::int <> 2 OR (j->'modelos'->1->>'pedidos_no_ar')::int <> 0
     OR (j->'modelos'->2->>'marcado')::boolean OR j->'modelos'->2->'minutos' <> 'null'::jsonb OR (j->'modelos'->2->>'pedidos')::int <> 1 THEN RAISE EXCEPTION 'resumo (todos os pedidos): %', j; END IF;
  IF (j->'totais'->>'periodos')::int <> 3 OR (j->'totais'->>'minutos')::numeric <> 25 OR (j->'totais'->>'minutos_sem_pedido')::numeric <> 13
     OR (j->'totais'->>'avisos_vermelhos')::int <> 1 OR jsonb_array_length(j->'modelos') <> 3
     OR j->'modelos'->0->>'modelo' <> 'Tênis 530' OR (j->'modelos'->0->>'minutos')::numeric <> 17 OR (j->'modelos'->0->>'cores')::int <> 2
     OR (j->'modelos'->0->>'pedidos')::int <> 1 OR (j->'modelos'->0->>'primeiro_pedido_min')::numeric <> 5 OR (j->'modelos'->0->>'vezes')::int <> 2
     OR jsonb_array_length(j->'avisos') <> 2 OR NOT (j->'avisos'->0->>'trocou')::boolean THEN RAISE EXCEPTION 'resumo: %', j; END IF;

  -- 9) busca de outro modelo para "Cores no número": por código (com espaço/minúscula) ou por nome
  IF live_model_lookup(e, 's 100')->>'name' <> 'Sandália Lia' OR live_model_lookup(e, 'tênis')->>'name' <> 'Tênis 530' OR live_model_lookup(e, 'zzzz') IS NOT NULL THEN RAISE EXCEPTION 'busca'; END IF;

  -- 10) desligar de emergência e tempos gerais vêm da configuração do admin
  INSERT INTO app_settings VALUES ('live_presenter_pace', '{"enabled":false,"no_order_red":8}');
  j := live_pace_sync(e)->'config';
  IF (j->>'enabled')::boolean OR (j->>'no_order_red')::int <> 8 OR (j->>'no_order_yellow')::int <> 4 THEN RAISE EXCEPTION 'config: %', j; END IF;

  IF has_function_privilege('anon', 'live_pace_sync(uuid)', 'EXECUTE') OR has_table_privilege('authenticated', 'live_model_sessions', 'INSERT')
     OR has_function_privilege('authenticated', '_live_model_info(uuid,uuid)', 'EXECUTE') THEN RAISE EXCEPTION 'permissões abertas'; END IF;
  RAISE NOTICE 'OK: ritmo da apresentação da live';
END $$;

-- Correção de 30/12 (noite): tolerância de troca, produto sem numeração, marcação errada.
DO $$
DECLARE e uuid; st uuid := gen_random_uuid(); shoe uuid; bag uuid; other uuid; j jsonb; n timestamptz := now(); cu uuid;
BEGIN
  PERFORM set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', true);
  DELETE FROM app_settings;
  INSERT INTO events(default_store_id) VALUES (st) RETURNING id INTO e;
  INSERT INTO products_master(name, shopify_product_id) VALUES ('Samba Liso', '222') RETURNING id INTO shoe;
  INSERT INTO products_master(name) VALUES ('Bolsa YSL') RETURNING id INTO bag;
  INSERT INTO products_master(name) VALUES ('Papete') RETURNING id INTO other;
  INSERT INTO product_color_codes(code, master_id, color, shopify_ok) VALUES ('T233', shoe, 'Branco', true), ('B165', bag, 'Preto', true), ('B166', bag, 'Café', true), ('P070', other, 'Bege', false);
  INSERT INTO product_variants(master_id, color, size) VALUES (shoe, 'Branco', '35'), (bag, 'Preto', 'm'), (bag, 'Café', 'U'), (other, 'Bege', '37');
  IF NOT _live_master_sized(shoe) OR _live_master_sized(bag) THEN RAISE EXCEPTION 'numeração do modelo'; END IF;

  -- A) nada marcado e chega pedido: aviso de marcação já com 1 sinal
  PERFORM t_comment(e, 'm0', n - interval '30 seconds', 'created', '{"codes":["T233"],"sizes":["35"]}', 'rose');
  j := live_pace_sync(e);
  IF j->'session' <> 'null'::jsonb OR j->'mismatch'->>'code' <> 'T233' OR j->'mismatch'->'marked_name' <> 'null'::jsonb OR NOT (j->'mismatch'->>'can_mark')::boolean THEN RAISE EXCEPTION 'sem nada marcado: %', j; END IF;
  IF live_pace_mismatch_alert(e, 'T233', 1) THEN RAISE EXCEPTION 'sem período nenhum não há onde gravar'; END IF;

  -- B) bolsa no ar há 20 min. Sem numeração: só o CÓDIGO já vale; calçado continua exigindo número
  PERFORM t_show(e, 'B166', n - interval '20 minutes');
  PERFORM t_comment(e, 'b1', n - interval '15 minutes', 'created', '{"codes":["B165"],"sizes":[]}', 'duda');
  PERFORM t_comment(e, 'b2', n - interval '14 minutes', 'ignored', '{"codes":["B165"],"sizes":[]}', 'x');     -- não virou pedido
  PERFORM t_comment(e, 'b3', n - interval '13 minutes', 'created', '{"codes":["T233"],"sizes":[]}', 'semnum'); -- calçado sem número
  j := live_pace_sync(e);
  IF jsonb_array_length(j->'signals') <> 1 OR j->'signals'->0->>'who' <> 'duda' OR (j->'model'->>'sized')::boolean THEN RAISE EXCEPTION 'sem numeração: %', j; END IF;
  -- 1 pedido de outro modelo (o de 30 s atrás) ainda não é marcação errada
  IF j->'mismatch' <> 'null'::jsonb THEN RAISE EXCEPTION '1 sinal com produto marcado virou aviso: %', j->'mismatch'; END IF;

  -- C) 2 clientes pedindo o Samba em 3 min com a bolsa marcada: aviso de marcação errada
  INSERT INTO customers(instagram_handle) VALUES ('@Lia') RETURNING id INTO cu;
  INSERT INTO orders(event_id, customer_id, products, created_at) VALUES (e, cu, jsonb_build_array(jsonb_build_object('id', 'x', 'erp_master_id', shoe)), n - interval '20 seconds');
  PERFORM t_comment(e, 'm1', n - interval '25 seconds', 'created', '{"codes":["T233"],"sizes":["36"]}', 'lia'); -- mesma cliente do carrinho: não soma
  j := live_pace_sync(e);
  IF (j->'mismatch'->>'count')::int <> 2 OR j->'mismatch'->>'code' <> 'T233' OR j->'mismatch'->>'name' <> 'Samba Liso' OR j->'mismatch'->>'marked_name' <> 'Bolsa YSL'
     OR (j->'mismatch'->>'expires_at')::timestamptz <= n THEN RAISE EXCEPTION 'marcação errada: %', j->'mismatch'; END IF;
  IF NOT live_pace_mismatch_alert(e, 't233', 2) OR live_pace_mismatch_alert(e, 'T233', 3) OR live_pace_mismatch_alert(e, 'ZZZ9', 2) THEN RAISE EXCEPTION 'registro do aviso de marcação'; END IF;

  -- (o teste usa horas montadas: põe o aviso antes da marcação certa, como acontece de verdade)
  UPDATE live_model_sessions SET alerts = jsonb_set(alerts, '{0,at}', to_jsonb(n - interval '15 seconds')) WHERE event_id = e AND ended_at IS NULL;
  -- D) ela marca o Samba: some o aviso; o pedido da bolsa que chega 2 min depois da troca conta para a bolsa e não vira aviso
  PERFORM t_show(e, 'T233', n - interval '10 seconds');
  PERFORM t_comment(e, 'b4', n - interval '5 seconds', 'created', '{"codes":["B166"],"sizes":[]}', 'tarde1');
  PERFORM t_comment(e, 'b5', n - interval '4 seconds', 'updated', '{"codes":["B165"],"sizes":[]}', 'tarde2');
  j := live_pace_sync(e);
  IF j->'mismatch' <> 'null'::jsonb OR j->'model'->>'name' <> 'Samba Liso' THEN RAISE EXCEPTION 'tolerância virou aviso: %', j; END IF;
  -- os pedidos do Samba feitos ANTES de marcar não entram no relógio do período novo
  IF jsonb_array_length(j->'signals') <> 0 THEN RAISE EXCEPTION 'sinais antigos no período novo: %', j->'signals'; END IF;

  j := live_pace_summary(e);
  -- bolsa: duda + 2 dentro da tolerância = 3 no ar; Samba: rose, lia e... 'semnum' não conta = 2 fora da marcação
  IF (j->'totais'->>'pedidos')::int <> 5 OR (j->'totais'->>'pedidos_no_ar')::int <> 3 OR (j->'totais'->>'pedidos_outros')::int <> 2 OR (j->'totais'->>'carrinhos')::int <> 1
     OR (j->'totais'->>'avisos_marcacao')::int <> 1 OR (j->'totais'->>'periodos_sem_pedido')::int <> 1 THEN RAISE EXCEPTION 'totais da correção: %', j->'totais'; END IF;
  IF (SELECT (m->>'pedidos_no_ar')::int FROM jsonb_array_elements(j->'modelos') m WHERE m->>'modelo' = 'Bolsa YSL') <> 3
     OR (SELECT (m->>'pedidos_fora')::int FROM jsonb_array_elements(j->'modelos') m WHERE m->>'modelo' = 'Samba Liso') <> 2 THEN RAISE EXCEPTION 'modelos da correção: %', j->'modelos'; END IF;
  IF j->'avisos'->0->>'tipo' <> 'marcacao' OR j->'avisos'->0->>'pedido' <> 'Samba Liso' OR j->'avisos'->0->>'codigo' <> 'T233' OR j->'avisos'->0->>'modelo' <> 'Bolsa YSL'
     OR NOT (j->'avisos'->0->>'trocou')::boolean THEN RAISE EXCEPTION 'aviso no resumo: %', j->'avisos'; END IF;

  -- E) tolerância configurável: com 0, os 2 pedidos atrasados da bolsa deixam de contar para ela
  INSERT INTO app_settings VALUES ('live_presenter_pace', '{"grace_after_switch":0}');
  j := live_pace_summary(e);
  IF (j->'totais'->>'pedidos_no_ar')::int <> 1 OR (j->'totais'->>'pedidos_outros')::int <> 4 THEN RAISE EXCEPTION 'tolerância 0: %', j->'totais'; END IF;
  -- item de pedido com o código da cor casa pelo código mesmo com cadastro de outro modelo no item
  INSERT INTO orders(event_id, products, created_at) VALUES (e, jsonb_build_array(jsonb_build_object('id', 'y', 'code', 'p070', 'erp_master_id', bag)), n) RETURNING id INTO cu;
  IF (SELECT count(DISTINCT g.master_id) FROM _live_event_signals(e, n - interval '1 second', NULL) g WHERE g.ref = cu::text) <> 2 THEN RAISE EXCEPTION 'código da cor no item'; END IF;
  IF has_function_privilege('anon', 'live_pace_mismatch_alert(uuid,text,integer)', 'EXECUTE') OR has_function_privilege('authenticated', '_live_event_signals(uuid,timestamptz,timestamptz)', 'EXECUTE') THEN RAISE EXCEPTION 'permissões abertas'; END IF;
  RAISE NOTICE 'OK: correção do ritmo (todos os pedidos, tolerância, sem numeração, marcação errada)';
END $$;
ROLLBACK;
