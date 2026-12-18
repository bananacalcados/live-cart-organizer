\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-0000000000aa'::uuid $$;
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
CREATE FUNCTION parse_tracking_input(t text) RETURNS TABLE(code text, carrier text, url text) LANGUAGE sql AS $$ SELECT split_part(t,'/',2), NULL::text, NULL::text $$;
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid DEFAULT '00000000-0000-0000-0000-00000000000b', expedition_stage text DEFAULT 'conferencia', updated_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(), payment_details jsonb DEFAULT '{}', sale_type text DEFAULT 'live', status text DEFAULT 'paid', status_cancelamento text DEFAULT 'ativo', expedition_deleted_at timestamptz,
  expedition_group_id uuid, expedition_finished_at timestamptz, expedition_waiting_products boolean DEFAULT false, shipping_carrier text, tracking_carrier text, tracking_code text, tracking_url text, delivery_days text,
  courier_name text, customer_name text, customer_phone text, phone_suffix8 text GENERATED ALWAYS AS (right(regexp_replace(coalesce(customer_phone,''),'\D','','g'),8)) STORED, total numeric DEFAULT 100,
  source_order_id uuid, external_source text);
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, product_name text DEFAULT 'Tenis', barcode text, quantity numeric DEFAULT 1, expedition_conference_qty numeric DEFAULT 0,
  expedition_waiting_qty numeric DEFAULT 0, expedition_completed_qty numeric DEFAULT 0, expedition_picked_qty numeric DEFAULT 0);
CREATE TABLE pos_expedition_checks(sale_id uuid, sale_item_id uuid, barcode text, scanned boolean, feet_ok boolean, has_defect boolean);
\ir expeditionShipmentGuards.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado: ' || SQLERRM; END $$;
-- Monta a chamada como a tela faz: fotografia das vendas e dos itens informados.
CREATE FUNCTION t_call(p_sales uuid[], p_items uuid[], p_mode text, p_target text, p_ship jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pos_expedition_transition(
    (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'stage', s.expedition_stage)) FROM pos_sales s WHERE s.id = ANY(p_sales)), p_mode, p_target,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'total_qty', i.quantity, 'qty', CASE WHEN p_mode='waiting' THEN i.expedition_waiting_qty ELSE greatest(i.expedition_conference_qty, 1) END,
      'conference', i.expedition_conference_qty, 'waiting', i.expedition_waiting_qty, 'completed', i.expedition_completed_qty, 'picked', i.expedition_picked_qty, 'scanned', true, 'feet_ok', true)) FROM pos_sale_items i WHERE i.id = ANY(p_items)), '[]'::jsonb),
    p_ship, now()) $$;
CREATE FUNCTION t_finish(p_sales uuid[], p_items uuid[], p_trk text, p_partial text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE ship jsonb := jsonb_build_object('carrier','Correios PAC','tracking_carrier','Correios','tracking',p_trk);
BEGIN
  IF p_partial IS NOT NULL THEN ship := ship || jsonb_build_object('partial', p_partial::boolean); END IF;
  PERFORM t_call(p_sales, p_items, 'finish', NULL, ship); RETURN 'passou';
EXCEPTION WHEN others THEN RETURN 'bloqueado: ' || SQLERRM; END $$;
CREATE FUNCTION t_sale(p_name text, p_group uuid DEFAULT NULL, p_phone text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO pos_sales(customer_name, expedition_group_id, customer_phone, source_order_id) VALUES (p_name, p_group, p_phone, gen_random_uuid()) RETURNING id $$;
CREATE FUNCTION t_item(p_sale uuid, p_conf numeric, p_wait numeric DEFAULT 0, p_qty numeric DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO pos_sale_items(sale_id, quantity, expedition_conference_qty, expedition_waiting_qty, expedition_picked_qty) VALUES (p_sale, p_qty, p_conf, p_wait, p_conf + p_wait) RETURNING id $$;
CREATE FUNCTION t_state(p_sale uuid) RETURNS text LANGUAGE sql AS $$ SELECT expedition_stage || '|' || coalesce(tracking_code,'sem rastreio') || '|' || CASE WHEN expedition_finished_at IS NULL THEN 'aberta' ELSE 'finalizada' END FROM pos_sales WHERE id = p_sale $$;

DO $$ DECLARE g uuid := gen_random_uuid(); g2 uuid := gen_random_uuid(); a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; h uuid; k uuid;
  ia uuid; ib uuid; ic uuid; id_ uuid; ie1 uuid; ie2 uuid; if1 uuid; if2 uuid; ih uuid; ik uuid; x uuid; BEGIN
  -- 1) Grupo de 2 vendas concluído bipando só uma → recusado; nada muda.
  a := t_sale('Ana', g); b := t_sale('Ana', g); ia := t_item(a, 1); ib := t_item(b, 1);
  INSERT INTO results VALUES ('grupo_so_uma', t_finish(ARRAY[a], ARRAY[ia], 'AA111111111BR'));
  INSERT INTO results VALUES ('grupo_so_uma_estado', t_state(a) || ' / ' || t_state(b));
  -- 2) Grupo completo → as duas concluídas com o mesmo rastreio.
  INSERT INTO results VALUES ('grupo_completo', t_finish(ARRAY[a,b], ARRAY[ia,ib], ' aa111111111br '));
  INSERT INTO results VALUES ('grupo_completo_estado', t_state(a) || ' / ' || t_state(b));
  -- 3) Lote misto com envio parcial explícito: C sai inteira, D fica aguardando sem rastreio.
  c := t_sale('Bia', g2); d := t_sale('Bia', g2); ic := t_item(c, 1); id_ := t_item(d, 0, 1);
  UPDATE pos_sales SET tracking_code = 'BB222222222BR' WHERE id IN (c, d); -- etiqueta gerada para o grupo antes de conferir
  INSERT INTO results VALUES ('parcial_sem_confirmar', t_finish(ARRAY[c,d], ARRAY[ic], 'BB222222222BR', 'false'));
  INSERT INTO results VALUES ('parcial_confirmado', t_finish(ARRAY[c,d], ARRAY[ic], 'BB222222222BR', 'true'));
  INSERT INTO results VALUES ('parcial_estado', t_state(c) || ' / ' || t_state(d));
  PERFORM t_call(ARRAY[d], ARRAY[id_], 'waiting', 'conferencia', '{}');
  INSERT INTO results VALUES ('grupo_restante_mesma_etiqueta', t_finish(ARRAY[d], ARRAY[id_], 'BB222222222BR'));
  INSERT INTO results VALUES ('grupo_restante_etiqueta_nova', t_finish(ARRAY[d], ARRAY[id_], 'BB999999999BR'));
  INSERT INTO results VALUES ('grupo_restante_estado', t_state(d) || '|' || (SELECT count(*) FROM pos_expedition_events WHERE sale_id = c AND kind = 'partial_shipment'));
  -- 3b) Venda com um item pronto e outro aguardando: o que saiu registra o envio; o restante exige etiqueta nova.
  f := t_sale('Duda'); if1 := t_item(f, 1); if2 := t_item(f, 0, 1);
  INSERT INTO results VALUES ('parcial_mesma_venda', t_finish(ARRAY[f], ARRAY[if1], 'DD444444444BR', 'true'));
  INSERT INTO results VALUES ('parcial_mesma_venda_estado', t_state(f) || '|' || (SELECT count(*) FROM pos_expedition_events WHERE sale_id = f AND kind = 'partial_shipment'));
  PERFORM t_call(ARRAY[f], ARRAY[if2], 'waiting', 'conferencia', '{}');
  INSERT INTO results VALUES ('restante_mesma_etiqueta', t_finish(ARRAY[f], ARRAY[if2], 'dd444444444br'));
  INSERT INTO results VALUES ('restante_etiqueta_nova', t_finish(ARRAY[f], ARRAY[if2], 'DD555555555BR'));
  INSERT INTO results VALUES ('restante_estado', t_state(f));
  -- 4) Item ainda na separação (nem conferido, nem aguardando) → recusado.
  e := t_sale('Cida'); ie1 := t_item(e, 1); ie2 := t_item(e, 0, 0);
  INSERT INTO results VALUES ('item_fora_da_conferencia', t_finish(ARRAY[e], ARRAY[ie1], 'CC333333333BR'));
  INSERT INTO results VALUES ('item_fora_estado', t_state(e) || '|' || (SELECT expedition_completed_qty FROM pos_sale_items WHERE id = ie1));
  -- 5) Rastreio repetido em outra cliente → recusado com o nome; edição manual também.
  h := t_sale('Eva'); ih := t_item(h, 1);
  INSERT INTO results VALUES ('rastreio_repetido', t_finish(ARRAY[h], ARRAY[ih], 'AA111111111BR'));
  INSERT INTO results VALUES ('rastreio_repetido_manual', t_try(format('UPDATE pos_sales SET tracking_code=%L WHERE id=%L', 'aa111111111br', h)));
  INSERT INTO results VALUES ('rastreio_novo', t_finish(ARRAY[h], ARRAY[ih], 'EE666666666BR'));
  INSERT INTO results VALUES ('rastreio_regravado_igual', t_try(format('UPDATE pos_sales SET tracking_code=%L WHERE id=%L', 'AA111111111BR', a)));
  -- 6) Reabrir envio concluído: concluídos voltam para a conferência, com registro de quem/quando.
  PERFORM t_call(ARRAY[h], ARRAY[]::uuid[], 'bulk_back', 'conferencia', '{}');
  INSERT INTO results VALUES ('reabrir', t_state(h) || '|' || (SELECT expedition_conference_qty || '/' || expedition_completed_qty FROM pos_sale_items WHERE id = ih)
    || '|' || (SELECT count(*) || ':' || (max(created_by::text) IS NOT NULL) FROM pos_expedition_events WHERE sale_id = h AND kind = 'reopen'));
  -- 7) Venda toda concluída não é arrastada para etapa aberta por causa de outra do lote.
  k := t_sale('Gil'); ik := t_item(k, 0, 0); UPDATE pos_sale_items SET expedition_completed_qty = 1 WHERE id = ik; UPDATE pos_sales SET expedition_stage='separacao' WHERE id IN (k, e);
  PERFORM t_call(ARRAY[k, e], ARRAY[ie2], 'items', 'conferencia', '{}');
  INSERT INTO results VALUES ('nao_arrasta_concluida', (SELECT expedition_stage FROM pos_sales WHERE id = k) || ' / ' || (SELECT expedition_stage FROM pos_sales WHERE id = e));
  -- 8) Criação dupla em poucos segundos → uma venda só; valor diferente ou cliente diferente passa; chave repetida não entra.
  INSERT INTO pos_sales(customer_name, customer_phone, total, sale_type, payment_details) VALUES ('Lia', '(33) 99911-2233', 59.99, 'physical', '{"link_origin":"pdv_venda"}');
  INSERT INTO results VALUES ('venda_em_dobro', t_try($q$INSERT INTO pos_sales(customer_name, customer_phone, total, sale_type, payment_details) VALUES ('Lia', '5533999112233', 59.99, 'physical', '{"link_origin":"pdv_venda"}')$q$));
  INSERT INTO results VALUES ('venda_outro_valor', t_try($q$INSERT INTO pos_sales(customer_name, customer_phone, total, sale_type, payment_details) VALUES ('Lia', '5533999112233', 89.99, 'physical', '{"link_origin":"pdv_venda"}')$q$));
  INSERT INTO results VALUES ('venda_de_pedido_da_live', t_try($q$INSERT INTO pos_sales(customer_name, customer_phone, total, sale_type, source_order_id) VALUES ('Lia', '5533999112233', 59.99, 'physical', gen_random_uuid()), ('Lia', '5533999112233', 59.99, 'physical', gen_random_uuid())$q$));
  INSERT INTO results VALUES ('vendas_total', (SELECT count(*)::text FROM pos_sales WHERE customer_name = 'Lia'));
  INSERT INTO pos_sales(customer_name, creation_key) VALUES ('Mel', 'tentativa-1');
  INSERT INTO results VALUES ('chave_repetida', t_try($q$INSERT INTO pos_sales(customer_name, creation_key) VALUES ('Mel', 'tentativa-1')$q$));
  -- 9) Cancelar venda em conferência com etiqueta → sai da lista; com item já concluído fica; reativada volta para Novo.
  x := t_sale('Nina'); PERFORM t_item(x, 1); UPDATE pos_sales SET tracking_code = 'NN777777777BR' WHERE id = x;
  UPDATE pos_sales SET status = 'cancelled' WHERE id = x;
  INSERT INTO results VALUES ('cancelada_sai', t_state(x));
  UPDATE pos_sales SET status = 'paid' WHERE id = x;
  INSERT INTO results VALUES ('reativada_volta', (SELECT expedition_stage FROM pos_sales WHERE id = x));
  UPDATE pos_sales SET status_cancelamento = 'cancelado' WHERE id = e;
  INSERT INTO results VALUES ('cancelada_pelo_outro_campo_sai', (SELECT expedition_stage FROM pos_sales WHERE id = e));
  x := t_sale('Olga'); PERFORM t_item(x, 1); UPDATE pos_sale_items SET expedition_completed_qty = 1, expedition_conference_qty = 0 WHERE sale_id = x; PERFORM t_item(x, 1);
  UPDATE pos_sales SET status = 'cancelled' WHERE id = x;
  INSERT INTO results VALUES ('cancelada_com_concluido_fica', (SELECT expedition_stage FROM pos_sales WHERE id = x));
  x := (SELECT id FROM pos_sales WHERE customer_name = 'Nina');
  -- Código de cancelada pode ser usado em outro envio.
  UPDATE pos_sales SET status = 'cancelled' WHERE id = x;
  INSERT INTO results VALUES ('codigo_de_cancelada_livre', t_try(format('UPDATE pos_sales SET tracking_code=%L WHERE id=%L', 'NN777777777BR', k)));
END $$;
INSERT INTO results VALUES ('funcoes_fechadas', (SELECT string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'EXECUTE'), ',' ORDER BY p.proname) FROM pg_proc p WHERE p.proname IN ('_expedition_open_group_siblings','_expedition_log_event')));
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
