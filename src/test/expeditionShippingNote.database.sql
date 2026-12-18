\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TYPE app_role AS ENUM ('admin','manager','user');
CREATE TABLE t_session(uid uuid); INSERT INTO t_session VALUES ('00000000-0000-0000-0000-0000000000aa');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM public.t_session $$;
CREATE FUNCTION has_role(_user_id uuid, _role app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT _user_id = '00000000-0000-0000-0000-0000000000aa'::uuid AND _role = 'admin' $$;
CREATE TABLE profiles(user_id uuid, display_name text); INSERT INTO profiles VALUES ('00000000-0000-0000-0000-0000000000aa', 'Matthews');
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shipping_notes text, expedition_stage text DEFAULT 'conferencia', tracking_code text, total numeric DEFAULT 100);
CREATE TABLE pos_expedition_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, kind text, details jsonb, created_by uuid, created_at timestamptz DEFAULT now(),
  CONSTRAINT pos_expedition_events_kind_check CHECK (kind = ANY (ARRAY['partial_shipment'::text, 'reopen'::text])));
\ir expeditionShippingNote.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
DO $$
DECLARE s1 uuid; r jsonb; snap text; err text;
BEGIN
  INSERT INTO pos_sales(shipping_notes, tracking_code) VALUES ('⚠️ ATENÇÃO (auditoria 18/12) — NÃO ENVIAR', 'AA1BR') RETURNING id INTO s1;
  snap := (SELECT expedition_stage || coalesce(tracking_code,'') || total FROM pos_sales WHERE id = s1);
  -- 1) usuário comum não edita nem limpa
  UPDATE t_session SET uid = '00000000-0000-0000-0000-0000000000bb';
  BEGIN PERFORM expedition_set_shipping_note(s1, NULL); err := 'aceitou';
  EXCEPTION WHEN OTHERS THEN err := SQLERRM; END;
  INSERT INTO results VALUES ('comum_recusado', err), ('comum_texto', (SELECT shipping_notes FROM pos_sales WHERE id = s1));
  UPDATE t_session SET uid = NULL;
  BEGIN PERFORM expedition_set_shipping_note(s1, NULL); err := 'aceitou';
  EXCEPTION WHEN OTHERS THEN err := 'recusado'; END;
  INSERT INTO results VALUES ('sem_login', err);
  -- 2) admin: mesmo texto não regrava nem registra
  UPDATE t_session SET uid = '00000000-0000-0000-0000-0000000000aa';
  r := expedition_set_shipping_note(s1, '  ⚠️ ATENÇÃO (auditoria 18/12) — NÃO ENVIAR  ');
  INSERT INTO results VALUES ('igual', (r->>'changed') || ':' || (SELECT count(*) FROM pos_expedition_events));
  -- 3) admin edita, limpa e escreve de novo
  r := expedition_set_shipping_note(s1, '⚠️ Conferir com a cliente');
  INSERT INTO results VALUES ('editou', (r->>'action') || ':' || (SELECT shipping_notes FROM pos_sales WHERE id = s1));
  r := expedition_set_shipping_note(s1, '   ');
  INSERT INTO results VALUES ('limpou', (r->>'action') || ':' || coalesce((SELECT shipping_notes FROM pos_sales WHERE id = s1), 'vazio'));
  INSERT INTO results VALUES ('registro_limpeza', (SELECT (details->>'action') || '|' || (details->>'before') || '|' || (details->>'by_name') || '|' || (created_by IS NOT NULL)::text || '|' || (created_at IS NOT NULL)::text
    FROM pos_expedition_events WHERE sale_id = s1 AND details->>'action' = 'cleared'));
  r := expedition_set_shipping_note(s1, 'Entregar à tarde');
  INSERT INTO results VALUES ('escreveu', (r->>'action') || ':' || (SELECT count(*) FROM pos_expedition_events WHERE kind = 'shipping_note'));
  -- 4) nada além da observação muda
  INSERT INTO results VALUES ('so_observacao', ((SELECT expedition_stage || coalesce(tracking_code,'') || total FROM pos_sales WHERE id = s1) = snap)::text);
  BEGIN PERFORM expedition_set_shipping_note(gen_random_uuid(), 'x'); err := 'aceitou';
  EXCEPTION WHEN OTHERS THEN err := SQLERRM; END;
  INSERT INTO results VALUES ('pedido_inexistente', err);
  BEGIN PERFORM expedition_set_shipping_note(s1, repeat('a', 2001)); err := 'aceitou';
  EXCEPTION WHEN OTHERS THEN err := 'recusado'; END;
  INSERT INTO results VALUES ('longo', err);
  INSERT INTO results VALUES ('fechada', has_function_privilege('anon', 'expedition_set_shipping_note(uuid,text)', 'EXECUTE')::text || ':' || has_function_privilege('authenticated', 'expedition_set_shipping_note(uuid,text)', 'EXECUTE')::text);
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
