\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
CREATE TABLE staff(id uuid PRIMARY KEY, nome text);
CREATE FUNCTION _exchange_desk_staff(p_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION is_team_member(_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM staff WHERE id = _uid) $$;
CREATE FUNCTION _support_agency_actor_name(p_uid uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT COALESCE((SELECT nome FROM staff WHERE id = p_uid), 'Equipe') $$;
CREATE TYPE pedido_status_cancelamento AS ENUM ('ativo', 'cancelado');
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text DEFAULT 'paid', status_cancelamento pedido_status_cancelamento DEFAULT 'ativo');
CREATE TABLE shipment_simulations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid UNIQUE, tracking_code text, fulfillment text DEFAULT 'carrier',
  stage text DEFAULT 'em_separacao', stage_history jsonb DEFAULT '{}', real_tracking_code text, real_events jsonb DEFAULT '[]', delivered_at timestamptz,
  incident_type text, incident_at timestamptz, incidents jsonb NOT NULL DEFAULT '[]', merged_into_id uuid, updated_at timestamptz DEFAULT now());
\ir shipmentManualUpdates.migration.sql
\ir shipmentManualUpdatesAccess.migration.sql
CREATE FUNCTION t_fails(p_sale uuid, p_action text, p_payload jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN PERFORM shipment_manual_update(p_sale, p_action, p_payload); RETURN 'passou';
EXCEPTION WHEN others THEN RETURN SQLERRM; END $$;
DO $$
DECLARE ana uuid := '00000000-0000-0000-0000-0000000000a1'; bia uuid := '00000000-0000-0000-0000-0000000000b2';
  s_code uuid; s_plain uuid; s_cancel uuid; s_child uuid; sh uuid; j jsonb; a text; b text; c text; frozen text; r text;
  ontem text := to_char((now() - interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
BEGIN
  INSERT INTO staff VALUES (ana, 'Ana'), (bia, 'Bia');
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s_code;
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s_plain;
  INSERT INTO pos_sales(status) VALUES ('cancelled') RETURNING id INTO s_cancel;
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s_child;
  INSERT INTO shipment_simulations(sale_id, tracking_code, real_tracking_code, stage, real_events) VALUES (s_code, 'BC-1', 'AA123456789BR', 'enviado',
    '[{"at":"2026-12-18T13:58:27Z","location":"GOVERNADOR VALADARES/MG","description":"Objeto postado"},{"at":"2026-12-19T10:00:00Z","location":"CONTAGEM-MG","description":"x"},{"at":"2026-12-20T10:00:00Z","location":"Contagem","description":"x"},{"at":"2026-12-20T11:00:00Z","location":"-BR","description":"x"}]');
  -- etapa automática "enviado" não vale como prova de saída
  INSERT INTO shipment_simulations(sale_id, tracking_code, stage, incidents, incident_type, incident_at) VALUES (s_plain, 'BC-2', 'enviado',
    '[{"id":"old-1","type":"atraso_rota","at":"2026-12-03T16:58:25.837+00:00"}]', 'atraso_rota', '2026-12-03T16:58:25.837+00:00') RETURNING id INTO sh;
  INSERT INTO shipment_simulations(sale_id, tracking_code) VALUES (s_cancel, 'BC-3');
  INSERT INTO shipment_simulations(sale_id, tracking_code, merged_into_id) VALUES (s_child, 'BC-4', sh);

  -- 1) só a equipe logada
  PERFORM set_config('test.uid', '', true);
  IF t_fails(s_code, 'get', '{}') NOT LIKE 'Entre com seu usuário%' THEN RAISE EXCEPTION 'sem login passou'; END IF;
  PERFORM set_config('test.uid', '00000000-0000-0000-0000-0000000000ff', true);
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'cancelado', 'at', ontem)) NOT LIKE 'Entre com seu usuário%' THEN RAISE EXCEPTION 'fora da equipe passou'; END IF;
  PERFORM set_config('test.uid', ana::text, true);
  IF shipment_manual_update(gen_random_uuid(), 'get') IS NOT NULL THEN RAISE EXCEPTION 'venda sem acompanhamento devia voltar vazio'; END IF;

  -- 2) com código real: várias do mesmo tipo, com cidade e data diferentes
  j := shipment_manual_update(s_code, 'get');
  IF NOT (j->>'released')::boolean OR j->'cities' <> '[{"city":"Contagem","state":"MG"},{"city":"Governador Valadares","state":"MG"}]'::jsonb THEN RAISE EXCEPTION 'estado inicial: %', j; END IF;
  frozen := (SELECT md5(row(real_tracking_code, real_events, stage, stage_history, delivered_at)::text) FROM shipment_simulations WHERE sale_id = s_code);
  j := shipment_manual_update(s_code, 'add', jsonb_build_object('type', 'passou_cidade', 'at', '2026-12-20T10:00:00Z', 'city', '  Belo   Horizonte ', 'state', 'mg', 'note', 'Chega amanhã')); a := j->>'changed_id';
  j := shipment_manual_update(s_code, 'add', jsonb_build_object('type', 'passou_cidade', 'at', '2026-12-21T10:00:00Z', 'city', 'Contagem')); b := j->>'changed_id';
  PERFORM set_config('test.uid', bia::text, true);
  j := shipment_manual_update(s_code, 'add', jsonb_build_object('type', 'tentativa_entrega', 'at', '2026-12-22T10:00:00Z', 'reason', 'ausente', 'city', 'Contagem', 'state', 'MG', 'created_by_name', 'Hacker')); c := j->>'changed_id';
  IF jsonb_array_length(j->'updates') <> 3 OR j->'updates'->0->>'city' <> 'Belo Horizonte' OR j->'updates'->0->>'state' <> 'MG' OR j->'updates'->0->>'created_by_name' <> 'Ana'
     OR j->'updates'->2->>'created_by_name' <> 'Bia' OR (j->'updates'->1->'state') <> 'null'::jsonb
     OR (SELECT incident_type || '|' || (incident_at = '2026-12-22T10:00:00Z')::text FROM shipment_simulations WHERE sale_id = s_code) <> 'tentativa_entrega|true'
  THEN RAISE EXCEPTION 'várias do mesmo tipo: %', j; END IF;

  -- 3) validações do servidor
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'atraso_rota', 'at', to_char(now() + interval '1 day', 'YYYY-MM-DD"T"HH24:MI:SSOF'))) <> 'A data não pode estar no futuro.' THEN RAISE EXCEPTION 'data futura passou'; END IF;
  IF t_fails(s_code, 'edit', jsonb_build_object('id', a, 'type', 'atraso_rota', 'at', to_char(now() + interval '3 hours', 'YYYY-MM-DD"T"HH24:MI:SSOF'))) <> 'A data não pode estar no futuro.' THEN RAISE EXCEPTION 'edição com data futura passou'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'atraso_rota', 'at', 'ontem')) NOT LIKE 'Informe uma data%' THEN RAISE EXCEPTION 'data inválida passou'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'entregue', 'at', ontem)) NOT LIKE 'Escolha o tipo%' THEN RAISE EXCEPTION 'tipo inventado passou'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'atraso_rota', 'at', ontem, 'note', repeat('a', 301))) NOT LIKE 'A observação%' THEN RAISE EXCEPTION 'observação longa passou'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'atraso_rota', 'at', ontem, 'note', repeat('ã', 300))) <> 'passou' THEN RAISE EXCEPTION '300 letras recusadas'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'passou_cidade', 'at', ontem)) NOT LIKE 'Informe a cidade%' THEN RAISE EXCEPTION 'passou por cidade sem cidade'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'atraso_rota', 'at', ontem, 'city', 'X', 'state', 'ZZ')) NOT LIKE 'Estado%' THEN RAISE EXCEPTION 'UF inválida passou'; END IF;
  IF t_fails(s_code, 'add', jsonb_build_object('type', 'tentativa_entrega', 'at', ontem)) NOT LIKE 'Escolha o motivo%' THEN RAISE EXCEPTION 'tentativa sem motivo'; END IF;
  j := shipment_manual_update(s_code, 'add', jsonb_build_object('type', 'produto_reposicao', 'at', ontem, 'city', 'Contagem', 'state', 'MG'));
  IF (SELECT i->'city' FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = j->>'changed_id') <> 'null'::jsonb THEN RAISE EXCEPTION 'grupo B guardou cidade'; END IF;

  -- 4) editar e apagar UMA sem afetar as outras; duas pessoas não se atropelam (cada ação mexe em um item)
  j := shipment_manual_update(s_code, 'edit', jsonb_build_object('id', b, 'type', 'correcao_rota', 'at', '2026-12-21T12:00:00Z', 'city', 'Betim', 'state', 'MG', 'note', 'Voltou pra rota'));
  IF (SELECT i->>'type' || '|' || (i->>'city') || '|' || (i->>'created_by_name') || '|' || (i->>'updated_by_name') FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = b) <> 'correcao_rota|Betim|Ana|Bia'
     OR (SELECT i->>'city' FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = a) <> 'Belo Horizonte' THEN RAISE EXCEPTION 'edição: %', j; END IF;
  PERFORM set_config('test.uid', ana::text, true);
  j := shipment_manual_update(s_code, 'delete', jsonb_build_object('id', a));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = a) OR jsonb_array_length(j->'updates') <> 4
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = c) THEN RAISE EXCEPTION 'exclusão: %', j; END IF;
  IF jsonb_array_length(shipment_manual_update(s_code, 'delete', jsonb_build_object('id', a))->'updates') <> 4 THEN RAISE EXCEPTION 'apagar duas vezes mudou a lista'; END IF;
  IF t_fails(s_code, 'edit', jsonb_build_object('id', a, 'type', 'atraso_rota', 'at', ontem)) NOT LIKE 'Essa atualização já foi apagada%' THEN RAISE EXCEPTION 'editou item apagado'; END IF;
  -- histórico: quem criou, editou e apagou
  IF (SELECT string_agg(action || ':' || actor_name, ',' ORDER BY at) FROM shipment_manual_update_log WHERE item_id IN (a, b)) <> 'criou:Ana,criou:Ana,editou:Bia,apagou:Ana'
     OR jsonb_array_length(j->'log') <> 7 THEN RAISE EXCEPTION 'histórico: %', (SELECT string_agg(action || ':' || actor_name, ',' ORDER BY at) FROM shipment_manual_update_log); END IF;
  -- nada do rastreio real mudou
  IF frozen <> (SELECT md5(row(real_tracking_code, real_events, stage, stage_history, delivered_at)::text) FROM shipment_simulations WHERE sale_id = s_code) THEN RAISE EXCEPTION 'rastreio real foi alterado'; END IF;

  -- 5) sem código e sem confirmação: grupo A bloqueado no servidor, grupo B liberado; aviso antigo continua e pode ser corrigido
  j := shipment_manual_update(s_child, 'get');   -- pedido unificado cai no principal
  IF (j->>'released')::boolean OR j->>'block_reason' <> 'sem_saida' OR j->>'tracking_code' <> 'BC-2' OR j->'updates'->0->>'id' <> 'old-1' THEN RAISE EXCEPTION 'estado sem saída: %', j; END IF;
  r := t_fails(s_plain, 'add', jsonb_build_object('type', 'extraviado', 'at', ontem));
  IF r NOT LIKE 'Esse tipo só vale para pedido que já saiu%' THEN RAISE EXCEPTION 'grupo A sem saída: %', r; END IF;
  IF t_fails(s_plain, 'add', jsonb_build_object('type', 'passou_cidade', 'at', ontem, 'city', 'Contagem')) NOT LIKE 'Esse tipo só vale%' THEN RAISE EXCEPTION 'cidade sem saída passou'; END IF;
  IF t_fails(s_plain, 'edit', jsonb_build_object('id', 'old-1', 'type', 'atraso_rota', 'at', ontem, 'city', 'Contagem')) NOT LIKE 'Esse tipo só vale%' THEN RAISE EXCEPTION 'cidade em aviso antigo sem saída passou'; END IF;
  IF t_fails(s_plain, 'edit', jsonb_build_object('id', 'old-1', 'type', 'extraviado', 'at', ontem)) NOT LIKE 'Esse tipo só vale%' THEN RAISE EXCEPTION 'troca para outro tipo A sem saída passou'; END IF;
  j := shipment_manual_update(s_plain, 'edit', jsonb_build_object('id', 'old-1', 'type', 'atraso_rota', 'at', '2026-11-28T13:45:00Z', 'note', 'Chuva na estrada'));
  IF j->'updates'->0->>'at' <> '2026-11-28T13:45:00.000Z' OR j->'updates'->0->>'note' <> 'Chuva na estrada' THEN RAISE EXCEPTION 'aviso antigo não editou: %', j; END IF;
  j := shipment_manual_update(s_child, 'add', jsonb_build_object('type', 'atraso_separacao', 'at', ontem));
  IF jsonb_array_length(j->'updates') <> 2 OR (SELECT jsonb_array_length(incidents) FROM shipment_simulations WHERE id = sh) <> 2 THEN RAISE EXCEPTION 'grupo B sem saída / unificado: %', j; END IF;

  -- 6) confirmação de saída libera; é pedida uma vez e guarda como, quem e quando
  IF t_fails(s_plain, 'confirm_shipped', '{"method":"pombo"}') NOT LIKE 'Escolha como%' THEN RAISE EXCEPTION 'forma inventada passou'; END IF;
  j := shipment_manual_update(s_plain, 'confirm_shipped', '{"method":"mototaxi"}');
  IF NOT (j->>'released')::boolean OR j->'shipped_confirmation'->>'method' <> 'mototaxi' OR j->'shipped_confirmation'->>'by_name' <> 'Ana' OR (j->'shipped_confirmation'->>'by')::uuid <> ana THEN RAISE EXCEPTION 'confirmação: %', j; END IF;
  PERFORM set_config('test.uid', bia::text, true);
  j := shipment_manual_update(s_plain, 'confirm_shipped', '{"method":"onibus"}');
  IF j->'shipped_confirmation'->>'method' <> 'mototaxi' OR j->'shipped_confirmation'->>'by_name' <> 'Ana' THEN RAISE EXCEPTION 'confirmação foi sobrescrita'; END IF;
  j := shipment_manual_update(s_plain, 'add', jsonb_build_object('type', 'passou_cidade', 'at', ontem, 'city', 'Ipatinga', 'state', 'MG'));
  IF jsonb_array_length(j->'updates') <> 3 THEN RAISE EXCEPTION 'grupo A com confirmação: %', j; END IF;
  IF (SELECT stage FROM shipment_simulations WHERE id = sh) <> 'enviado' OR (SELECT delivered_at FROM shipment_simulations WHERE id = sh) IS NOT NULL THEN RAISE EXCEPTION 'etapa/entrega mudou'; END IF;

  -- 7) venda cancelada sem código: nem grupo A nem confirmação; grupo B continua
  j := shipment_manual_update(s_cancel, 'get');
  IF (j->>'released')::boolean OR j->>'block_reason' <> 'cancelada' THEN RAISE EXCEPTION 'estado cancelada: %', j; END IF;
  IF t_fails(s_cancel, 'confirm_shipped', '{"method":"mototaxi"}') NOT LIKE 'Venda cancelada%' THEN RAISE EXCEPTION 'confirmação em cancelada passou'; END IF;
  IF t_fails(s_cancel, 'add', jsonb_build_object('type', 'voltando_loja', 'at', ontem)) NOT LIKE 'Venda cancelada%' THEN RAISE EXCEPTION 'grupo A em cancelada passou'; END IF;
  IF t_fails(s_cancel, 'add', jsonb_build_object('type', 'cancelado', 'at', ontem)) <> 'passou' THEN RAISE EXCEPTION 'grupo B em cancelada recusado'; END IF;
  -- confirmada e DEPOIS cancelada, sem código: volta a bloquear
  UPDATE pos_sales SET status_cancelamento = 'cancelado' WHERE id = s_plain;
  IF t_fails(s_plain, 'add', jsonb_build_object('type', 'extraviado', 'at', ontem)) NOT LIKE 'Venda cancelada%' THEN RAISE EXCEPTION 'cancelada depois da confirmação passou'; END IF;
  UPDATE pos_sales SET status_cancelamento = 'ativo' WHERE id = s_plain;

  -- 8) tela antiga regrava a lista inteira: não apaga as atualizações novas nem forja confirmação
  UPDATE shipment_simulations SET incidents = '[{"id":"leg-9","type":"greve_correios","at":"2026-12-29T10:00:00.000Z"},{"id":"x","type":"passou_cidade","at":"2026-12-29T11:00:00.000Z","city":"Forjada"}]',
     incident_type = 'greve_correios', shipped_confirmation = '{"method":"forjada"}' WHERE sale_id = s_code;
  j := shipment_manual_update(s_code, 'get');
  IF jsonb_array_length(j->'updates') <> 5 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = c)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'updates') i WHERE i->>'id' = 'leg-9') OR EXISTS (SELECT 1 FROM jsonb_array_elements(j->'updates') i WHERE i->>'city' = 'Forjada')
     OR j->'shipped_confirmation' <> 'null'::jsonb OR (SELECT incident_at FROM shipment_simulations WHERE sale_id = s_code) <> (SELECT max((i->>'at')::timestamptz) FROM jsonb_array_elements(j->'updates') i)
  THEN RAISE EXCEPTION 'escrita direta: %', j; END IF;
  -- a tela antiga ainda remove um aviso antigo
  UPDATE shipment_simulations SET incidents = '[]' WHERE sale_id = s_code;
  IF jsonb_array_length(shipment_manual_update(s_code, 'get')->'updates') <> 4 THEN RAISE EXCEPTION 'tela antiga não removeu o aviso antigo'; END IF;
  -- outras gravações (sincronização do rastreio) não passam pela trava
  UPDATE shipment_simulations SET real_events = '[]', stage = 'entregue' WHERE sale_id = s_code;

  IF has_function_privilege('anon', 'shipment_manual_update(uuid,text,jsonb)', 'EXECUTE') OR has_table_privilege('anon', 'shipment_manual_update_log', 'SELECT')
     OR has_table_privilege('authenticated', 'shipment_manual_update_log', 'INSERT') THEN RAISE EXCEPTION 'permissões abertas'; END IF;
  RAISE NOTICE 'OK: atualizações manuais do acompanhamento';
END $$;
ROLLBACK;
