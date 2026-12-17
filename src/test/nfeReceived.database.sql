\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE TYPE public.app_role AS ENUM ('admin','manager','user');
CREATE TABLE public.user_roles(user_id uuid, role public.app_role);
CREATE TABLE public.user_modules(user_id uuid, module text);
CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role=_role) $$;
CREATE FUNCTION public.has_module_access(_user_id uuid, _module text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.user_modules WHERE user_id=_user_id AND module=_module) $$;
CREATE TABLE public.profiles(user_id uuid UNIQUE, display_name text);
CREATE TABLE public.companies(id uuid PRIMARY KEY, cnpj text, trade_name text, legal_name text, is_active boolean DEFAULT true);
CREATE TABLE public.nfe_distribuicao_state(company_id uuid PRIMARY KEY, last_sync_at timestamptz, next_allowed_at timestamptz, last_error text);
CREATE TABLE public.nfe_received(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, chave_acesso text NOT NULL UNIQUE, numero bigint, serie smallint,
  emitente_cnpj text, emitente_nome text, valor_total numeric, data_emissao timestamptz, manifestacao_status text NOT NULL DEFAULT 'pendente', manifestacao_data timestamptz,
  estoque_status text NOT NULL DEFAULT 'nao_lancado', estoque_lancado_em timestamptz, estoque_lancado_por uuid, situacao_nfe text NOT NULL DEFAULT 'autorizada',
  xml_path text, xml_baixado_em timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.nfe_received_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nfe_received_id uuid NOT NULL, event_type text NOT NULL, status text NOT NULL, protocolo text,
  justificativa text, response_payload jsonb, performed_by uuid, created_at timestamptz NOT NULL DEFAULT now(), origem text NOT NULL DEFAULT 'sistema');
CREATE TABLE public.purchase_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nfe_key text UNIQUE, supplier_cnpj text, status text NOT NULL DEFAULT 'draft', created_by uuid, created_at timestamptz NOT NULL DEFAULT now());

-- Antes da mudança: uma nota já importada à mão e a mesma nota já gravada da SEFAZ (cobre o ajuste das antigas).
INSERT INTO public.companies VALUES ('00000000-0000-0000-0000-0000000000c1','16941125000156','Loja A',NULL,true),('00000000-0000-0000-0000-0000000000c2','43102495000172','Loja B',NULL,true);
INSERT INTO public.purchase_invoices(nfe_key, supplier_cnpj, created_by) VALUES ('K-ANTIGA','18.301.234/0001-34','00000000-0000-0000-0000-00000000000a');
INSERT INTO public.nfe_received(company_id, chave_acesso, numero, emitente_cnpj, emitente_nome, data_emissao) VALUES
 ('00000000-0000-0000-0000-0000000000c1','K-ANTIGA',10,'18301234000134','DANPER','2026-12-03T10:00:00-03:00');

\ir nfeReceived.migration.sql

INSERT INTO public.user_roles VALUES ('00000000-0000-0000-0000-00000000000a','admin');
INSERT INTO public.user_modules VALUES ('00000000-0000-0000-0000-00000000000b','inventory');
INSERT INTO public.profiles VALUES ('00000000-0000-0000-0000-00000000000b','Estoquista');
INSERT INTO public.purchase_invoices(nfe_key, supplier_cnpj) VALUES ('K-MANUAL','11111111000111');
-- Chegam da SEFAZ: uma já lançada à mão, duas novas do mesmo fornecedor, uma de fornecedor já conhecido e uma cancelada.
INSERT INTO public.nfe_received(company_id, chave_acesso, numero, emitente_cnpj, emitente_nome, data_emissao, situacao_nfe) VALUES
 ('00000000-0000-0000-0000-0000000000c1','K-MANUAL',20,'11111111000111','JA IMPORTADA','2026-12-05T10:00:00-03:00','autorizada'),
 ('00000000-0000-0000-0000-0000000000c1','31261222222222000122550010000000301000000001',30,'22222222000122','FORNECEDOR NOVO','2026-12-06T10:00:00-03:00','autorizada'),
 ('00000000-0000-0000-0000-0000000000c1','31261222222222000122550010000000311000000002',31,'22222222000122','FORNECEDOR NOVO','2026-12-07T10:00:00-03:00','autorizada'),
 ('00000000-0000-0000-0000-0000000000c1','K-DANPER2',11,'18301234000134','DANPER','2026-12-08T23:30:00-03:00','autorizada'),
 ('00000000-0000-0000-0000-0000000000c1','K-CANCELADA',40,'33333333000133','CANCELOU','2026-12-09T10:00:00-03:00','cancelada');

SET LOCAL test.uid = '00000000-0000-0000-0000-00000000000b';
CREATE TEMP TABLE t(k text PRIMARY KEY, v text);
INSERT INTO t SELECT 'padrao', (SELECT string_agg((x->>'numero')||':'||(x->>'fornecedor_novo'), ',') FROM jsonb_array_elements(public.nfe_received_list()->'rows') x);
INSERT INTO t SELECT 'padrao_total', public.nfe_received_list()->>'total';
INSERT INTO t SELECT 'lancadas', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'lancado')->'rows') x);
INSERT INTO t SELECT 'canceladas', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'cancelada')->'rows') x);
INSERT INTO t SELECT 'pagina', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas',NULL,NULL,NULL,2,2)->'rows') x) || '/' || (public.nfe_received_list(NULL,'todas',NULL,NULL,NULL,2,2)->>'total');
INSERT INTO t SELECT 'busca_nome', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas',NULL,NULL,'danper')->'rows') x);
INSERT INTO t SELECT 'busca_numero', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas',NULL,NULL,'31')->'rows') x);
INSERT INTO t SELECT 'busca_chave', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas',NULL,NULL,'0000000301')->'rows') x);
INSERT INTO t SELECT 'busca_coringa', COALESCE((SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas',NULL,NULL,'%')->'rows') x), 'nada');
INSERT INTO t SELECT 'periodo', (SELECT string_agg(x->>'numero', ',') FROM jsonb_array_elements(public.nfe_received_list(NULL,'todas','2026-12-08','2026-12-08')->'rows') x);
INSERT INTO t SELECT 'empresa_b', public.nfe_received_list('00000000-0000-0000-0000-0000000000c2','todas')->>'total';
INSERT INTO t SELECT 'empresas', (SELECT string_agg((x->>'nome')||'='||(x->>'total_notas'), ',') FROM jsonb_array_elements(public.nfe_received_list()->'companies') x);
INSERT INTO t SELECT 'admin_flag', public.nfe_received_list()->>'is_admin';

-- Lançar pela tela (grava a nota de compra) marca quem/quando; apagar o rascunho desfaz; lançar de novo é barrado pela chave.
INSERT INTO public.purchase_invoices(nfe_key, supplier_cnpj) VALUES ('31261222222222000122550010000000301000000001','22222222000122');
INSERT INTO t SELECT 'lancou', estoque_status||'|'||(estoque_lancado_por::text)||'|'||(estoque_lancado_em IS NOT NULL) FROM public.nfe_received WHERE numero=30;
INSERT INTO t SELECT 'lancou_lista', (x->>'estoque_status')||'|'||(x->>'lancado_por')||'|'||(x->>'purchase_status') FROM jsonb_array_elements(public.nfe_received_list(NULL,'lancado')->'rows') x WHERE x->>'numero'='30';
DO $$ BEGIN
  BEGIN INSERT INTO public.purchase_invoices(nfe_key) VALUES ('31261222222222000122550010000000301000000001'); INSERT INTO t VALUES ('duplicada','gravou');
  EXCEPTION WHEN unique_violation THEN INSERT INTO t VALUES ('duplicada','barrada'); END;
  BEGIN INSERT INTO public.purchase_invoices(nfe_key) VALUES ('K-CANCELADA'); INSERT INTO t VALUES ('cancelada_lanca','gravou');
  EXCEPTION WHEN OTHERS THEN INSERT INTO t VALUES ('cancelada_lanca', SQLERRM); END;
END $$;
INSERT INTO t SELECT 'historico', (SELECT string_agg((e->>'tipo')||':'||(e->>'quem'), ',') FROM jsonb_array_elements(public.nfe_received_history((SELECT id FROM public.nfe_received WHERE numero=30))->'eventos') e);
DELETE FROM public.purchase_invoices WHERE nfe_key='31261222222222000122550010000000301000000001';
INSERT INTO t SELECT 'desfez', estoque_status||'|'||COALESCE(estoque_lancado_por::text,'-') FROM public.nfe_received WHERE numero=30;
INSERT INTO t SELECT 'eventos_30', string_agg(event_type, ',' ORDER BY created_at, event_type) FROM public.nfe_received_events WHERE nfe_received_id=(SELECT id FROM public.nfe_received WHERE numero=30);
INSERT INTO t SELECT 'antiga', estoque_status||'|'||(estoque_lancado_por::text) FROM public.nfe_received WHERE chave_acesso='K-ANTIGA';
INSERT INTO t SELECT 'manual', estoque_status FROM public.nfe_received WHERE chave_acesso='K-MANUAL';

-- Acesso: sem login e funcionário sem o módulo não leem; anon não executa.
SET LOCAL test.uid = '00000000-0000-0000-0000-00000000000f';
DO $$ BEGIN
  BEGIN PERFORM public.nfe_received_list(); INSERT INTO t VALUES ('sem_modulo','leu');
  EXCEPTION WHEN insufficient_privilege THEN INSERT INTO t VALUES ('sem_modulo','negado'); END;
  BEGIN PERFORM public.nfe_received_history(gen_random_uuid()); INSERT INTO t VALUES ('sem_modulo_hist','leu');
  EXCEPTION WHEN insufficient_privilege THEN INSERT INTO t VALUES ('sem_modulo_hist','negado'); END;
END $$;
SET LOCAL test.uid = '';
DO $$ BEGIN
  BEGIN PERFORM public.nfe_received_list(); INSERT INTO t VALUES ('sem_login','leu');
  EXCEPTION WHEN insufficient_privilege THEN INSERT INTO t VALUES ('sem_login','negado'); END;
END $$;
INSERT INTO t SELECT 'anon_exec', (has_function_privilege('anon','public.nfe_received_list(uuid,text,date,date,text,integer,integer)','EXECUTE') OR has_function_privilege('anon','public.nfe_received_history(uuid)','EXECUTE'))::text;
INSERT INTO t SELECT 'auth_exec', has_function_privilege('authenticated','public.nfe_received_list(uuid,text,date,date,text,integer,integer)','EXECUTE')::text;
SET LOCAL test.uid = '00000000-0000-0000-0000-00000000000a';
INSERT INTO t SELECT 'admin_flag_admin', public.nfe_received_list()->>'is_admin';

SELECT 'RESULT_JSON:' || json_object_agg(k, v)::text FROM t;
ROLLBACK;
