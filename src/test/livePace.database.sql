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
CREATE TABLE product_color_codes(code text PRIMARY KEY, master_id uuid, color text);
CREATE TABLE product_variants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), master_id uuid, color text, size text, gtin text, sku text, is_active boolean DEFAULT true);
CREATE TABLE pos_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, barcode text DEFAULT '', sku text, stock numeric);
CREATE TABLE live_shown_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, code text, shown_at timestamptz DEFAULT now(), shown_by text, source text, is_current boolean, stopped_at timestamptz, UNIQUE(event_id, code));
CREATE TABLE live_comments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, comment_id text, created_at timestamptz);
CREATE TABLE live_code_parse_log(id bigserial PRIMARY KEY, comment_id text UNIQUE, outcome text, parsed jsonb);
CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, products jsonb, created_at timestamptz);
CREATE FUNCTION search_product_code_keys(p_query text, p_limit int) RETURNS SETOF text LANGUAGE sql STABLE AS $$
  SELECT c.code FROM product_color_codes c JOIN products_master m ON m.id = c.master_id WHERE m.name ILIKE '%' || p_query || '%' ORDER BY c.code LIMIT p_limit $$;
\ir livePace.migration.sql
-- marca uma cor como a tela faz hoje (set_live_shown_product), com hora controlada
CREATE FUNCTION t_show(e uuid, c text, t timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE live_shown_products SET is_current = false WHERE event_id = e AND is_current AND code <> c;
  INSERT INTO live_shown_products(event_id, code, source, is_current, shown_at) VALUES (e, c, 'manual', true, t)
  ON CONFLICT (event_id, code) DO UPDATE SET shown_at = t, is_current = true, stopped_at = NULL, source = 'manual' $$;
CREATE FUNCTION t_comment(e uuid, cid text, t timestamptz, o text, p jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO live_comments(event_id, comment_id, created_at) VALUES (e, cid, t); INSERT INTO live_code_parse_log(comment_id, outcome, parsed) VALUES (cid, o, p) $$;
DO $$
DECLARE e uuid; st uuid := gen_random_uuid(); a uuid; b uuid; j jsonb; s1 uuid; s2 uuid; t0 timestamptz := now() - interval '40 minutes';
BEGIN
  INSERT INTO events(default_store_id) VALUES (st) RETURNING id INTO e;
  INSERT INTO products_master(name, shopify_product_id) VALUES ('Tênis 530', 'gid://shopify/Product/111') RETURNING id INTO a;
  INSERT INTO products_master(name, shopify_product_id) VALUES ('Sandália Lia', NULL) RETURNING id INTO b;
  INSERT INTO product_color_codes VALUES ('T280', a, 'Verde'), ('T281', a, 'Branco'), ('T282', a, 'Preto'), ('S100', b, 'Nude');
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
  PERFORM t_comment(e, 'c3', t0 + interval '5 minutes', 'created', '{"codes":["T282"],"sizes":["37"]}');        -- outra cor do mesmo modelo
  PERFORM t_comment(e, 'c4', t0 + interval '6 minutes', 'created', '{"codes":["S100"],"sizes":["36"]}');        -- outro modelo
  PERFORM t_comment(e, 'c5', t0 - interval '5 minutes', 'created', '{"codes":["T280"],"sizes":["35"]}');        -- antes do período
  INSERT INTO orders(event_id, products, created_at) VALUES
    (e, '[{"id":"gid://shopify/Product/111-gid://shopify/ProductVariant/9","quantity":1}]', t0 + interval '7 minutes'),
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
  IF (j->'totais'->>'periodos')::int <> 3 OR (j->'totais'->>'minutos')::numeric <> 25 OR (j->'totais'->>'minutos_sem_pedido')::numeric <> 13
     OR (j->'totais'->>'avisos_vermelhos')::int <> 1 OR jsonb_array_length(j->'modelos') <> 2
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
ROLLBACK;
