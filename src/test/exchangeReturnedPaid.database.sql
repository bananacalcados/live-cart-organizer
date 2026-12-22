\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE pos_sales(id uuid PRIMARY KEY, discount numeric, external_source text, sale_type text, payment_details jsonb);
CREATE TABLE pos_sale_items(sale_id uuid, unit_price numeric, quantity int);
CREATE TABLE trocas_devolucoes(id uuid PRIMARY KEY, pedido_original_id uuid);
CREATE TABLE trocas_devolucoes_itens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), troca_devolucao_id uuid, direcao text, valor_unitario numeric, quantidade int);
\ir exchangeReturnedPaid.function.sql
-- 1) Caso real: produto de R$ 359,99 comprado com R$ 209,99 de desconto (pagou R$ 150,00 + frete).
INSERT INTO pos_sales VALUES ('00000000-0000-0000-0000-0000000000a1', 209.99, NULL, 'online', '{}');
INSERT INTO pos_sale_items VALUES ('00000000-0000-0000-0000-0000000000a1', 359.99, 1);
INSERT INTO trocas_devolucoes VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, valor_unitario, quantidade) VALUES
  ('00000000-0000-0000-0000-0000000000b1', 'devolvido', 359.99, 1), ('00000000-0000-0000-0000-0000000000b1', 'reposicao', 400, 1);
-- 2) Registro que já nasceu com o valor pago: não desconta de novo.
INSERT INTO trocas_devolucoes VALUES ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, valor_unitario, quantidade) VALUES ('00000000-0000-0000-0000-0000000000b2', 'devolvido', 150, 1);
-- 3) Venda sem desconto: valor cheio.
INSERT INTO pos_sales VALUES ('00000000-0000-0000-0000-0000000000a3', 0, NULL, 'live', '{}');
INSERT INTO pos_sale_items VALUES ('00000000-0000-0000-0000-0000000000a3', 199.99, 1);
INSERT INTO trocas_devolucoes VALUES ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a3');
INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, valor_unitario, quantidade) VALUES ('00000000-0000-0000-0000-0000000000b3', 'devolvido', 199.99, 1);
-- 4) Venda-espelho de outra troca: o "desconto" é crédito já pago, não promoção.
INSERT INTO pos_sales VALUES ('00000000-0000-0000-0000-0000000000a4', 100, 'troca', 'exchange', '{}');
INSERT INTO pos_sale_items VALUES ('00000000-0000-0000-0000-0000000000a4', 300, 1);
INSERT INTO trocas_devolucoes VALUES ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000a4');
INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, valor_unitario, quantidade) VALUES ('00000000-0000-0000-0000-0000000000b4', 'devolvido', 300, 1);
-- 5) Dois itens, 10% de desconto na venda, devolve só um.
INSERT INTO pos_sales VALUES ('00000000-0000-0000-0000-0000000000a5', 30, NULL, 'online', '{}');
INSERT INTO pos_sale_items VALUES ('00000000-0000-0000-0000-0000000000a5', 200, 1), ('00000000-0000-0000-0000-0000000000a5', 100, 1);
INSERT INTO trocas_devolucoes VALUES ('00000000-0000-0000-0000-0000000000b5', '00000000-0000-0000-0000-0000000000a5');
INSERT INTO trocas_devolucoes_itens(troca_devolucao_id, direcao, valor_unitario, quantidade) VALUES ('00000000-0000-0000-0000-0000000000b5', 'devolvido', 200, 1);
CREATE FUNCTION pg_temp.paid(n text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(valor_pago::text, ',' ORDER BY valor_pago), 'vazio') FROM exchange_returned_paid_items(ARRAY[('00000000-0000-0000-0000-0000000000' || n)::uuid]) $$;
SELECT 'RESULT_JSON:' || jsonb_build_object(
  'promo', pg_temp.paid('b1'), 'ja_liquido', pg_temp.paid('b2'), 'sem_desconto', pg_temp.paid('b3'),
  'espelho', pg_temp.paid('b4'), 'parcial', pg_temp.paid('b5'),
  'anon', has_function_privilege('anon', 'exchange_returned_paid_items(uuid[])', 'execute')::text)::text;
ROLLBACK;
