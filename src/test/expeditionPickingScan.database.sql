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

ALTER TABLE pos_sales ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN status_cancelamento text DEFAULT 'ativo', ADD COLUMN expedition_deleted_at timestamptz, ADD COLUMN expedition_waiting_products boolean DEFAULT false;
ALTER TABLE pos_sale_items ADD COLUMN expedition_picked_qty numeric DEFAULT 0, ADD COLUMN expedition_conference_qty numeric DEFAULT 0, ADD COLUMN expedition_waiting_qty numeric DEFAULT 0;
ALTER TABLE pos_products ADD COLUMN parent_sku text, ADD COLUMN color text;
CREATE TABLE pos_expedition_events(id uuid DEFAULT gen_random_uuid(), sale_id uuid, kind text, details jsonb, created_by uuid, created_at timestamptz DEFAULT now(), CONSTRAINT pos_expedition_events_kind_check CHECK(kind IN ('partial_shipment')));
CREATE FUNCTION _expedition_log_event(p_sale uuid,p_kind text,p_details jsonb) RETURNS void LANGUAGE sql AS $$ INSERT INTO pos_expedition_events(sale_id,kind,details,created_by) VALUES(p_sale,p_kind,p_details,auth.uid()) $$;
\ir ../../drizzle/migrations/0375_expedition_equivalent_codes.sql
\ir expeditionPickingScan.migration.sql
\ir expeditionPickingPermissions.migration.sql
CREATE TEMP TABLE results(caso text,resultado text);
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public, auth TO authenticated;
GRANT EXECUTE ON FUNCTION _expedition_log_event(uuid,text,jsonb) TO authenticated;
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado'; END $$;
GRANT ALL ON results TO authenticated;
SET ROLE authenticated;
DO $$ DECLARE s uuid; s2 uuid; i uuid; i2 uuid; req uuid:=gen_random_uuid(); r jsonb; a jsonb; b jsonb; err text; BEGIN
 INSERT INTO pos_sales(expedition_stage) VALUES('separacao') RETURNING id INTO s;
 INSERT INTO pos_sale_items(sale_id,sku,barcode,product_name,quantity) VALUES(s,'NB-BRANCO-37','7890000000037','New Balance Branco 37',3) RETURNING id INTO i;
 r:=expedition_pick_scan(ARRAY[s],'7890000000037',req);
 INSERT INTO results VALUES('um_bipe',r->>'moved'||':'||(r->>'remaining'));
 a:=expedition_pick_scan(ARRAY[s],'7890000000037',req);
 INSERT INTO results VALUES('retry',(a=r)::text||':'||(SELECT expedition_conference_qty FROM pos_sale_items WHERE id=i));
 INSERT INTO results VALUES('nao_valida_conferencia',(SELECT count(*) FROM expedition_scan_log WHERE sale_item_id=i)::text);
 r:=expedition_pick_scan(ARRAY[s],'7890000000037',gen_random_uuid());
 INSERT INTO results VALUES('dois_bipes',(SELECT expedition_conference_qty FROM pos_sale_items WHERE id=i)::text||':'||(r->>'remaining'));
 r:=expedition_pick_scan(ARRAY[s],'7890000000037',gen_random_uuid(),'missing');
 INSERT INTO results VALUES('dois_e_falta_um',(SELECT expedition_conference_qty||':'||expedition_waiting_qty||':'||expedition_completed_qty FROM pos_sale_items WHERE id=i));
 INSERT INTO results VALUES('excesso',expedition_pick_scan(ARRAY[s],'7890000000037',gen_random_uuid())->>'status');
 INSERT INTO results VALUES('sem_caixa_nao_conclui',t_try(format('UPDATE pos_sale_items SET expedition_completed_qty=2 WHERE id=%L',i)));
 INSERT INTO pos_sales(expedition_stage) VALUES('separacao') RETURNING id INTO s2;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(s2,'ABC-38','Outro tamanho',3) RETURNING id INTO i2;
 r:=expedition_pick_scan(ARRAY[s2],'ABC-38',gen_random_uuid());
 r:=expedition_pick_scan(ARRAY[s2],'ABC-38',gen_random_uuid());
 r:=expedition_pick_scan(ARRAY[s2],'ABC-38',gen_random_uuid());
 INSERT INTO results VALUES('tres_bipes',(SELECT expedition_conference_qty::text FROM pos_sale_items WHERE id=i2)||':'||(r->>'remaining')||':'||(SELECT expedition_stage FROM pos_sales WHERE id=s2));
 INSERT INTO results VALUES('codigo_errado',expedition_pick_scan(ARRAY[s],'ABC-38',gen_random_uuid())->>'status');
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(s,'SEM-BIPE','Não lido',1);
 BEGIN PERFORM expedition_pick_scan(ARRAY[s],'SEM-BIPE',gen_random_uuid(),'missing'); err:='aceitou'; EXCEPTION WHEN OTHERS THEN err:='recusado'; END;
 INSERT INTO results VALUES('falta_sem_bipe',err);
 INSERT INTO pos_sales(expedition_stage) VALUES('separacao') RETURNING id INTO s2;
 INSERT INTO product_variants(id,sku,gtin) VALUES('00000000-0000-0000-0000-00000000a037','INTERNO-37','7891234500037');
 INSERT INTO product_variant_codes VALUES('00000000-0000-0000-0000-00000000a037','T101-37');
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(s2,'INTERNO-37','Etiqueta nova',1);
 INSERT INTO results VALUES('etiqueta_nova',expedition_pick_scan(ARRAY[s2],'T101-37',gen_random_uuid())->>'status');
 INSERT INTO pos_sales(expedition_stage) VALUES('separacao') RETURNING id INTO s2;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(s2,'MESMO-37','Um par',1) RETURNING id INTO i2;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(s,'MESMO-37','Dois pares',2);
 r:=expedition_pick_scan(ARRAY[s2,s],'MESMO-37',gen_random_uuid());
 INSERT INTO results VALUES('varios_pedidos',(r->>'remaining')||':'||(SELECT expedition_conference_qty FROM pos_sale_items WHERE id=i2));
 UPDATE auth.ctx SET uid=NULL;
 BEGIN PERFORM expedition_pick_scan(ARRAY[s],'SEM-BIPE',gen_random_uuid()); err:='aceitou'; EXCEPTION WHEN OTHERS THEN err:='recusado'; END;
 INSERT INTO results VALUES('sem_login',err);
 INSERT INTO results VALUES('anon',has_function_privilege('anon','expedition_pick_scan(uuid[],text,uuid,text)','EXECUTE')::text);
END $$;
SELECT 'RESULT_JSON:'||jsonb_object_agg(caso,resultado)::text FROM results;
ROLLBACK;
