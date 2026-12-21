-- Banco descartável: regra "prazo pela data do primeiro pedido da cliente" aplicada sobre as funções atuais de produção (cópia em fixtures).
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE _ctx(role text); INSERT INTO _ctx VALUES ('service_role');
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT role FROM public._ctx $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TABLE pos_sales(id uuid PRIMARY KEY,source_order_id uuid,external_order_id text,tiny_order_number text,created_at timestamptz DEFAULT now(),sales_channel text DEFAULT 'site',shipped_at timestamptz,expedition_finished_at timestamptz,status text);
CREATE TABLE shipment_simulations(id uuid DEFAULT gen_random_uuid(),sale_id uuid,order_reference text,created_at timestamptz DEFAULT now(),merged_into_id uuid,delivered_at timestamptz,delivered_source text,real_carrier text,real_tracking_code text,posted_at timestamptz);
CREATE TABLE support_settings(id boolean DEFAULT true,exchange_window_days int DEFAULT 7,return_window_days int DEFAULT 7,defect_window_days int DEFAULT 90,late_exchange_max_days int DEFAULT 14,late_exchange_fee numeric DEFAULT 30);
INSERT INTO support_settings DEFAULT VALUES;
CREATE TABLE orders(id uuid,shopify_order_id text,shopify_order_name text);
CREATE TABLE expedition_orders(shopify_order_id text,shopify_order_number text,shopify_order_name text,freight_tracking_code text,created_at timestamptz);
CREATE TABLE product_defect_reports(sale_id uuid,status text);
CREATE TABLE exchange_late_fees(sale_id uuid,fee_sale_id uuid,created_at timestamptz);
CREATE TABLE support_auto_suggestions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,delivery_evidence jsonb NOT NULL DEFAULT '{}');
CREATE TABLE whatsapp_conversations(phone text,whatsapp_number_id uuid,is_group boolean DEFAULT false,channel text DEFAULT 'whatsapp',last_message_at timestamptz DEFAULT now());
CREATE TABLE whatsapp_messages(phone text,whatsapp_number_id uuid,message text,direction text,created_at timestamptz);
CREATE TABLE whatsapp_messages_archive(LIKE whatsapp_messages);
CREATE FUNCTION pickup_delivery_guard(pos_sales) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"pickup":false}'::jsonb$$;
\ir fixtures/supportRequestAnchorBefore.sql
\ir supportRequestAnchor.migration.sql
-- Rodar de novo não pode quebrar nem aplicar duas vezes.
\ir supportRequestAnchor.migration.sql

CREATE TABLE res(k text PRIMARY KEY, v text);
CREATE FUNCTION t_sale(days numeric) RETURNS uuid LANGUAGE plpgsql AS $$DECLARE s uuid := gen_random_uuid(); BEGIN
  INSERT INTO pos_sales(id, shipped_at, status) VALUES (s, now() - make_interval(secs => (days + 3) * 86400), 'completed');
  INSERT INTO shipment_simulations(sale_id, delivered_at, delivered_source) VALUES (s, now() - make_interval(secs => days * 86400), 'carrier');
  RETURN s; END$$;
CREATE FUNCTION t_el(e jsonb) RETURNS text LANGUAGE sql AS $$ SELECT (e->>'eligible') || '|' || (e->>'reason') || '|' || coalesce(e->>'deadline_basis', '-') $$;

DO $$
DECLARE s uuid; sg uuid; d timestamptz; r jsonb;
BEGIN
  -- (a) Caso Klautau: entregue há 7 dias e 1 hora; pediu 5 minutos depois da entrega; resposta só agora.
  s := t_sale(7 + 1.0/24); SELECT delivered_at INTO d FROM shipment_simulations WHERE sale_id = s;
  INSERT INTO res VALUES ('klautau_sem_data_do_pedido', t_el(check_exchange_eligibility(s::text, 'troca')));
  INSERT INTO res VALUES ('klautau_com_data_do_pedido', t_el(support_request_eligibility(s, 'troca', NULL, d + interval '5 minutes')));
  INSERT INTO res VALUES ('klautau_devolucao', t_el(support_request_eligibility(s, 'devolucao', NULL, d + interval '5 minutes')));
  INSERT INTO res VALUES ('simulacao_nao_grava', t_el(check_exchange_eligibility(s::text, 'troca')));
  -- Envio real: grava, e a Central (que chama a regra sem a data) passa a enxergar dentro do prazo.
  INSERT INTO support_auto_suggestions(phone) VALUES ('5531988130775') RETURNING id INTO sg;
  r := support_request_eligibility(s, 'troca', NULL, d + interval '5 minutes', NULL, NULL, true, sg);
  INSERT INTO res VALUES ('central_enxerga', t_el(check_exchange_eligibility(s::text, 'troca')));
  INSERT INTO res VALUES ('central_devolucao_enxerga', t_el(check_exchange_eligibility(s::text, 'devolucao')));
  INSERT INTO res VALUES ('data_gravada', ((SELECT (request_evidence->s::text->>'at')::timestamptz FROM support_auto_suggestions WHERE id = sg) = d + interval '5 minutes')::text);
  -- Pedido posterior não substitui a primeira data.
  r := support_request_eligibility(s, 'troca', NULL, d + interval '3 days', NULL, NULL, true, sg);
  INSERT INTO res VALUES ('primeira_data_fica', ((r->>'requested_at')::timestamptz = d + interval '5 minutes')::text);

  -- (b) Primeiro pedido no 9º dia, resposta no 12º e no 20º: troca com frete por conta da cliente; devolução encerrada.
  s := t_sale(12); SELECT delivered_at INTO d FROM shipment_simulations WHERE sale_id = s;
  INSERT INTO res VALUES ('dia9_resposta_dia12', t_el(support_request_eligibility(s, 'troca', NULL, d + interval '8 days 2 hours')));
  INSERT INTO res VALUES ('dia9_taxa', support_request_eligibility(s, 'troca', NULL, d + interval '8 days 2 hours')->>'fee');
  s := t_sale(20); SELECT delivered_at INTO d FROM shipment_simulations WHERE sale_id = s;
  INSERT INTO res VALUES ('dia9_resposta_dia20', t_el(support_request_eligibility(s, 'troca', NULL, d + interval '8 days 2 hours')));
  INSERT INTO res VALUES ('dia9_devolucao', t_el(support_request_eligibility(s, 'devolucao', NULL, d + interval '8 days 2 hours')));
  INSERT INTO res VALUES ('dia20_sem_pedido_anterior', t_el(check_exchange_eligibility(s::text, 'troca')));
  -- Primeiro pedido no 15º dia: continua encerrado.
  INSERT INTO res VALUES ('pedido_dia15', t_el(support_request_eligibility(s, 'troca', NULL, d + interval '15 days')));
  -- Mensagem anterior à entrega não conta.
  s := t_sale(9); SELECT delivered_at INTO d FROM shipment_simulations WHERE sale_id = s;
  INSERT INTO res VALUES ('pedido_antes_da_entrega', t_el(support_request_eligibility(s, 'troca', NULL, d - interval '1 hour')));
  -- Pedido dentro do prazo, mas há mais de 30 dias: não reabre.
  s := t_sale(40); SELECT delivered_at INTO d FROM shipment_simulations WHERE sale_id = s;
  INSERT INTO res VALUES ('pedido_ha_mais_de_30_dias', t_el(support_request_eligibility(s, 'troca', NULL, d + interval '2 days')));
  -- Dentro do prazo normal nada muda.
  s := t_sale(3);
  INSERT INTO res VALUES ('dia3_normal', t_el(check_exchange_eligibility(s::text, 'troca')));
  -- Defeito fora do prazo sem pedido anterior: segue pedindo aprovação.
  s := t_sale(30);
  INSERT INTO res VALUES ('defeito_dia30', t_el(check_exchange_eligibility(s::text, 'troca', NULL, 'defeito')));
  -- Data futura é recusada.
  BEGIN PERFORM support_request_eligibility(s, 'troca', NULL, now() + interval '1 hour'); INSERT INTO res VALUES ('data_futura', 'aceitou');
  EXCEPTION WHEN OTHERS THEN INSERT INTO res VALUES ('data_futura', SQLERRM); END;
END $$;

-- Mensagens da cliente em todas as instâncias do telefone, só recebidas, dentro do período.
DO $$
DECLARE a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); t0 timestamptz := now() - interval '8 days'; r jsonb;
BEGIN
  INSERT INTO whatsapp_conversations(phone, whatsapp_number_id) VALUES ('5531988130775', a), ('553188130775', b), ('5531988130775', c), ('5531911112222', a);
  INSERT INTO whatsapp_messages VALUES
    ('5531988130775', a, 'antes da entrega', 'incoming', t0 - interval '1 day'),
    ('5531988130775', a, 'ficou apertado, quero trocar', 'incoming', t0 + interval '5 minutes'),
    ('5531988130775', a, 'resposta da loja', 'outgoing', t0 + interval '10 minutes'),
    ('553188130775', b, 'Nike Air Force 41', 'incoming', t0 + interval '2 days'),
    ('5531911112222', a, 'outra cliente', 'incoming', t0 + interval '1 hour');
  INSERT INTO whatsapp_messages_archive VALUES ('5531988130775', c, 'mensagem arquivada', 'incoming', t0 + interval '3 days');
  r := support_customer_messages_window('5531988130775', t0, now());
  INSERT INTO res VALUES ('janela_mensagens', (SELECT string_agg(x->>'text', ' / ' ORDER BY (x->>'at')::timestamptz) FROM jsonb_array_elements(r) x));
  UPDATE _ctx SET role = 'authenticated';
  BEGIN PERFORM support_customer_messages_window('5531988130775', t0, now()); INSERT INTO res VALUES ('janela_sem_servico', 'aceitou');
  EXCEPTION WHEN OTHERS THEN INSERT INTO res VALUES ('janela_sem_servico', SQLERRM); END;
  BEGIN PERFORM support_request_eligibility(gen_random_uuid(), 'troca', NULL, now()); INSERT INTO res VALUES ('prazo_sem_servico', 'aceitou');
  EXCEPTION WHEN OTHERS THEN INSERT INTO res VALUES ('prazo_sem_servico', SQLERRM); END;
  UPDATE _ctx SET role = 'service_role';
END $$;
INSERT INTO res VALUES ('grants', concat_ws('|',
  has_function_privilege('anon','public.support_request_eligibility(uuid,text,text,timestamptz,date,jsonb,boolean,uuid)','execute'),
  has_function_privilege('authenticated','public.support_request_eligibility(uuid,text,text,timestamptz,date,jsonb,boolean,uuid)','execute'),
  has_function_privilege('authenticated','public.support_customer_messages_window(text,timestamptz,timestamptz)','execute'),
  has_function_privilege('authenticated','public._support_request_anchor(uuid[],timestamptz)','execute'),
  has_function_privilege('service_role','public.support_request_eligibility(uuid,text,text,timestamptz,date,jsonb,boolean,uuid)','execute')));
INSERT INTO res SELECT 'agrupado_usa_a_regra', string_agg(p.proname || '=' || (position('_support_request_anchor(l.group_sale_ids' in pg_get_functiondef(p.oid)) > 0)::text, ',' ORDER BY p.proname)
  FROM pg_proc p WHERE p.proname IN ('_central_group_context', 'central_submit_group_atomic');
\t on
\a
SELECT 'RESULT_JSON:' || jsonb_object_agg(k, v)::text FROM res;
