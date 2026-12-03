-- Disposable PostgreSQL only; no production writes or provider calls.
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.role',true),'') $$;
CREATE FUNCTION public.has_role(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),status text,paid_at timestamptz);
CREATE TABLE public.pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sale_id uuid REFERENCES pos_sales(id) ON DELETE CASCADE,quantity numeric);
CREATE TABLE public.pos_checkout_attempts(sale_id text,status text);
CREATE TABLE public.payment_splits(sale_id uuid,status text);
\ir ../../drizzle/migrations/0363_protect_paid_sales_and_recovery.sql
\ir ../../drizzle/migrations/0364_preserve_legitimate_paid_item_edits.sql
CREATE FUNCTION test_assert(ok boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
INSERT INTO pos_sales VALUES('cad2973e-99cb-4732-8154-eb293c880402','completed','2026-11-19 20:24:16+00'),('a39b4e70-e1ff-471d-82da-43b141d01fd2','online_pending',null),('11111111-1111-4111-8111-111111111111','online_pending',null);
INSERT INTO pos_checkout_attempts VALUES('a39b4e70-e1ff-471d-82da-43b141d01fd2','success');
INSERT INTO pos_sale_items(sale_id,quantity) VALUES('cad2973e-99cb-4732-8154-eb293c880402',1);
DELETE FROM pos_sales WHERE id='cad2973e-99cb-4732-8154-eb293c880402';
SELECT test_assert((SELECT count(*)=1 FROM pos_sale_items),'exclusão da venda paga não remove seus itens em cascata');
SELECT test_assert(EXISTS(SELECT 1 FROM pos_sales WHERE id='cad2973e-99cb-4732-8154-eb293c880402'),'venda paga preservada');
UPDATE pos_sales SET status='cancelled',paid_at=null WHERE id='cad2973e-99cb-4732-8154-eb293c880402';
DELETE FROM pos_sales WHERE id='cad2973e-99cb-4732-8154-eb293c880402';
SELECT test_assert(EXISTS(SELECT 1 FROM pos_sales WHERE id='cad2973e-99cb-4732-8154-eb293c880402'),'cancelar ou limpar data não apaga o histórico pago');
DELETE FROM pos_sales WHERE id='a39b4e70-e1ff-471d-82da-43b141d01fd2';
SELECT test_assert(EXISTS(SELECT 1 FROM pos_sales WHERE id='a39b4e70-e1ff-471d-82da-43b141d01fd2'),'comprovante aprovado protege venda de status antigo');
SELECT test_assert(NOT pos_sale_deletion_preflight('cad2973e-99cb-4732-8154-eb293c880402',null),'proteção anterior aos efeitos de exclusão');
DELETE FROM pos_sales WHERE id='11111111-1111-4111-8111-111111111111';
SELECT test_assert(NOT EXISTS(SELECT 1 FROM pos_sales WHERE id='11111111-1111-4111-8111-111111111111'),'venda sem pagamento segue excluível');
SELECT test_assert((SELECT count(*)=4 FROM pos_sale_deletion_log WHERE action='blocked'),'tentativas bloqueadas registradas');
SELECT test_assert((SELECT count(*)=1 FROM pos_sale_deletion_log WHERE action='deleted'),'exclusão permitida registrada');
SELECT test_assert(NOT has_function_privilege('authenticated','public.pos_sale_deletion_preflight(uuid,uuid)','execute'),'equipe não manipula auditoria via função interna');
SELECT test_assert(NOT has_function_privilege('anon','public.pos_sale_deletion_preflight(uuid,uuid)','execute'),'anônimo não acessa função interna');