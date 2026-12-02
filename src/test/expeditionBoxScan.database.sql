\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.ctx(role text, uid uuid); INSERT INTO auth.ctx VALUES ('authenticated', '00000000-0000-0000-0000-0000000000aa');
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT role FROM auth.ctx $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.ctx $$;
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, expedition_stage text DEFAULT 'conferencia', status text DEFAULT 'paid');
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, sku text, barcode text, size text, product_name text, variant_name text, quantity numeric DEFAULT 1,
  expedition_completed_qty numeric DEFAULT 0, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE pos_products(id uuid DEFAULT gen_random_uuid(), name text, variant text, sku text, barcode text, size text);
CREATE TABLE product_variants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku text, gtin text);
CREATE TABLE product_variant_codes(variant_id uuid, code text);
CREATE TABLE expedition_scan_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), flow text, stage text, method text, code_read text, variant_code text,
  variant_id uuid, sale_id uuid, sale_item_id uuid, product_name text, variant_name text, sku text, barcode text, quantity numeric DEFAULT 1, store_id uuid, operator_id uuid DEFAULT auth.uid(), operator_name text,
  CONSTRAINT expedition_scan_log_method_check CHECK (method IN ('x')), CONSTRAINT expedition_scan_log_stage_check CHECK (stage IN ('separacao','embalagem','conferencia')));
CREATE TABLE app_settings(key text PRIMARY KEY, value jsonb);
CREATE TABLE user_roles(user_id uuid, role text);
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
CREATE FUNCTION verify_area_password(a text, p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ok', a = 'expedicao' AND p = 'senha-certa') $$;
\ir ../../supabase/tests/expedition_box_scan_prefix.sql
\ir ../../docs/database/20261202_expedition_box_scan.sql
\ir ../../supabase/tests/expedition_box_scan_suffix.sql
\ir ../../docs/database/20261202_expedition_scan_legacy_validation.sql
CREATE TRIGGER trg_fill_pos_sale_item_size BEFORE INSERT OR UPDATE OF sku, barcode, size ON pos_sale_items FOR EACH ROW EXECUTE FUNCTION fill_pos_sale_item_size();
INSERT INTO pos_products(name, variant, sku, barcode) VALUES ('Samba Pérola Cris','35','100302-PEROLA-35','7893628998780'), ('Samba 2040 Smash Nude/Ouro','35','2040-NUDE-35','7890000000035'), ('Sem etiqueta','U','XX-1','');
CREATE TEMP TABLE results(caso text, resultado text);
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado'; END $$;
DO $$ DECLARE s uuid; s2 uuid; s3 uuid; s4 uuid; i uuid; i3 uuid; r jsonb; BEGIN
  -- Item com código errado (nome do produto) como no pedido da Joyce: casa pelo SKU real.
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s;
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s, '100302-PEROLA-35', 'TenisSambaAdidasLuxoCouroLegítimoCrisPerola/35', 'Samba Pérola Cris') RETURNING id INTO i;
  INSERT INTO results VALUES ('sem_leitura_update_direto', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s)));
  INSERT INTO results VALUES ('sem_leitura_item_direto', t_try(format('UPDATE pos_sale_items SET expedition_completed_qty=1 WHERE id=%L', i)));
  r := expedition_register_scan(ARRAY[s], '7890000000035', 'leitor', 'Ana');
  INSERT INTO results VALUES ('outro_modelo', r->>'status');
  INSERT INTO results VALUES ('outro_modelo_conclui', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s)));
  INSERT INTO results VALUES ('divergencia_registrada', (SELECT count(*)::text||'|'||max(operator_name)||'|'||max(expected_sku) FROM expedition_scan_log WHERE sale_id=s AND validation='divergencia'));
  INSERT INTO results VALUES ('digitado', t_try(format('SELECT expedition_register_scan(ARRAY[%L]::uuid[], ''7893628998780'', ''digitado'')', s)));
  r := expedition_register_scan(ARRAY[s], '7893628998780', 'leitor', 'Ana');
  INSERT INTO results VALUES ('codigo_certo', r->>'status');
  INSERT INTO results VALUES ('repetido', expedition_register_scan(ARRAY[s], '7893628998780', 'leitor', 'Ana')->>'status');
  UPDATE pos_sale_items SET expedition_completed_qty=1 WHERE id=i;
  INSERT INTO results VALUES ('codigo_certo_conclui', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s)));
  -- Item sem código cadastrado: liberação só com senha e papel permitido.
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s3;
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s3, NULL, NULL, 'tamanco massageador') RETURNING id INTO i3;
  INSERT INTO results VALUES ('libera_sem_admin', t_try(format('SELECT expedition_release_unit(%L, ''senha-certa'', ''sem etiqueta na caixa'')', i3)));
  INSERT INTO user_roles VALUES ('00000000-0000-0000-0000-0000000000aa', 'admin');
  INSERT INTO results VALUES ('libera_senha_errada', expedition_release_unit(i3, 'errada', 'sem etiqueta na caixa')->>'status');
  INSERT INTO results VALUES ('libera_sem_motivo', t_try(format('SELECT expedition_release_unit(%L, ''senha-certa'', '''')', i3)));
  INSERT INTO results VALUES ('libera_admin', expedition_release_unit(i3, 'senha-certa', 'sem etiqueta na caixa', 'Matthews')->>'status');
  INSERT INTO results VALUES ('liberado_conclui', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s3)));
  -- Configurável: papel manager liberado só quando a configuração inclui.
  DELETE FROM user_roles; INSERT INTO user_roles VALUES ('00000000-0000-0000-0000-0000000000aa', 'manager');
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s4;
  INSERT INTO pos_sale_items(sale_id, product_name) VALUES (s4, 'brinde') RETURNING id INTO i3;
  INSERT INTO results VALUES ('manager_padrao', t_try(format('SELECT expedition_release_unit(%L, ''senha-certa'', ''sem etiqueta na caixa'')', i3)));
  INSERT INTO app_settings VALUES ('expedition_scan_release', '{"roles":["admin","manager"]}');
  INSERT INTO results VALUES ('manager_configurado', expedition_release_unit(i3, 'senha-certa', 'sem etiqueta na caixa')->>'status');
  -- Falta de estoque trava até resolver pelo botão.
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s2;
  INSERT INTO pos_sale_items(sale_id, sku, product_name) VALUES (s2, '100302-PEROLA-35', 'Samba Pérola Cris') RETURNING id INTO i;
  PERFORM expedition_mark_stock_missing(s2, i, 'não achei na prateleira', 'Ana');
  PERFORM expedition_register_scan(ARRAY[s2], '7893628998780', 'leitor', 'Ana');
  INSERT INTO results VALUES ('falta_trava', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s2)));
  INSERT INTO results VALUES ('falta_destrava_direto', t_try(format('UPDATE pos_sales SET expedition_stock_missing=false WHERE id=%L', s2)));
  PERFORM expedition_clear_stock_missing(s2, 'cliente aceitou esperar a reposição', 'Ana');
  INSERT INTO results VALUES ('falta_resolvida_conclui', t_try(format('UPDATE pos_sales SET expedition_stage=''concluido'' WHERE id=%L', s2)));
  -- Origem do código: item novo grava o EAN real pelo SKU.
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s2, '100302-PEROLA-35', 'TenisSambaCrisPerola/35', 'x') RETURNING id INTO i;
  INSERT INTO results VALUES ('barcode_origem', (SELECT barcode FROM pos_sale_items WHERE id=i));
  INSERT INTO results VALUES ('relatorio', (SELECT expedidor||'|'||divergencias||'|'||liberacoes||'|'||faltas_estoque FROM expedition_divergence_report(current_date - 1, current_date + 1) WHERE expedidor='Ana'));
  -- Etiqueta nova codifica o código da variante (T220-41), não o EAN.
  INSERT INTO product_variants(id, sku, gtin) VALUES ('00000000-0000-0000-0000-00000000a041', '100303-BRANCOMARI-41', '7893216346498'), ('00000000-0000-0000-0000-00000000a037', '100303-BRANCOMARI-37', '7892301867825');
  INSERT INTO product_variant_codes VALUES ('00000000-0000-0000-0000-00000000a041', 'T220-41'), ('00000000-0000-0000-0000-00000000a037', 'T220-37');
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s4;
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s4, '100303-BRANCOMARI-41', '7893216346498', 'NB 530 Branco/Marinho 41') RETURNING id INTO i;
  INSERT INTO results VALUES ('t220_37', expedition_register_scan(ARRAY[s4], 'T220-37', 'leitor', 'Ana')->>'status');
  INSERT INTO results VALUES ('t220_41', expedition_register_scan(ARRAY[s4], 'T220-41', 'leitor', 'Ana')->>'status');
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s4;
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s4, '100303-BRANCOMARI-41', 'NomeDoProduto/41', 'NB 530 Branco/Marinho 41') RETURNING id INTO i;
  INSERT INTO results VALUES ('ean_variante', expedition_register_scan(ARRAY[s4], '7893216346498', 'leitor', 'Ana')->>'status');
  -- Tela antiga/celular grava sem validação: o banco valida pela variante.
  INSERT INTO pos_sales DEFAULT VALUES RETURNING id INTO s4;
  INSERT INTO pos_sale_items(sale_id, sku, barcode, product_name) VALUES (s4, '100303-BRANCOMARI-41', '7893216346498', 'NB 530 Branco/Marinho 41') RETURNING id INTO i;
  INSERT INTO expedition_scan_log(flow, stage, method, code_read, sale_id, sale_item_id) VALUES ('pos','conferencia','etiqueta_nova','T220-37', s4, i);
  INSERT INTO expedition_scan_log(flow, stage, method, code_read, sale_id, sale_item_id) VALUES ('pos','conferencia','etiqueta_nova','T220-41', s4, i);
  INSERT INTO expedition_scan_log(flow, stage, method, code_read, sale_id, sale_item_id) VALUES ('pos','conferencia','manual', NULL, s4, i);
  INSERT INTO results VALUES ('legado', (SELECT string_agg(coalesce(validation,'null'), ',' ORDER BY created_at, code_read NULLS LAST) FROM expedition_scan_log WHERE sale_id=s4));
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
