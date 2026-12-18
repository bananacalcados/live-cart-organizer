\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-0000000000aa'::uuid $$;
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_name text, expedition_stage text DEFAULT 'conferencia');
CREATE TABLE trocas_devolucoes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), codigo_devolucao text, tipo text, status text DEFAULT 'aguardando_retorno', modo_expedicao text DEFAULT 'aguarda_retorno',
  codigo_postagem_reversa text, pedido_original_id uuid, pedido_novo_id uuid, voucher_id uuid, gateway_refund_id uuid, estoque_movimentado boolean DEFAULT false, created_at timestamptz DEFAULT now());
CREATE TABLE trocas_devolucoes_itens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), troca_devolucao_id uuid, direcao text, produto_nome text, tamanho text, sku text, quantidade int DEFAULT 1, created_at timestamptz DEFAULT now());
CREATE TABLE correios_reverse_shipments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), codigo_objeto text, status text DEFAULT 'rotulo_emitido', created_at timestamptz DEFAULT now(), sent_at timestamptz,
  tracking_status text, tracking_posted_at timestamptz, tracking_delivered_at timestamptz, tracking_checked_at timestamptz);
CREATE TABLE gateway_refunds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text, source_id uuid, status text);
CREATE TABLE vouchers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), troca_devolucao_id uuid);
\ir reverseArrival.migration.sql
\ir reverseArrival.fix1.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
CREATE FUNCTION t_snapshot() RETURNS text LANGUAGE sql AS $$
  SELECT md5((SELECT string_agg(t.id::text || t.status || coalesce(t.pedido_novo_id::text,'') || t.estoque_movimentado::text || coalesce(t.voucher_id::text,'') || coalesce(t.gateway_refund_id::text,''), ',' ORDER BY t.id) FROM trocas_devolucoes t)
    || (SELECT string_agg(s.id::text || s.expedition_stage, ',' ORDER BY s.id) FROM pos_sales s)
    || (SELECT count(*)::text FROM gateway_refunds) || (SELECT count(*)::text FROM vouchers)) $$;
CREATE FUNCTION t_queue() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(q.codigo_devolucao || ':' || q.refund_state || ':' || q.has_replacement::text || ':' || q.total, ',' ORDER BY q.delivered_at, q.td_id), 'vazia') FROM exchange_arrived_queue(50, 0) q $$;
DO $$
DECLARE s1 uuid; s2 uuid; s3 uuid; s4 uuid; n1 uuid; t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid; snap text;
BEGIN
  INSERT INTO pos_sales(customer_name) VALUES ('Ana') RETURNING id INTO s1;
  INSERT INTO pos_sales(customer_name) VALUES ('Bia') RETURNING id INTO s2;
  INSERT INTO pos_sales(customer_name) VALUES ('Carla') RETURNING id INTO s3;
  INSERT INTO pos_sales(customer_name) VALUES ('Dani') RETURNING id INTO s4;
  INSERT INTO pos_sales(customer_name) VALUES ('Ana reposição') RETURNING id INTO n1;
  -- t1: troca nunca consultada; t2: troca consultada há 3 dias; t3: devolução consultada há 1 hora; t4: troca sem código;
  -- t5: troca já finalizada com reversa sem consulta; t6: código digitado à mão (não é dos Correios).
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, codigo_postagem_reversa, pedido_original_id, pedido_novo_id) VALUES ('TD-1','troca',' aa111111111br ', s1, n1) RETURNING id INTO t1;
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, codigo_postagem_reversa, pedido_original_id) VALUES ('TD-2','troca','BB222222222BR', s2) RETURNING id INTO t2;
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, codigo_postagem_reversa, pedido_original_id) VALUES ('TD-3','devolucao','CC333333333BR', s3) RETURNING id INTO t3;
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, pedido_original_id) VALUES ('TD-4','troca', s4) RETURNING id INTO t4;
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, status, codigo_postagem_reversa, pedido_original_id) VALUES ('TD-5','troca','concluida','EE555555555BR', s4) RETURNING id INTO t5;
  INSERT INTO trocas_devolucoes(codigo_devolucao, tipo, codigo_postagem_reversa, pedido_original_id) VALUES ('TD-6','troca','4815924141', s4) RETURNING id INTO t6;
  INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, produto_nome, tamanho, sku) VALUES (t1,'devolvido','Tênis Branco','36','TB36'), (t1,'reposicao','Tênis Branco','37','TB37'), (t3,'devolvido','Sandália','35','SD35');
  INSERT INTO correios_reverse_shipments(codigo_objeto) VALUES ('AA111111111BR'), ('EE555555555BR');
  INSERT INTO correios_reverse_shipments(codigo_objeto, tracking_status, tracking_checked_at) VALUES ('BB222222222BR','em_transito', now() - interval '3 days'), ('CC333333333BR','nao_postado', now() - interval '1 hour');
  -- grupo: duas linhas com o mesmo código contam uma vez só
  INSERT INTO correios_reverse_shipments(codigo_objeto, tracking_status, tracking_checked_at) VALUES ('BB222222222BR','em_transito', now() - interval '3 days');
  snap := t_snapshot();

  -- 1) Rotina diária: nunca consultada primeiro, depois a mais antiga; consulta recente, troca fechada e código de fora ficam de fora.
  INSERT INTO results VALUES ('rotina', (SELECT string_agg(d.codigo || ':' || (d.last_checked IS NULL)::text, ',' ORDER BY d.last_checked NULLS FIRST) FROM reverse_tracking_due(40) d));
  INSERT INTO results VALUES ('rotina_lote', (SELECT count(*)::text FROM reverse_tracking_due(1)));
  INSERT INTO results VALUES ('fila_antes', t_queue());

  -- 2) Os Correios respondem: a reversa da troca 1 e a da devolução 3 foram entregues (é só isto que a rotina grava).
  UPDATE correios_reverse_shipments SET tracking_status='entregue', tracking_delivered_at = now() - interval '5 days', tracking_checked_at = now() WHERE codigo_objeto = 'AA111111111BR';
  UPDATE correios_reverse_shipments SET tracking_status='entregue', tracking_delivered_at = now() - interval '2 days', tracking_checked_at = now() WHERE codigo_objeto = 'CC333333333BR';
  INSERT INTO results VALUES ('rotina_depois', (SELECT coalesce(string_agg(d.codigo, ','), 'nenhuma') FROM reverse_tracking_due(40) d));
  INSERT INTO results VALUES ('fila', t_queue());
  INSERT INTO results VALUES ('fila_itens', (SELECT q.customer_name || '|' || (q.returned->0->>'nome') || '|' || (q.returned->0->>'tamanho') FROM exchange_arrived_queue(1, 0) q));
  INSERT INTO results VALUES ('fila_pagina', (SELECT q.codigo_devolucao || ':' || q.total FROM exchange_arrived_queue(1, 1) q));
  INSERT INTO results VALUES ('estado_reposicao', (SELECT e.codigo_devolucao || '|' || e.tracking_status || '|' || e.tracked::text || '|' || (e.pedido_novo_id = n1)::text FROM exchange_reverse_states(NULL, ARRAY[n1]) e));
  INSERT INTO results VALUES ('estado_lista', (SELECT string_agg(e.codigo_devolucao || ':' || coalesce(e.tracking_status, CASE WHEN e.reverse_code IS NULL THEN 'sem_codigo' WHEN NOT e.tracked THEN 'fora' ELSE 'nunca' END), ',' ORDER BY e.codigo_devolucao) FROM exchange_reverse_states(ARRAY[t2, t4, t6], NULL) e));

  -- 3) Devolução: estorno pedido → em andamento; concluído → estornado; vale no lugar → vale.
  INSERT INTO gateway_refunds(source, source_id, status) VALUES ('pos_sale', s3, 'recusado');
  INSERT INTO results VALUES ('estorno_recusado', (SELECT q.refund_state FROM exchange_arrived_queue(50,0) q WHERE q.td_id = t3));
  INSERT INTO gateway_refunds(source, source_id, status) VALUES ('pos_sale', s3, 'aguardando_aprovacao');
  INSERT INTO results VALUES ('estorno_pedido', (SELECT q.refund_state FROM exchange_arrived_queue(50,0) q WHERE q.td_id = t3));
  UPDATE gateway_refunds SET status = 'concluido' WHERE status = 'aguardando_aprovacao';
  INSERT INTO results VALUES ('estorno_feito', (SELECT q.refund_state FROM exchange_arrived_queue(50,0) q WHERE q.td_id = t3));
  DELETE FROM gateway_refunds;
  INSERT INTO vouchers(troca_devolucao_id) VALUES (t3);
  INSERT INTO results VALUES ('vale', (SELECT q.refund_state FROM exchange_arrived_queue(50,0) q WHERE q.td_id = t3));
  DELETE FROM vouchers;

  -- 4) Nada mudou sozinho: status, reposição, estoque, estorno e vale iguais ao começo.
  INSERT INTO results VALUES ('nada_mudou', (snap = t_snapshot())::text);

  -- 5) A equipe finaliza a troca 1 à mão: ela sai da fila.
  UPDATE trocas_devolucoes SET status = 'concluida' WHERE id = t1;
  INSERT INTO results VALUES ('fila_apos_finalizar', t_queue());
  -- 6) Par conferido e finalização pendente continua na fila.
  UPDATE trocas_devolucoes SET status = 'recebido_conferencia' WHERE id = t3;
  INSERT INTO results VALUES ('fila_conferida', (SELECT q.codigo_devolucao || ':' || q.status FROM exchange_arrived_queue(50,0) q));
END $$;
INSERT INTO results VALUES ('funcoes_fechadas', (SELECT string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'EXECUTE') || ':' || has_function_privilege('authenticated', p.oid, 'EXECUTE'), ',' ORDER BY p.proname) FROM pg_proc p WHERE p.proname IN ('reverse_tracking_due','exchange_reverse_states','exchange_arrived_queue')));
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
