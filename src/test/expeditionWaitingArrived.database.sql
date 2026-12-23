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
CREATE TABLE profiles(user_id uuid, display_name text); INSERT INTO profiles VALUES('00000000-0000-0000-0000-0000000000aa','  Kewinny ');
\ir expeditionWaitingArrived.migration.sql
CREATE TEMP TABLE results(caso text,resultado text);
GRANT USAGE ON SCHEMA public, auth TO authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public, auth TO authenticated;
GRANT EXECUTE ON FUNCTION _expedition_log_event(uuid,text,jsonb) TO authenticated;
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado'; END $$;
GRANT ALL ON results TO authenticated;
SET ROLE authenticated;
DO $$ DECLARE a uuid; b uuid; c uuid; d uuid; ia uuid; ib uuid; ic uuid; ic2 uuid; id_ uuid; req uuid:=gen_random_uuid(); r jsonb; r2 jsonb; err text; BEGIN
 -- A (fila na frente) espera 2 pares; B espera 1. Chegam 2.
 INSERT INTO pos_sales(expedition_stage) VALUES('aguardando') RETURNING id INTO a;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(a,'NB-37','New Balance 37',2) RETURNING id INTO ia;
 INSERT INTO pos_sales(expedition_stage) VALUES('aguardando') RETURNING id INTO b;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(b,'NB-37','New Balance 37',1) RETURNING id INTO ib;
 UPDATE pos_sale_items SET expedition_waiting_qty=quantity WHERE id IN (ia,ib);
 INSERT INTO results VALUES('carimbo',(SELECT (expedition_waiting_since IS NOT NULL)::text||':'||expedition_waiting_by FROM pos_sale_items WHERE id=ia));
 r:=expedition_waiting_arrived(ARRAY[ia,ib],2,req);
 INSERT INTO results VALUES('chegaram_dois',(r->>'moved')||':'||(r->>'remaining')||':'||(SELECT expedition_conference_qty||'/'||expedition_waiting_qty FROM pos_sale_items WHERE id=ia)||':'||(SELECT expedition_conference_qty||'/'||expedition_waiting_qty FROM pos_sale_items WHERE id=ib));
 INSERT INTO results VALUES('etapas',(SELECT expedition_stage||'/'||expedition_waiting_products FROM pos_sales WHERE id=a)||':'||(SELECT expedition_stage FROM pos_sales WHERE id=b));
 INSERT INTO results VALUES('carimbo_limpo',(SELECT (expedition_waiting_since IS NULL AND expedition_waiting_by IS NULL)::text FROM pos_sale_items WHERE id=ia));
 r2:=expedition_waiting_arrived(ARRAY[ia,ib],2,req);
 INSERT INTO results VALUES('retry',(r2=r)::text||':'||(SELECT expedition_waiting_qty FROM pos_sale_items WHERE id=ib));
 -- Informar mais do que falta só move o que falta.
 r:=expedition_waiting_arrived(ARRAY[ib],5,gen_random_uuid());
 INSERT INTO results VALUES('acima_do_que_falta',(r->>'moved')||':'||(SELECT expedition_conference_qty||'/'||expedition_waiting_qty FROM pos_sale_items WHERE id=ib));
 INSERT INTO results VALUES('nada_a_mover',expedition_waiting_arrived(ARRAY[ib],1,gen_random_uuid())->>'status');
 -- Não substitui a leitura da caixa na Conferência.
 INSERT INTO results VALUES('nao_valida_conferencia',(SELECT count(*) FROM expedition_scan_log WHERE sale_item_id IN (ia,ib))::text);
 INSERT INTO results VALUES('sem_caixa_nao_conclui',t_try(format('UPDATE pos_sale_items SET expedition_completed_qty=1 WHERE id=%L',ib)));
 -- Venda com outro par ainda não separado continua na Separação.
 INSERT INTO pos_sales(expedition_stage) VALUES('separacao') RETURNING id INTO c;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(c,'X-1','Faltou',1) RETURNING id INTO ic;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(c,'X-2','Ainda na separação',1) RETURNING id INTO ic2;
 UPDATE pos_sale_items SET expedition_waiting_qty=1 WHERE id=ic;
 PERFORM expedition_waiting_arrived(ARRAY[ic],1,gen_random_uuid());
 INSERT INTO results VALUES('mantem_separacao',(SELECT expedition_stage FROM pos_sales WHERE id=c)||':'||(SELECT expedition_conference_qty FROM pos_sale_items WHERE id=ic));
 -- Venda cancelada não recebe par.
 INSERT INTO pos_sales(expedition_stage,status) VALUES('aguardando','cancelled') RETURNING id INTO d;
 INSERT INTO pos_sale_items(sale_id,sku,product_name,quantity) VALUES(d,'C-1','Cancelada',1) RETURNING id INTO id_;
 UPDATE pos_sale_items SET expedition_waiting_qty=1 WHERE id=id_;
 INSERT INTO results VALUES('cancelada',expedition_waiting_arrived(ARRAY[id_],1,gen_random_uuid())->>'status');
 BEGIN PERFORM expedition_waiting_arrived(ARRAY[ic],0,gen_random_uuid()); err:='aceitou'; EXCEPTION WHEN OTHERS THEN err:='recusado'; END;
 INSERT INTO results VALUES('quantidade_zero',err);
 BEGIN PERFORM expedition_waiting_arrived(ARRAY[gen_random_uuid()],1,gen_random_uuid()); err:='aceitou'; EXCEPTION WHEN OTHERS THEN err:='recusado'; END;
 INSERT INTO results VALUES('item_desconhecido',err);
 UPDATE auth.ctx SET uid=NULL;
 BEGIN PERFORM expedition_waiting_arrived(ARRAY[ic],1,gen_random_uuid()); err:='aceitou'; EXCEPTION WHEN OTHERS THEN err:='recusado'; END;
 INSERT INTO results VALUES('sem_login',err);
 INSERT INTO results VALUES('anon',has_function_privilege('anon','expedition_waiting_arrived(uuid[],integer,uuid)','EXECUTE')::text);
END $$;
SELECT 'RESULT_JSON:'||jsonb_object_agg(caso,resultado)::text FROM results;
ROLLBACK;
