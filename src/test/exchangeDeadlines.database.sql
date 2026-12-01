\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.ctx(role text, uid uuid); INSERT INTO auth.ctx VALUES ('service_role', NULL);
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT role FROM auth.ctx $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.ctx $$;
CREATE TABLE support_settings(id boolean PRIMARY KEY DEFAULT true, exchange_window_days int DEFAULT 7, return_window_days int DEFAULT 7, defect_window_days int DEFAULT 90, late_exchange_fee numeric DEFAULT 30, late_exchange_max_days int DEFAULT 14);
INSERT INTO support_settings DEFAULT VALUES;
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), source_order_id uuid, external_order_id text, tiny_order_number text,
  sales_channel text DEFAULT 'site', shipped_at timestamptz, store_id uuid DEFAULT gen_random_uuid(), stock_source_store_id uuid, seller_id uuid, customer_id uuid, customer_unified_id uuid,
  customer_name text, customer_phone text, customer_cpf text, customer_email text, customer_cep text, customer_city text, customer_state text, shipping_address jsonb,
  subtotal numeric, discount numeric, total numeric, shipping_cost numeric, status text DEFAULT 'paid', sale_type text, expedition_stage text, payment_gateway text, notes text, payment_details jsonb);
CREATE TABLE pos_sale_items(sale_id uuid, sku text, product_name text, quantity int, unit_price numeric, total_price numeric);
CREATE TABLE shipment_simulations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, order_reference text, real_tracking_code text, delivered_at timestamptz, delivered_source text,
  real_carrier text, posted_at timestamptz, merged_into_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE orders(id uuid, shopify_order_id text, shopify_order_name text);
CREATE TABLE expedition_orders(freight_tracking_code text, shopify_order_id text, shopify_order_number text, shopify_order_name text, created_at timestamptz);
CREATE TABLE product_defect_reports(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text, source_id text, sale_id uuid, occurred_at timestamptz DEFAULT now(), photo_url text);
CREATE FUNCTION pickup_delivery_guard(p pos_sales) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"pickup":false}'::jsonb $$;
CREATE FUNCTION _exchange_desk_staff(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
CREATE FUNCTION is_team_member(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT u IS NOT NULL $$;
\ir ../../supabase/tests/exchange_deadlines_prefix.sql
\ir ../../docs/database/20261201_exchange_deadlines.sql

-- Pedido entregue há N dias corridos (dia N = entre N-1 e N dias desde a entrega).
CREATE FUNCTION t_sale(n int) RETURNS uuid LANGUAGE plpgsql AS $$ DECLARE s uuid; BEGIN
  INSERT INTO pos_sales(shipped_at) VALUES (now() - make_interval(days => n + 3)) RETURNING id INTO s;
  INSERT INTO shipment_simulations(sale_id, delivered_at, delivered_source) VALUES (s, now() - make_interval(days => n - 1, hours => 12), 'carrier');
  RETURN s; END $$;
CREATE FUNCTION t_el(s uuid, tipo text, motivo text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT (e->>'eligible')||'|'||(e->>'reason') FROM (SELECT check_exchange_eligibility(s::text, tipo, NULL, motivo) e) x $$;
CREATE TEMP TABLE results(caso text, resultado text);
DO $$ DECLARE s uuid; l jsonb; l2 jsonb; d uuid; BEGIN
  s := t_sale(5); INSERT INTO results VALUES ('dia5_faixa', check_exchange_eligibility(s::text,'troca')->>'faixa');
  s := t_sale(10); INSERT INTO results VALUES ('dia10_faixa', check_exchange_eligibility(s::text,'troca')->>'faixa');
  s := t_sale(15); INSERT INTO results VALUES ('dia15_faixa', check_exchange_eligibility(s::text,'troca')->>'faixa');
  s := t_sale(30); INSERT INTO results VALUES ('dia30_nao_serviu', check_exchange_eligibility(s::text,'troca')->>'faixa');
  s := t_sale(30); INSERT INTO results VALUES ('dia30_defeito_faixa', check_exchange_eligibility(s::text,'troca',NULL,'defeito')->>'faixa');
  INSERT INTO results VALUES ('dia6_troca', t_el(t_sale(6),'troca'));
  INSERT INTO results VALUES ('dia8_troca', t_el(t_sale(8),'troca'));
  INSERT INTO results VALUES ('dia14_troca', t_el(t_sale(14),'troca'));
  INSERT INTO results VALUES ('dia15_troca', t_el(t_sale(15),'troca'));
  INSERT INTO results VALUES ('dia8_devolucao', t_el(t_sale(8),'devolucao'));
  INSERT INTO results VALUES ('dia30_defeito_dito', t_el(t_sale(30),'troca','defeito'));
  -- Frete pago libera a troca no 10º dia; link é reaproveitado, nunca duplicado.
  s := t_sale(10);
  l := exchange_late_fee_link(s); l2 := exchange_late_fee_link(s);
  INSERT INTO results VALUES ('link_frete_valor', l->>'total'), ('link_reaproveitado', (l2->>'sale_id' = l->>'sale_id')::text),
    ('dia10_sem_pagar', t_el(s,'troca'));
  UPDATE pos_sales SET status = 'paid' WHERE id = (l->>'sale_id')::uuid;
  INSERT INTO results VALUES ('dia10_frete_pago', t_el(s,'troca'));
  INSERT INTO results VALUES ('dia15_link', exchange_late_fee_link(t_sale(15))->>'reason');
  -- Defeito sem foto não pode ser aprovado; com foto e aprovado libera 90 dias; recusado não libera.
  s := t_sale(30);
  INSERT INTO product_defect_reports(source, source_id, sale_id, status) VALUES ('suporte_ia','x1',s,'aguardando_aprovacao') RETURNING id INTO d;
  UPDATE auth.ctx SET role='authenticated', uid=gen_random_uuid();
  BEGIN PERFORM product_defect_review(d, true); INSERT INTO results VALUES ('aprovar_sem_foto','aprovou');
  EXCEPTION WHEN others THEN INSERT INTO results VALUES ('aprovar_sem_foto','bloqueado'); END;
  UPDATE auth.ctx SET role='service_role', uid=NULL;
  INSERT INTO results VALUES ('dia30_defeito_sem_aprovacao', t_el(s,'troca','defeito'));
  UPDATE product_defect_reports SET photo_path = 'f.jpg' WHERE id = d;
  UPDATE auth.ctx SET role='authenticated', uid=gen_random_uuid();
  PERFORM product_defect_review(d, true);
  UPDATE auth.ctx SET role='service_role', uid=NULL;
  INSERT INTO results VALUES ('dia30_defeito_aprovado', t_el(s,'devolucao')), ('dia30_aprovado_central_sem_motivo', t_el(s,'troca'));
  s := t_sale(30);
  INSERT INTO product_defect_reports(source, source_id, sale_id, status, photo_path) VALUES ('suporte_ia','x2',s,'aguardando_aprovacao','f.jpg') RETURNING id INTO d;
  UPDATE auth.ctx SET role='authenticated', uid=gen_random_uuid();
  PERFORM product_defect_review(d, false);
  UPDATE auth.ctx SET role='service_role', uid=NULL;
  INSERT INTO results VALUES ('dia30_defeito_recusado', t_el(s,'troca','defeito'));
  s := t_sale(91);
  INSERT INTO product_defect_reports(source, source_id, sale_id, status, photo_path) VALUES ('suporte_ia','x3',s,'aprovado','f.jpg');
  INSERT INTO results VALUES ('dia91_defeito_aprovado', t_el(s,'troca','defeito'));
END $$;
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
