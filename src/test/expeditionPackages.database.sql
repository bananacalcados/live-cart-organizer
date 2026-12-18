\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-0000000000aa'::uuid $$;
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
CREATE FUNCTION parse_tracking_input(t text) RETURNS TABLE(code text, carrier text, url text) LANGUAGE sql AS $$ SELECT split_part(t,'/',2), NULL::text, NULL::text $$;
CREATE TABLE profiles(user_id uuid, display_name text);
INSERT INTO profiles VALUES ('00000000-0000-0000-0000-0000000000aa', 'Rafaela');
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid DEFAULT '00000000-0000-0000-0000-00000000000b', expedition_stage text DEFAULT 'conferencia', updated_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(), payment_details jsonb DEFAULT '{}', sale_type text DEFAULT 'live', status text DEFAULT 'paid', status_cancelamento text DEFAULT 'ativo', expedition_deleted_at timestamptz,
  expedition_group_id uuid, expedition_finished_at timestamptz, expedition_waiting_products boolean DEFAULT false, shipping_carrier text, tracking_carrier text, tracking_code text, tracking_url text, delivery_days text,
  courier_name text, customer_name text, customer_phone text, phone_suffix8 text GENERATED ALWAYS AS (right(regexp_replace(coalesce(customer_phone,''),'\D','','g'),8)) STORED, total numeric DEFAULT 100,
  source_order_id uuid, external_source text);
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, product_name text DEFAULT 'Tenis', variant_name text DEFAULT 'Preto', size text DEFAULT '36', sku text DEFAULT 'SKU1', barcode text, quantity numeric DEFAULT 1, expedition_conference_qty numeric DEFAULT 0,
  expedition_waiting_qty numeric DEFAULT 0, expedition_completed_qty numeric DEFAULT 0, expedition_picked_qty numeric DEFAULT 0);
CREATE TABLE pos_expedition_checks(sale_id uuid, sale_item_id uuid, barcode text, scanned boolean, feet_ok boolean, has_defect boolean);
CREATE TABLE correios_shipments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, sale_ids uuid[] DEFAULT '{}', codigo_objeto text, status text DEFAULT 'criada', created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX correios_shipments_one_active_per_sale ON correios_shipments(sale_id) WHERE status <> ALL (ARRAY['cancelada','erro']);
CREATE TABLE shipment_simulations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, merged_into_id uuid, real_tracking_code text, real_carrier text, real_service_code text, real_events jsonb DEFAULT '[]',
  delivered_at timestamptz, delivered_source text, last_real_sync timestamptz, stage text DEFAULT 'em_separacao', status text DEFAULT 'active');
\ir expeditionShipmentGuards.migration.sql
\ir expeditionShipmentGuards.fix1.migration.sql
\ir expeditionPackages.migration.sql
\ir expeditionPackages.rpc.migration.sql
\ir expeditionPackages.fix1.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado: ' || SQLERRM; END $$;
CREATE FUNCTION t_call(p_sales uuid[], p_items uuid[], p_mode text, p_target text, p_ship jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pos_expedition_transition(
    (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'stage', s.expedition_stage)) FROM pos_sales s WHERE s.id = ANY(p_sales)), p_mode, p_target,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'total_qty', i.quantity, 'qty', CASE WHEN p_mode='waiting' THEN i.expedition_waiting_qty ELSE greatest(i.expedition_conference_qty, 1) END,
      'conference', i.expedition_conference_qty, 'waiting', i.expedition_waiting_qty, 'completed', i.expedition_completed_qty, 'picked', i.expedition_picked_qty, 'scanned', true, 'feet_ok', true)) FROM pos_sale_items i WHERE i.id = ANY(p_items)), '[]'::jsonb),
    p_ship, now()) $$;
CREATE FUNCTION t_finish(p_sales uuid[], p_items uuid[], p_trk text, p_partial text DEFAULT NULL, p_carrier text DEFAULT 'Correios PAC') RETURNS text LANGUAGE plpgsql AS $$
DECLARE ship jsonb := jsonb_build_object('carrier',p_carrier,'tracking_carrier',split_part(p_carrier,' ',1),'tracking',p_trk);
BEGIN
  IF p_partial IS NOT NULL THEN ship := ship || jsonb_build_object('partial', p_partial::boolean); END IF;
  PERFORM t_call(p_sales, p_items, 'finish', NULL, ship); RETURN 'passou';
EXCEPTION WHEN others THEN RETURN 'bloqueado: ' || SQLERRM; END $$;
CREATE FUNCTION t_sale(p_name text, p_group uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO pos_sales(customer_name, expedition_group_id, source_order_id) VALUES (p_name, p_group, gen_random_uuid()) RETURNING id $$;
CREATE FUNCTION t_item(p_sale uuid, p_conf numeric, p_wait numeric DEFAULT 0, p_name text DEFAULT 'Tenis') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO pos_sale_items(sale_id, product_name, quantity, expedition_conference_qty, expedition_waiting_qty, expedition_picked_qty) VALUES (p_sale, p_name, 1, p_conf, p_wait, p_conf + p_wait) RETURNING id $$;
CREATE FUNCTION t_state(p_sale uuid) RETURNS text LANGUAGE sql AS $$ SELECT expedition_stage || '|' || coalesce(tracking_code,'sem rastreio') || '|' || CASE WHEN expedition_finished_at IS NULL THEN 'aberta' ELSE 'finalizada' END FROM pos_sales WHERE id = p_sale $$;
-- Pacotes da venda, na ordem: "1:CODIGO:produtos:quem".
CREATE FUNCTION t_pkgs(p_sale uuid) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(k.seq || ':' || coalesce(k.tracking_code,'sem codigo') || ':' || (SELECT string_agg(i->>'name', '+' ORDER BY i->>'name') FROM jsonb_array_elements(k.items) i) || ':' || coalesce(k.shipped_by_name,'?'), ' / ' ORDER BY k.seq), 'nenhum')
  FROM pos_sale_packages k WHERE k.sale_id = p_sale $$;

DO $$ DECLARE g uuid := gen_random_uuid(); a uuid; b uuid; c uuid; d uuid; e uuid; z uuid;
  ia1 uuid; ia2 uuid; ib1 uuid; ib2 uuid; ic uuid; ie1 uuid; ie2 uuid; iz uuid; s1 uuid; s2 uuid; sim uuid; BEGIN
  -- 0) Envio que sai inteiro não cria histórico de pacotes.
  z := t_sale('Zeca'); iz := t_item(z, 1);
  INSERT INTO results VALUES ('envio_inteiro', t_finish(ARRAY[z], ARRAY[iz], 'ZZ000000000BR', 'false'));
  INSERT INTO results VALUES ('envio_inteiro_pacotes', t_pkgs(z));

  -- 1) Parcial de 2 itens: 1º pacote com o código A (etiqueta dos Correios emitida antes).
  a := t_sale('Ana'); ia1 := t_item(a, 1, 0, 'Sandalia'); ia2 := t_item(a, 0, 1, 'Bota');
  INSERT INTO correios_shipments(sale_id, sale_ids, codigo_objeto, status) VALUES (a, ARRAY[a], 'AA111111111BR', 'rotulo_emitido') RETURNING id INTO s1;
  INSERT INTO shipment_simulations(sale_id, real_tracking_code, real_carrier, real_events, delivered_at, stage, status)
    VALUES (a, 'AA111111111BR', 'Correios', '[{"description":"Objeto postado"}]', NULL, 'enviado', 'active') RETURNING id INTO sim;
  UPDATE pos_sales SET tracking_code = 'AA111111111BR' WHERE id = a;
  -- Antes do envio parcial, não existe segunda etiqueta ativa para o mesmo pedido.
  INSERT INTO results VALUES ('segunda_etiqueta_antes_do_parcial', t_try(format('INSERT INTO correios_shipments(sale_id, sale_ids, codigo_objeto) VALUES (%L, ARRAY[%L]::uuid[], %L)', a, a, 'XX000000000BR')));
  INSERT INTO results VALUES ('parcial', t_finish(ARRAY[a], ARRAY[ia1], 'AA111111111BR', 'true'));
  INSERT INTO results VALUES ('parcial_estado', t_state(a));
  INSERT INTO results VALUES ('parcial_pacotes', t_pkgs(a));
  INSERT INTO results VALUES ('etiqueta_1_guardada', (SELECT (dispatched_at IS NOT NULL)::text || '|' || status || '|' || package_seq FROM correios_shipments WHERE id = s1));
  -- A cliente recebe o 1º pacote antes de o 2º sair.
  UPDATE shipment_simulations SET delivered_at = now(), stage = 'entregue', status = 'delivered', real_events = '[{"description":"Objeto postado"},{"description":"Objeto entregue"}]' WHERE id = sim;

  -- 2) Etiqueta do restante: nova pré-postagem (código B) sem cancelar a primeira.
  INSERT INTO results VALUES ('segunda_etiqueta', t_try(format('INSERT INTO correios_shipments(sale_id, sale_ids, codigo_objeto, status) VALUES (%L, ARRAY[%L]::uuid[], %L, %L)', a, a, 'BB222222222BR', 'rotulo_emitido')));
  SELECT id INTO s2 FROM correios_shipments WHERE codigo_objeto = 'BB222222222BR';
  UPDATE pos_sales SET tracking_code = 'BB222222222BR' WHERE id = a; -- a etiqueta nova grava o código no pedido
  INSERT INTO results VALUES ('terceira_etiqueta_aberta', t_try(format('INSERT INTO correios_shipments(sale_id, sale_ids, codigo_objeto) VALUES (%L, ARRAY[%L]::uuid[], %L)', a, a, 'XX000000001BR')));

  -- 6) Cancelar a pré-postagem do 2º pacote não apaga o código do 1º.
  INSERT INTO results VALUES ('cancelar_etiqueta_1', t_try(format('SELECT correios_shipment_cancel_tracking(%L)', s1)));
  PERFORM correios_shipment_cancel_tracking(s2);
  INSERT INTO results VALUES ('cancelar_etiqueta_2', (SELECT coalesce(tracking_code,'sem rastreio') FROM pos_sales WHERE id = a) || '|' || t_pkgs(a));
  UPDATE pos_sales SET tracking_code = 'BB222222222BR' WHERE id = a; -- o teste segue com a etiqueta B valendo

  -- 3) Concluir o restante: com A é recusado; com B conclui. A venda só fica concluída depois do 2º pacote.
  PERFORM t_call(ARRAY[a], ARRAY[ia2], 'waiting', 'conferencia', '{}');
  INSERT INTO results VALUES ('restante_com_A', t_finish(ARRAY[a], ARRAY[ia2], 'aa111111111br'));
  INSERT INTO results VALUES ('restante_com_A_estado', t_state(a));
  INSERT INTO results VALUES ('restante_com_B', t_finish(ARRAY[a], ARRAY[ia2], 'BB222222222BR', 'false'));
  INSERT INTO results VALUES ('restante_estado', t_state(a));
  INSERT INTO results VALUES ('restante_pacotes', t_pkgs(a));
  INSERT INTO results VALUES ('etiqueta_2_guardada', (SELECT (dispatched_at IS NOT NULL)::text || '|' || package_seq FROM correios_shipments WHERE id = s2));

  -- 4) Rastreio dos dois pacotes: o acompanhamento passa a seguir B e o histórico de A fica guardado no 1º pacote.
  INSERT INTO results VALUES ('acompanhamento', (SELECT real_tracking_code || '|' || stage || '|' || status || '|' || (delivered_at IS NULL)::text || '|' || jsonb_array_length(real_events) FROM shipment_simulations WHERE id = sim));
  INSERT INTO results VALUES ('pacote_1_rastreio', (SELECT tracking_code || '|' || jsonb_array_length(real_events) || '|' || (delivered_at IS NOT NULL)::text FROM pos_sale_packages WHERE sale_id = a AND seq = 1));

  -- O código de um pacote já enviado não pode ir para outra cliente, mesmo depois de o pedido passar a mostrar B.
  c := t_sale('Carla'); ic := t_item(c, 1);
  INSERT INTO results VALUES ('codigo_do_pacote_1_em_outra', t_try(format('UPDATE pos_sales SET tracking_code=%L WHERE id=%L', 'aa111111111br', c)));

  -- 5) Grupo de 2 vendas: a segunda vai inteira no 2º pacote e recebe só B.
  b := t_sale('Bia', g); d := t_sale('Bia', g); ib1 := t_item(b, 1, 0, 'Rasteira'); ib2 := t_item(b, 0, 1, 'Scarpin'); ie1 := t_item(d, 0, 1, 'Mule');
  INSERT INTO results VALUES ('grupo_parcial', t_finish(ARRAY[b,d], ARRAY[ib1], 'JT888031119705', 'true', 'J&T Express'));
  INSERT INTO results VALUES ('grupo_parcial_estado', t_state(b) || ' / ' || t_state(d));
  PERFORM t_call(ARRAY[b,d], ARRAY[ib2,ie1], 'waiting', 'conferencia', '{}');
  INSERT INTO results VALUES ('grupo_restante_com_A', t_finish(ARRAY[b,d], ARRAY[ib2,ie1], 'JT888031119705', NULL, 'J&T Express'));
  INSERT INTO results VALUES ('grupo_restante_com_B', t_finish(ARRAY[b,d], ARRAY[ib2,ie1], 'JT888031119999', 'false', 'J&T Express'));
  INSERT INTO results VALUES ('grupo_restante_estado', t_state(b) || ' / ' || t_state(d));
  INSERT INTO results VALUES ('grupo_pacotes', t_pkgs(b) || ' || ' || t_pkgs(d));

  -- Leitura da lista: a venda que foi inteira no 2º pacote enxerga os dois pacotes do envio.
  INSERT INTO results VALUES ('leitura_do_envio', (SELECT string_agg(seq || ':' || tracking_code, ',' ORDER BY seq, sale_id) FROM expedition_shipment_packages(ARRAY[d])));
  INSERT INTO results VALUES ('leitura_sem_pacote', (SELECT count(*)::text FROM expedition_shipment_packages(ARRAY[z, c])));
  -- 7) Três pacotes: o código do 2º também não pode ser reaproveitado no 3º.
  e := t_sale('Eva'); ie1 := t_item(e, 1, 0, 'P1'); ie2 := t_item(e, 0, 1, 'P2'); iz := t_item(e, 0, 1, 'P3');
  PERFORM t_finish(ARRAY[e], ARRAY[ie1], 'EE000000001BR', 'true');
  PERFORM t_call(ARRAY[e], ARRAY[ie2], 'waiting', 'conferencia', '{}');
  PERFORM t_finish(ARRAY[e], ARRAY[ie2], 'EE000000002BR', 'true');
  PERFORM t_call(ARRAY[e], ARRAY[iz], 'waiting', 'conferencia', '{}');
  INSERT INTO results VALUES ('terceiro_com_codigo_do_segundo', t_finish(ARRAY[e], ARRAY[iz], 'EE000000002BR'));
  INSERT INTO results VALUES ('terceiro_pacote', t_finish(ARRAY[e], ARRAY[iz], 'EE000000003BR'));
  INSERT INTO results VALUES ('tres_pacotes', t_state(e) || ' :: ' || t_pkgs(e));
  -- 8) Reabrir um envio de 2 pacotes já concluído: volta para a conferência e conclui de novo com o próprio código.
  PERFORM t_call(ARRAY[a], ARRAY[]::uuid[], 'bulk_back', 'conferencia', '{}');
  INSERT INTO results VALUES ('reaberto', t_state(a) || '|' || t_pkgs(a) || '|' || (SELECT (dispatched_at IS NULL)::text FROM correios_shipments WHERE id = s2) || '|' || (SELECT (dispatched_at IS NOT NULL)::text FROM correios_shipments WHERE id = s1) || '|' || (SELECT count(*) FROM pos_expedition_events WHERE sale_id = a AND kind = 'reopen' AND details ? 'packages_voided'));
  INSERT INTO results VALUES ('reaberto_conclui_com_B', t_finish(ARRAY[a], ARRAY[ia1, ia2], 'BB222222222BR', 'false'));
  INSERT INTO results VALUES ('reaberto_estado', t_state(a) || '|' || t_pkgs(a));
  -- 9) Chamada direta dos registros de pacote, fora da conclusão, é recusada.
  INSERT INTO results VALUES ('registro_direto', t_try(format('SELECT _expedition_record_package(ARRAY[%L]::uuid[], %L::jsonb, %L::jsonb, %L, true)', c, '[]', '{}', 'XX999999999BR')));
  INSERT INTO results VALUES ('desfazer_direto', t_try(format('SELECT _expedition_void_packages(%L)', e)));
END $$;
INSERT INTO results VALUES ('funcoes_fechadas', (SELECT string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'EXECUTE') || ':' || has_function_privilege('authenticated', p.oid, 'EXECUTE'), ',' ORDER BY p.proname) FROM pg_proc p WHERE p.proname IN ('_expedition_record_package','correios_shipment_cancel_tracking')));
INSERT INTO results VALUES ('tabela_fechada', has_table_privilege('anon', 'pos_sale_packages', 'SELECT')::text || '|' || has_table_privilege('authenticated', 'pos_sale_packages', 'INSERT')::text || '|' || (SELECT relrowsecurity::text FROM pg_class WHERE relname = 'pos_sale_packages'));
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
