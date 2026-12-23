\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION public.has_module_access(uuid, text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $1 = '00000000-0000-0000-0000-0000000000a1'::uuid $$;
CREATE FUNCTION public.event_phone_key(p_phone text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN p_phone IS NULL THEN NULL ELSE NULLIF(RIGHT(regexp_replace(p_phone, '\D', '', 'g'), 10), '') END $$;
CREATE FUNCTION public.ig_handle_norm(_h text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT NULLIF(lower(btrim(regexp_replace(coalesce(_h,''), '^\s*@\s*', ''))), '') $$;
CREATE TABLE public.customers(id uuid PRIMARY KEY, instagram_handle text, whatsapp text, updated_at timestamptz DEFAULT now());
CREATE TABLE public.orders(id uuid PRIMARY KEY, event_id uuid, customer_id uuid, products jsonb, stage text DEFAULT 'awaiting_confirmation', merged_into_order_id uuid, phone_last4 text, created_at timestamptz DEFAULT now());
CREATE TABLE public.customer_registrations(order_id uuid PRIMARY KEY, whatsapp text);
CREATE TABLE public.live_selfservice_accesses(id uuid PRIMARY KEY, event_id uuid, entered_phone text, instagram text, order_ids uuid[], whatsapp_confirmed_at timestamptz, confirmed_phone_key text, metadata jsonb DEFAULT '{}');
-- Miniatura da confirmação: só o trecho real que a correção altera.
CREATE TABLE public.wm(phone text, acc uuid);
CREATE FUNCTION public.live_selfservice_match_incoming() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v_digits text := NEW.phone; v_acc public.live_selfservice_accesses%ROWTYPE;
BEGIN
  SELECT * INTO v_acc FROM public.live_selfservice_accesses WHERE id = NEW.acc;
  v_acc.order_ids := public.selfservice_confirmation_order_ids(v_acc.id, v_digits);
  IF coalesce(array_length(v_acc.order_ids,1),0)>0 THEN
    UPDATE public.customers c SET whatsapp=v_digits,updated_at=now() FROM public.orders o WHERE o.id=ANY(v_acc.order_ids) AND c.id=o.customer_id AND regexp_replace(coalesce(c.whatsapp,''),'\D','','g') IS DISTINCT FROM v_digits;
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER t BEFORE INSERT ON public.wm FOR EACH ROW EXECUTE FUNCTION public.live_selfservice_match_incoming();
\ir fixtures/selfserviceConfirmationOrderIdsBefore.sql

-- Caso real: pedido recebeu o número digitado errado pelo final informado na live; código veio do número certo.
INSERT INTO customers(id, instagram_handle, whatsapp) VALUES
 ('00000000-0000-0000-0000-0000000000c1', '@sobral', '5511945464979'),
 ('00000000-0000-0000-0000-0000000000c2', '@outra', '5511945464979'),
 ('00000000-0000-0000-0000-0000000000c3', '@terceira', '5511988887777'),
 ('00000000-0000-0000-0000-0000000000c4', '@quarta', '5511945464979');
INSERT INTO orders(id, event_id, customer_id, products, phone_last4) VALUES
 ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', '[{"t":1}]', '4979'),
 ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c2', '[{"t":1}]', '4979'),
 ('00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c4', '[{"t":1}]', '4979');
INSERT INTO customer_registrations VALUES ('00000000-0000-0000-0000-000000000001', '5511945464979');
INSERT INTO live_selfservice_accesses(id, event_id, entered_phone, order_ids, metadata) VALUES
 ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', '5511945464979', ARRAY['00000000-0000-0000-0000-000000000001'::uuid], '{"autolink_last4_at":"x"}'),
 -- sem a marca do vínculo pelo final: não vale
 ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000e1', '5511945464979', ARRAY['00000000-0000-0000-0000-000000000002'::uuid], '{}'),
 ('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000e1', '5511945464979', ARRAY['00000000-0000-0000-0000-000000000004'::uuid], '{"autolink_last4_at":"x"}'),
 -- outra pessoa já confirmou o pedido 4 por outro número
 ('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000e1', '5511900004979', ARRAY['00000000-0000-0000-0000-000000000004'::uuid], '{}');
UPDATE live_selfservice_accesses SET whatsapp_confirmed_at = now(), confirmed_phone_key = '1900004979' WHERE id = '00000000-0000-0000-0000-0000000000a5';

CREATE TEMP TABLE res(k text PRIMARY KEY, v text);
INSERT INTO res SELECT 'antes', coalesce(array_length(selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a1', '5511942464979'), 1), 0)::text;
\ir liveCustomerPhones.migration.sql
INSERT INTO res SELECT 'depois', (selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a1', '5511942464979'))[1]::text;
-- quem manda de um número com outro final não leva o pedido
INSERT INTO res SELECT 'final_diferente', coalesce(array_length(selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a1', '5511942461111'), 1), 0)::text;
INSERT INTO res SELECT 'sem_vinculo_pelo_final', coalesce(array_length(selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a2', '5511942464979'), 1), 0)::text;
INSERT INTO res SELECT 'ja_confirmado_por_outra', coalesce(array_length(selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a4', '5511942464979'), 1), 0)::text;
-- número igual ao digitado continua como sempre
INSERT INTO res SELECT 'mesmo_numero', (selfservice_confirmation_order_ids('00000000-0000-0000-0000-0000000000a1', '5511945464979'))[1]::text;

-- Confirmação real (trecho corrigido): pedido passa ao número que enviou e o digitado fica guardado.
INSERT INTO wm VALUES ('5511942464979', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO res SELECT 'confirmacao_numero', whatsapp FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c1';
INSERT INTO res SELECT 'confirmacao_guardou', other_phones->0->>'phone' || ':' || (other_phones->0->>'source') FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c1';

-- Troca manual pela equipe.
CREATE FUNCTION pg_temp.try_set(p_c uuid, p_phone text, p_order uuid) RETURNS text LANGUAGE plpgsql AS $$
BEGIN RETURN (public.live_customer_phone_set(p_c, p_phone, p_order))::text; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;
INSERT INTO res VALUES ('sem_login', pg_temp.try_set('00000000-0000-0000-0000-0000000000c3', '11977776666', NULL));
SELECT set_config('test.uid', '00000000-0000-0000-0000-0000000000b9', false);
INSERT INTO res VALUES ('fora_da_equipe', pg_temp.try_set('00000000-0000-0000-0000-0000000000c3', '11977776666', NULL));
SELECT set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', false);
INSERT INTO res SELECT 'invalido', (live_customer_phone_set('00000000-0000-0000-0000-0000000000c3', '1234', NULL))->>'reason';
SELECT live_customer_phone_set('00000000-0000-0000-0000-0000000000c3', '(11) 97777-6666', NULL);
INSERT INTO res SELECT 'troca', whatsapp || '|' || (other_phones->0->>'phone') || ':' || (other_phones->0->>'source') FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c3';
-- voltar para o antigo: troca os dois de lugar, sem duplicar
SELECT live_customer_phone_set('00000000-0000-0000-0000-0000000000c3', '5511988887777', NULL);
INSERT INTO res SELECT 'destroca', whatsapp || '|' || jsonb_array_length(other_phones)::text || '|' || (other_phones->0->>'phone') FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c3';
-- excluir o outro número
SELECT live_customer_phone_remove('00000000-0000-0000-0000-0000000000c3', '(11) 97777-6666');
INSERT INTO res SELECT 'excluiu', coalesce(other_phones::text, 'vazio') || '|' || whatsapp FROM customers WHERE id = '00000000-0000-0000-0000-0000000000c3';
-- ficha do pedido acompanha e avisa quando o número já é de outro @
INSERT INTO res SELECT 'aviso_outro_arroba', (live_customer_phone_set('00000000-0000-0000-0000-0000000000c1', '5511988887777', '00000000-0000-0000-0000-000000000001'))->'shared_with'->>0;
INSERT INTO res SELECT 'ficha_do_pedido', whatsapp FROM customer_registrations WHERE order_id = '00000000-0000-0000-0000-000000000001';
INSERT INTO res SELECT 'anon_executa', has_function_privilege('anon', 'public.live_customer_phone_set(uuid,text,uuid)', 'EXECUTE')::text;
SELECT 'RESULT_JSON:' || jsonb_object_agg(k, v)::text FROM res;
ROLLBACK;
