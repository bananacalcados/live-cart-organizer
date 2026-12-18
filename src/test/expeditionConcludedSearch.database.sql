\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, sale_type text DEFAULT 'live', status text DEFAULT 'completed', paid_at timestamptz DEFAULT now(),
  payment_on_delivery boolean DEFAULT false, expedition_stage text DEFAULT 'concluido', expedition_finished_at timestamptz, created_at timestamptz DEFAULT now(),
  customer_name text, customer_email text, customer_phone text, customer_cpf text, tracking_code text, shipping_notes text);
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, product_name text, variant_name text, sku text, barcode text, size text,
  quantity int DEFAULT 1, expedition_conference_qty int DEFAULT 0, expedition_waiting_qty int DEFAULT 0, expedition_completed_qty int DEFAULT 0);
CREATE INDEX ON pos_sale_items(sale_id);
\ir expeditionConcludedSearch.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
DO $$
DECLARE loja uuid := gen_random_uuid(); outra uuid := gen_random_uuid(); alvo uuid; aberto uuid; s uuid; n int;
BEGIN
  -- 900 concluídos recentes de outro produto + 1 pedido antigo (fora de qualquer primeira página) com o produto procurado
  INSERT INTO pos_sales(store_id, customer_name, expedition_finished_at, created_at)
    SELECT loja, 'Cliente ' || g, now() - (g || ' minutes')::interval, now() - (g || ' minutes')::interval FROM generate_series(1, 900) g;
  INSERT INTO pos_sale_items(sale_id, product_name, sku, size) SELECT id, 'Tênis Casual Branco', 'TEN-001', '36' FROM pos_sales;
  INSERT INTO pos_sales(store_id, customer_name, customer_phone, tracking_code, expedition_finished_at, created_at)
    VALUES (loja, 'Márcia Antônia', '5533999887766', '888031143638628', now() - interval '20 days', now() - interval '21 days') RETURNING id INTO alvo;
  INSERT INTO pos_sale_items(sale_id, product_name, variant_name, sku, barcode, size) VALUES (alvo, 'Sandália Anabela Júlia', 'Caramelo', 'SAND-777', '7890001112223', '37');
  -- mesmo produto em pedido ainda aberto e em outra loja: não entram
  INSERT INTO pos_sales(store_id, expedition_stage, customer_name) VALUES (loja, 'conferencia', 'Aberta') RETURNING id INTO aberto;
  INSERT INTO pos_sale_items(sale_id, product_name) VALUES (aberto, 'Sandália Anabela Júlia');
  INSERT INTO pos_sales(store_id, customer_name, expedition_finished_at) VALUES (outra, 'Outra Loja', now()) RETURNING id INTO s;
  INSERT INTO pos_sale_items(sale_id, product_name) VALUES (s, 'Sandália Anabela Júlia');

  INSERT INTO results VALUES ('produto_sem_acento', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, 'sandalia anabela julia')));
  INSERT INTO results VALUES ('produto_sku', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, 'sand-777')));
  INSERT INTO results VALUES ('produto_tamanho', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, '37')));
  INSERT INTO results VALUES ('todas_as_lojas', (SELECT count(*)::text FROM expedition_concluded_product_search(NULL, 'anabela')));
  INSERT INTO results VALUES ('fora_do_periodo', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, 'anabela', now() - interval '2 days', NULL)));
  INSERT INTO results VALUES ('dentro_do_periodo', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, 'anabela', now() - interval '30 days', now())));
  INSERT INTO results VALUES ('teto', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, 'tenis', NULL, NULL, NULL, 5000)));
  INSERT INTO results VALUES ('proxima_pagina', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, 'tenis', NULL, NULL, NULL, 200, 800)));
  -- produto + cliente: a cliente estreita antes do teto
  INSERT INTO pos_sale_items(sale_id, product_name) VALUES (alvo, 'Tênis Casual Branco');
  INSERT INTO results VALUES ('produto_e_cliente', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, 'tenis', NULL, NULL, 'marcia antonia')));
  INSERT INTO results VALUES ('produto_e_rastreio', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, 'tenis', NULL, NULL, '888031143638628')));
  INSERT INTO results VALUES ('produto_e_telefone', (SELECT (array_agg(sale_id) = ARRAY[alvo])::text FROM expedition_concluded_product_search(loja, 'tenis', NULL, NULL, '(33) 99988-7766')));
  INSERT INTO results VALUES ('curinga_literal', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, '%%')));
  INSERT INTO results VALUES ('curto', (SELECT count(*)::text FROM expedition_concluded_product_search(loja, 't')));

  -- contador "Com aviso": mesma regra das abas
  DELETE FROM pos_sale_items; DELETE FROM pos_sales;
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes) VALUES (loja, 'novo', '⚠️ pago');
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes, status, paid_at) VALUES (loja, 'novo', '⚠️ não pago', 'online_pending', NULL);
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes, status, paid_at, payment_on_delivery) VALUES (loja, 'preparacao', '⚠️ na entrega', 'pending', NULL, true);
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes, status) VALUES (loja, 'novo', '⚠️ cancelado', 'cancelled');
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes) VALUES (loja, 'novo', 'Entregar à tarde ⚠️');
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes) VALUES (loja, 'concluido', '⚠️ concluído');
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes) VALUES (outra, 'novo', '⚠️ outra loja');
  -- etapa gravada "separacao", mas os itens estão na conferência e no aguardando
  INSERT INTO pos_sales(store_id, expedition_stage, shipping_notes) VALUES (loja, 'separacao', '⚠️ dividido') RETURNING id INTO s;
  INSERT INTO pos_sale_items(sale_id, quantity, expedition_conference_qty) VALUES (s, 1, 1);
  INSERT INTO pos_sale_items(sale_id, quantity, expedition_waiting_qty) VALUES (s, 1, 1);
  INSERT INTO results VALUES ('avisos_loja', (SELECT string_agg(stage || '=' || total, ',' ORDER BY stage) FROM expedition_alert_counts(loja)));
  INSERT INTO results VALUES ('avisos_todas', (SELECT sum(total)::text FROM expedition_alert_counts(NULL)));
  INSERT INTO results VALUES ('fechadas', has_function_privilege('anon', 'expedition_concluded_product_search(uuid,text,timestamptz,timestamptz,text,integer,integer)', 'EXECUTE')::text || ':' ||
    has_function_privilege('authenticated', 'expedition_concluded_product_search(uuid,text,timestamptz,timestamptz,text,integer,integer)', 'EXECUTE')::text || ':' ||
    has_function_privilege('anon', 'expedition_alert_counts(uuid)', 'EXECUTE')::text);
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
