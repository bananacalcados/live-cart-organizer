\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE t_session(uid uuid); INSERT INTO t_session VALUES ('00000000-0000-0000-0000-0000000000aa');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM public.t_session $$;
CREATE TYPE pedido_status_cancelamento AS ENUM ('ativo','cancelado');
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), store_id uuid, customer_id uuid, customer_name text, customer_phone text, customer_cpf text,
  status text DEFAULT 'completed', status_cancelamento pedido_status_cancelamento DEFAULT 'ativo', expedition_deleted_at timestamptz, expedition_stage text, expedition_group_id uuid,
  event_id uuid, is_store_pickup boolean DEFAULT false, pickup_store_id uuid, shipping_address jsonb, total numeric DEFAULT 100);
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, quantity int, expedition_completed_qty int DEFAULT 0);
CREATE TABLE pos_sale_packages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, seq int);
CREATE TABLE pos_expedition_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, kind text, details jsonb, created_by uuid, created_at timestamptz DEFAULT now(),
  CONSTRAINT pos_expedition_events_kind_check CHECK (kind = ANY (ARRAY['partial_shipment'::text, 'reopen'::text, 'shipping_note'::text])));
CREATE FUNCTION _expedition_log_event(p_sale uuid, p_kind text, p_details jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.pos_expedition_events(sale_id, kind, details, created_by) VALUES (p_sale, p_kind, p_details, (SELECT auth.uid())) $$;
\ir expeditionSameCustomer.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
DO $$
DECLARE ev uuid := gen_random_uuid(); ev2 uuid := gen_random_uuid(); st uuid := gen_random_uuid(); c1 uuid := gen_random_uuid();
  addr jsonb := '{"cep":"13091-107","number":"280","address":"Rua Presidente Alves"}'; addr2 jsonb := '{"cep":"35010000","number":"10","address":"Rua B"}';
  m1 uuid; m2 uuid; m3 uuid; o1 uuid; o2 uuid; o3 uuid; o4 uuid; o5 uuid; p1 uuid; p2 uuid; q1 uuid; q2 uuid; q3 uuid; gq uuid := gen_random_uuid(); x uuid; r jsonb; err text; g uuid;
BEGIN
  -- Maraci: 3 pedidos da mesma live, mesmo endereço (um só com telefone, sem cadastro)
  INSERT INTO pos_sales(customer_id, customer_name, customer_phone, customer_cpf, expedition_stage, event_id, shipping_address, store_id) VALUES (c1,'Maraci','(19) 99999-1234','111.222.333-44','preparacao',ev,addr,st) RETURNING id INTO m1;
  INSERT INTO pos_sales(customer_id, customer_name, customer_phone, expedition_stage, event_id, shipping_address, store_id) VALUES (c1,'Maraci','5519999991234','preparacao',ev,addr,st) RETURNING id INTO m2;
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address, store_id) VALUES ('Maraci F','19999991234','novo',ev,'{"cep":"13091107","number":"280","address":"rua  presidente alves"}',st) RETURNING id INTO m3;
  INSERT INTO pos_sale_items(sale_id, quantity) VALUES (m1,1),(m2,2),(m3,1);
  -- mesma cliente: outro endereço, outra live, cancelado, concluído, excluído
  INSERT INTO pos_sales(customer_id, customer_name, expedition_stage, event_id, shipping_address) VALUES (c1,'Maraci','preparacao',ev,addr2) RETURNING id INTO o1;
  INSERT INTO pos_sales(customer_id, customer_name, expedition_stage, event_id, shipping_address) VALUES (c1,'Maraci','preparacao',ev2,addr) RETURNING id INTO o2;
  INSERT INTO pos_sales(customer_id, customer_name, expedition_stage, event_id, shipping_address, status, status_cancelamento) VALUES (c1,'Maraci','preparacao',ev,addr,'cancelled','cancelado') RETURNING id INTO o3;
  INSERT INTO pos_sales(customer_id, customer_name, expedition_stage, event_id, shipping_address) VALUES (c1,'Maraci','concluido',ev,addr) RETURNING id INTO o4;
  INSERT INTO pos_sales(customer_id, customer_name, expedition_stage, event_id, shipping_address, expedition_deleted_at) VALUES (c1,'Maraci','preparacao',ev,addr,now()) RETURNING id INTO o5;
  -- outra cliente, mesmo endereço e live
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address) VALUES ('Vizinha','19988887777','preparacao',ev,addr) RETURNING id INTO x;

  -- 1) aviso ao concluir m1 sozinho: m2, m3 (novo), outro endereço e outra live aparecem; cancelado/concluído/excluído/vizinha não
  r := expedition_customer_open_orders(ARRAY[m1]);
  INSERT INTO results VALUES ('aviso_ids', (SELECT string_agg(CASE e->>'id' WHEN m2::text THEN 'm2' WHEN m3::text THEN 'm3' WHEN o1::text THEN 'o1' WHEN o2::text THEN 'o2' ELSE 'X' END, ',' ORDER BY CASE e->>'id' WHEN m2::text THEN 1 WHEN m3::text THEN 2 WHEN o1::text THEN 3 ELSE 4 END) FROM jsonb_array_elements(r) e));
  INSERT INTO results VALUES ('aviso_pares_m2', (SELECT e->>'pairs' FROM jsonb_array_elements(r) e WHERE e->>'id' = m2::text));
  INSERT INTO results VALUES ('aviso_mesmo_endereco', (SELECT string_agg(e->>'same_address', ',' ORDER BY CASE e->>'id' WHEN m2::text THEN 1 WHEN m3::text THEN 2 WHEN o1::text THEN 3 ELSE 4 END) FROM jsonb_array_elements(r) e));
  INSERT INTO results VALUES ('aviso_vizinha', jsonb_array_length(expedition_customer_open_orders(ARRAY[x]))::text);

  -- 2) unificação automática: só m1+m2 (m3 ainda em Novos, o1 outro endereço, o2 outra live)
  r := expedition_auto_unify(ARRAY[m1]);
  SELECT expedition_group_id INTO g FROM pos_sales WHERE id = m1;
  INSERT INTO results VALUES ('uniu', (r->>'unified') || ':' || (SELECT string_agg(CASE id WHEN m1 THEN 'm1' WHEN m2 THEN 'm2' ELSE 'X' END, ',' ORDER BY CASE id WHEN m1 THEN 1 ELSE 2 END) FROM pos_sales WHERE expedition_group_id = g));
  INSERT INTO results VALUES ('uniu_so_dois', (SELECT count(*)::text FROM pos_sales WHERE expedition_group_id IS NOT NULL));
  INSERT INTO results VALUES ('repetir_nao_regrava', (expedition_auto_unify(ARRAY[m1, m2])->>'unified'));
  -- 3) m3 entra na Preparação e se junta ao mesmo envio
  UPDATE pos_sales SET expedition_stage = 'preparacao' WHERE id = m3;
  r := expedition_auto_unify(ARRAY[m3]);
  INSERT INTO results VALUES ('terceiro_entra', (r->>'unified') || ':' || ((SELECT expedition_group_id FROM pos_sales WHERE id = m3) = g)::text);
  -- aviso depois de unir: os do grupo não aparecem mais, só outro endereço e outra live
  INSERT INTO results VALUES ('aviso_apos_unir', jsonb_array_length(expedition_customer_open_orders(ARRAY[m1]))::text);
  INSERT INTO results VALUES ('registro_uniao', (SELECT count(*)::text FROM pos_expedition_events WHERE kind = 'auto_unified'));

  -- 4) desfazer fica registrado e o sistema não une de novo sozinho
  err := expedition_undo_unify(ARRAY[m1, m2, m3])::text;
  INSERT INTO results VALUES ('desfez', err || ':' || (SELECT count(*) FROM pos_sales WHERE expedition_group_id IS NOT NULL) || ':' || (SELECT count(*) FROM pos_expedition_events WHERE kind = 'unify_undone'));
  INSERT INTO results VALUES ('nao_une_de_novo', (expedition_auto_unify(ARRAY[m1, m2, m3])->>'unified'));
  INSERT INTO results VALUES ('desfazer_sem_grupo', expedition_undo_unify(ARRAY[m1])::text);

  -- 5) retirada na mesma loja une; envio que já teve pacote despachado não recebe pedido novo
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, is_store_pickup, store_id) VALUES ('Paula','33988112233','preparacao',ev,true,st) RETURNING id INTO p1;
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, is_store_pickup, store_id) VALUES ('Paula','5533988112233','preparacao',ev,true,st) RETURNING id INTO p2;
  INSERT INTO results VALUES ('retirada_une', (expedition_auto_unify(ARRAY[p1])->>'unified'));
  UPDATE pos_sales SET expedition_group_id = NULL WHERE id IN (p1, p2);
  -- pedido que já saiu da Preparação não é unido sozinho (travaria a conclusão dele)
  UPDATE pos_sales SET expedition_stage = 'conferencia' WHERE id = p2;
  INSERT INTO results VALUES ('outra_etapa_nao_une', (expedition_auto_unify(ARRAY[p1])->>'unified'));
  UPDATE pos_sales SET expedition_stage = 'preparacao' WHERE id = p2;
  -- retirada em lojas diferentes não é o mesmo destino
  UPDATE pos_sales SET pickup_store_id = gen_random_uuid() WHERE id = p2;
  INSERT INTO results VALUES ('retirada_lojas_diferentes', (expedition_auto_unify(ARRAY[p1])->>'unified'));
  UPDATE pos_sales SET pickup_store_id = NULL WHERE id = p2;
  -- envio unificado em que OUTRO pedido do grupo já teve pacote despachado não recebe pedido novo
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address, expedition_group_id) VALUES ('Quesia','31977665544','aguardando',ev,addr2,gq) RETURNING id INTO q1;
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address, expedition_group_id) VALUES ('Quesia','31977665544','preparacao',ev,addr2,gq) RETURNING id INTO q2;
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address) VALUES ('Quesia','31977665544','preparacao',ev,addr2) RETURNING id INTO q3;
  INSERT INTO pos_sale_packages(sale_id, seq) VALUES (q1, 1);
  INSERT INTO results VALUES ('grupo_com_pacote_nao_une', (expedition_auto_unify(ARRAY[q3])->>'unified') || ':' || coalesce((SELECT expedition_group_id::text FROM pos_sales WHERE id = q3), 'sem_grupo'));
  INSERT INTO pos_sale_packages(sale_id, seq) VALUES (p2, 1);
  INSERT INTO results VALUES ('com_pacote_nao_une', (expedition_auto_unify(ARRAY[p1])->>'unified'));
  -- sem CEP válido e sem live: nunca une sozinho
  UPDATE pos_sales SET shipping_address = '{"address":"Rua sem cep"}' WHERE id IN (o1, o2);
  UPDATE pos_sales SET event_id = ev WHERE id = o2;
  INSERT INTO results VALUES ('sem_cep_nao_une', (expedition_auto_unify(ARRAY[o1, o2])->>'unified'));
  -- telefone vazio ou repetido não vira chave
  INSERT INTO pos_sales(customer_name, customer_phone, expedition_stage, event_id, shipping_address) VALUES ('A','','preparacao',ev,addr2), ('B','','preparacao',ev,addr2), ('C','00000000000','preparacao',ev,addr2), ('D','0000000000','preparacao',ev,addr2);
  INSERT INTO results VALUES ('telefone_vazio', (expedition_auto_unify((SELECT array_agg(id) FROM pos_sales WHERE customer_name IN ('A','B','C','D')))->>'unified'));

  -- 6) sem login e fechadas ao público
  UPDATE t_session SET uid = NULL;
  BEGIN PERFORM expedition_auto_unify(ARRAY[m1]); err := 'aceitou'; EXCEPTION WHEN OTHERS THEN err := 'recusado'; END;
  INSERT INTO results VALUES ('sem_login', err);
  INSERT INTO results VALUES ('fechadas', (SELECT string_agg(has_function_privilege('anon', f, 'EXECUTE')::text, ',') FROM unnest(ARRAY['expedition_auto_unify(uuid[])','expedition_undo_unify(uuid[])','expedition_customer_open_orders(uuid[])','_exp_same_customer_open(uuid[])']) f));
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
