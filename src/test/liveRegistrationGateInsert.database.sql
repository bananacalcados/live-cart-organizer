\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE TABLE public.events(id uuid PRIMARY KEY);
CREATE TABLE public.customers(id uuid PRIMARY KEY);
CREATE TABLE public.orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid, customer_id uuid, products jsonb);
-- Cliente sempre com cadastro pendente: o teste é só sobre a liberação.
CREATE FUNCTION public.live_registration_gate(uuid, uuid, uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"blocked":true}'::jsonb $$;
\ir fixtures/liveRegistrationCartGuard.sql
INSERT INTO events VALUES ('00000000-0000-0000-0000-0000000000e1');
INSERT INTO customers VALUES ('00000000-0000-0000-0000-0000000000c1'), ('00000000-0000-0000-0000-0000000000c2');
SELECT set_config('test.uid', '00000000-0000-0000-0000-0000000000a1', false);
CREATE TEMP TABLE res(k text PRIMARY KEY, v text);
CREATE FUNCTION pg_temp.new_cart(p_customer text, p_override boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_used uuid;
BEGIN
  IF p_override THEN
    INSERT INTO live_registration_gate_overrides(event_id, customer_id, created_by)
    VALUES ('00000000-0000-0000-0000-0000000000e1', p_customer::uuid, auth.uid());
  END IF;
  BEGIN
    INSERT INTO orders(event_id, customer_id, products)
    VALUES ('00000000-0000-0000-0000-0000000000e1', p_customer::uuid, '[{"quantity":1}]') RETURNING id INTO v_order;
    SET CONSTRAINTS ALL IMMEDIATE; -- mesma conferência que o fim da transação faz
    SET CONSTRAINTS ALL DEFERRED;
  EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
  END;
  SELECT consumed_order_id INTO v_used FROM live_registration_gate_overrides
   WHERE customer_id = p_customer::uuid AND consumed_at IS NOT NULL ORDER BY consumed_at DESC LIMIT 1;
  RETURN CASE WHEN v_used = v_order THEN 'criado' ELSE 'criado_sem_marcar' END;
END $$;
-- 1) Como estava em produção: liberação dada, carrinho novo recusado mesmo assim.
INSERT INTO res VALUES ('antes', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c1', true));
\ir liveRegistrationGateInsert.migration.sql
-- 2) Depois: a mesma liberação (ainda válida) cria o carrinho e fica marcada com o pedido.
INSERT INTO res VALUES ('depois', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c1', false));
-- 3) Liberação já usada não vale de novo.
INSERT INTO res VALUES ('reuso', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c1', false));
-- 4) Sem liberação continua barrado.
INSERT INTO res VALUES ('sem_liberacao', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c2', false));
-- 5) Liberação de outra pessoa da equipe não serve.
INSERT INTO live_registration_gate_overrides(event_id, customer_id, created_by)
VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000a2');
INSERT INTO res VALUES ('de_outra_pessoa', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c2', false));
-- 6) Qualquer conta da equipe que liberou consegue (não depende de ser administradora).
SELECT set_config('test.uid', '00000000-0000-0000-0000-0000000000a2', false);
INSERT INTO res VALUES ('outra_conta', pg_temp.new_cart('00000000-0000-0000-0000-0000000000c2', false));
-- 7) Acrescentar item em carrinho que já existe segue funcionando com liberação.
DO $$ DECLARE v_order uuid; v_state text := 'ok';
BEGIN
  SELECT id INTO v_order FROM orders WHERE customer_id = '00000000-0000-0000-0000-0000000000c2' LIMIT 1;
  INSERT INTO live_registration_gate_overrides(event_id, customer_id, order_id, created_by)
  VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c2', v_order, auth.uid());
  BEGIN UPDATE orders SET products = '[{"quantity":2}]' WHERE id = v_order; SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN v_state := SQLSTATE; END;
  INSERT INTO res VALUES ('acrescimo', v_state);
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(k, v)::text FROM res;
ROLLBACK;
