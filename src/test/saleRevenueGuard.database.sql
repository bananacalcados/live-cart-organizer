\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-0000000000aa'::uuid $$;
CREATE TYPE app_role AS ENUM ('admin','manager','user');
CREATE TYPE pedido_status_cancelamento AS ENUM ('ativo','cancelado');
CREATE TYPE pedido_motivo_cancelamento AS ENUM ('troca','devolucao');
CREATE TYPE pos_revenue_attribution AS ENUM ('store','site_pickup_only');
CREATE FUNCTION has_role(u uuid, r app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION has_module_access(u uuid, m text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION _exchange_desk_staff(u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE pos_sellers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text);
CREATE TABLE pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid DEFAULT '00000000-0000-0000-0000-00000000000b', seller_id uuid,
  customer_name text, status text NOT NULL DEFAULT 'paid', status_cancelamento pedido_status_cancelamento NOT NULL DEFAULT 'ativo', motivo_cancelamento pedido_motivo_cancelamento,
  revenue_attribution pos_revenue_attribution NOT NULL DEFAULT 'store', total numeric NOT NULL DEFAULT 359.99, subtotal numeric NOT NULL DEFAULT 359.99, discount numeric NOT NULL DEFAULT 0,
  shipping_cost numeric NOT NULL DEFAULT 0, payment_details jsonb, sale_type text NOT NULL DEFAULT 'online', expedition_stage text DEFAULT 'conferencia', expedition_waiting_products boolean NOT NULL DEFAULT false,
  expedition_deleted_at timestamptz, expedition_deleted_by uuid, shipped_at timestamptz, notes text, source_order_id uuid);
CREATE TABLE pos_sale_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sale_id uuid, expedition_completed_qty numeric DEFAULT 0);
CREATE TABLE trocas_devolucoes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tipo text NOT NULL DEFAULT 'troca', status text NOT NULL DEFAULT 'aguardando_retorno', pedido_original_id uuid, pedido_novo_id uuid,
  diferenca_venda_id uuid, voucher_id uuid, gateway_refund_id uuid, cancelada_em timestamptz, cancelada_por uuid, motivo_cancelamento_troca text, updated_at timestamptz);
CREATE TABLE trocas_devolucoes_itens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), troca_devolucao_id uuid, direcao text, estado_estoque text, updated_at timestamptz);
CREATE TABLE gateway_refunds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text, source_id uuid, status text);
-- Cópia da trava real que tira venda cancelada da Expedição (ordem dos gatilhos é o que está em teste).
CREATE FUNCTION pos_sales_cancel_leaves_expedition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_cancel boolean := NEW.status = 'cancelled' OR NEW.status_cancelamento::text = 'cancelado';
BEGIN
  IF v_cancel AND NEW.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia') THEN
    IF NOT EXISTS (SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id = NEW.id AND coalesce(i.expedition_completed_qty,0) > 0) THEN
      NEW.expedition_stage := 'cancelado'; NEW.expedition_waiting_products := false;
    END IF;
  ELSIF NOT v_cancel AND NEW.expedition_stage = 'cancelado' AND NEW.sale_type IN ('live','online') THEN
    NEW.expedition_stage := 'novo';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_pos_sales_cancel_leaves_expedition BEFORE UPDATE OF status, status_cancelamento ON pos_sales FOR EACH ROW
  WHEN (old.status IS DISTINCT FROM new.status OR old.status_cancelamento IS DISTINCT FROM new.status_cancelamento) EXECUTE FUNCTION pos_sales_cancel_leaves_expedition();
\ir saleRevenueGuard.migration.sql
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
ALTER TABLE trocas_devolucoes ADD COLUMN estorno_forma text, ADD COLUMN resolucao_diferenca text, ADD COLUMN historico_reposicao jsonb,
  ADD COLUMN codigo_postagem_reversa text, ADD COLUMN devolucao_doc_id uuid, ADD COLUMN codigo_devolucao text;
\ir saleRevenueGuard.convert.migration.sql
CREATE TEMP TABLE results(caso text, resultado text);
CREATE FUNCTION t_state(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT status || '|' || status_cancelamento || '|' || coalesce(motivo_cancelamento::text,'-') || '|' || expedition_stage FROM pos_sales WHERE id = p $$;
CREATE FUNCTION t_log(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT coalesce(string_agg(value_before || '>' || value_after || '(' || difference || ') ' || array_to_string(changed_fields,'+') || ': ' || reason, ' / ' ORDER BY changed_at, id), 'sem registro') FROM pos_sale_revenue_log WHERE sale_id = p $$;
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado: ' || SQLERRM; END $$;

DO $$ DECLARE ana uuid; bia uuid; a uuid; b uuid; c uuid; d uuid; e uuid; f uuid; g uuid; h uuid; k uuid; m uuid; n uuid; td uuid; td2 uuid; BEGIN
  INSERT INTO pos_sellers(name) VALUES ('Ana Clara') RETURNING id INTO ana;
  INSERT INTO pos_sellers(name) VALUES ('Bia') RETURNING id INTO bia;

  -- Aba antiga abrindo TROCA total: update é neutralizado e a venda fica na Expedição.
  INSERT INTO pos_sales(seller_id, customer_name) VALUES (ana, 'Cliente A') RETURNING id INTO a;
  UPDATE pos_sales SET status_cancelamento='cancelado', motivo_cancelamento='troca' WHERE id = a;
  INSERT INTO results VALUES ('troca_antiga_neutralizada', t_state(a)), ('troca_antiga_log', t_log(a));

  -- Devolução aberta (comportamento atual mantido) e devolução concluída total.
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage) VALUES (ana, 'Cliente B', 'concluido') RETURNING id INTO b;
  UPDATE pos_sales SET status_cancelamento='cancelado', motivo_cancelamento='devolucao' WHERE id = b;
  INSERT INTO results VALUES ('devolucao_aberta', t_state(b));
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage) VALUES (ana, 'Cliente C', 'concluido') RETURNING id INTO c;
  UPDATE pos_sales SET status='cancelled', status_cancelamento='cancelado', motivo_cancelamento='devolucao' WHERE id = c;
  INSERT INTO results VALUES ('devolucao_concluida', t_state(c)), ('devolucao_concluida_log', t_log(c));

  -- Cancelamento real com motivo troca (status cancelled) e estorno continuam passando.
  INSERT INTO pos_sales(seller_id, customer_name) VALUES (ana, 'Cliente D') RETURNING id INTO d;
  UPDATE pos_sales SET status='cancelled', status_cancelamento='cancelado', motivo_cancelamento='troca' WHERE id = d;
  INSERT INTO results VALUES ('cancelamento_real_troca', t_state(d));
  INSERT INTO pos_sales(seller_id, customer_name) VALUES (ana, 'Cliente E') RETURNING id INTO e;
  UPDATE pos_sales SET status='cancelled', status_cancelamento='cancelado' WHERE id = e;
  INSERT INTO results VALUES ('estorno', t_state(e)), ('estorno_log', t_log(e));

  -- Cancelar a troca reativa a venda que tinha saído (dado antigo).
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage) VALUES (ana, 'Cliente F', 'concluido') RETURNING id INTO f;
  ALTER TABLE pos_sales DISABLE TRIGGER ab_pos_sales_troca_keeps_revenue;
  UPDATE pos_sales SET status_cancelamento='cancelado', motivo_cancelamento='troca' WHERE id = f;
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES (ana, 'Cliente G', 'concluido', 'cancelado', 'troca') RETURNING id INTO g;
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES (ana, 'Cliente H', 'concluido', 'cancelado', 'troca') RETURNING id INTO h;
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES (ana, 'Cliente K', 'concluido', 'cancelado', 'devolucao') RETURNING id INTO k;
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage, status, status_cancelamento, motivo_cancelamento) VALUES (ana, 'Cliente M', 'concluido', 'cancelled', 'cancelado', 'troca') RETURNING id INTO m;
  INSERT INTO pos_sales(seller_id, customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES (ana, 'Cliente N', 'concluido', 'cancelado', 'troca') RETURNING id INTO n;
  ALTER TABLE pos_sales ENABLE TRIGGER ab_pos_sales_troca_keeps_revenue;
  DELETE FROM pos_sale_revenue_log WHERE sale_id = f;

  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (f) RETURNING id INTO td;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('cancelar_troca_reativa', t_state(f)), ('cancelar_troca_reativa_log', t_log(f));

  -- Com estorno ativo: não reativa.
  INSERT INTO gateway_refunds(source, source_id, status) VALUES ('pos_sale', g, 'aguardando_aprovacao');
  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (g) RETURNING id INTO td;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('com_estorno_nao_reativa', t_state(g));
  -- Estorno recusado não segura.
  INSERT INTO gateway_refunds(source, source_id, status) VALUES ('pos_sale', n, 'recusado');
  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (n) RETURNING id INTO td;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('estorno_recusado_reativa', t_state(n));
  -- Com outra troca aberta: não reativa.
  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (h) RETURNING id INTO td;
  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (h) RETURNING id INTO td2;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('outra_troca_aberta_nao_reativa', t_state(h));
  PERFORM exchange_cancel(td2, 'cliente desistiu');
  INSERT INTO results VALUES ('ultima_troca_cancelada_reativa', t_state(h));
  -- Com devolução concluída: não reativa.
  INSERT INTO trocas_devolucoes(pedido_original_id, tipo, status) VALUES (k, 'devolucao', 'concluida');
  INSERT INTO trocas_devolucoes(pedido_original_id, tipo) VALUES (k, 'devolucao') RETURNING id INTO td;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('devolucao_concluida_nao_reativa', t_state(k));
  -- Venda realmente cancelada: não reativa.
  INSERT INTO trocas_devolucoes(pedido_original_id) VALUES (m) RETURNING id INTO td;
  PERFORM exchange_cancel(td, 'cliente desistiu');
  INSERT INTO results VALUES ('cancelada_de_verdade_nao_reativa', t_state(m));

  -- Histórico: valor, vendedora, pagamento normal e exclusão.
  INSERT INTO pos_sales(seller_id, customer_name) VALUES (ana, 'Cliente V') RETURNING id INTO a;
  UPDATE pos_sales SET total = 300 WHERE id = a;
  UPDATE pos_sales SET seller_id = bia WHERE id = a;
  UPDATE pos_sales SET status = 'completed' WHERE id = a;
  UPDATE pos_sales SET notes = 'x' WHERE id = a;
  INSERT INTO results VALUES ('log_valor_e_vendedora', t_log(a));
  INSERT INTO results SELECT 'log_vendedoras', (SELECT name FROM pos_sellers WHERE id = old_seller_id) || '>' || (SELECT name FROM pos_sellers WHERE id = new_seller_id)
    FROM pos_sale_revenue_log WHERE sale_id = a AND 'seller_id' = ANY(changed_fields);
  INSERT INTO pos_sales(seller_id, customer_name, status) VALUES (ana, 'Cliente P', 'online_pending') RETURNING id INTO b;
  UPDATE pos_sales SET total = 200 WHERE id = b;
  UPDATE pos_sales SET status = 'paid' WHERE id = b;
  INSERT INTO results VALUES ('pagamento_normal_sem_log', t_log(b));
  -- Frete dentro do total não entra no valor contado.
  INSERT INTO pos_sales(seller_id, customer_name, total, subtotal, payment_details) VALUES (ana, 'Cliente Frete', 120, 100, '{"shipping_amount": 20}') RETURNING id INTO c;
  UPDATE pos_sales SET status = 'cancelled' WHERE id = c;
  INSERT INTO results VALUES ('log_sem_frete', t_log(c));
  UPDATE pos_sales SET revenue_attribution = 'site_pickup_only' WHERE id = a;
  INSERT INTO results SELECT 'log_retirada_site', reason FROM pos_sale_revenue_log WHERE sale_id = a AND 'revenue_attribution' = ANY(changed_fields);
  INSERT INTO pos_sales(seller_id, customer_name, total) VALUES (ana, 'Cliente X', 50) RETURNING id INTO d;
  DELETE FROM pos_sales WHERE id = d;
  INSERT INTO results VALUES ('log_exclusao', t_log(d));

  -- Falha no registro nunca impede a venda.
  ALTER TABLE pos_sale_revenue_log ADD CONSTRAINT quebra CHECK (reason <> 'Venda cancelada') NOT VALID;
  INSERT INTO pos_sales(seller_id, customer_name) VALUES (ana, 'Cliente Z') RETURNING id INTO e;
  UPDATE pos_sales SET status = 'cancelled' WHERE id = e;
  INSERT INTO results VALUES ('falha_no_log_nao_trava', t_state(e) || ' / ' || t_log(e));
  ALTER TABLE pos_sale_revenue_log DROP CONSTRAINT quebra;
END $$;

-- Devolução convertida em troca devolve a venda ao faturamento; com outra devolução aberta, não.
DO $$ DECLARE a uuid; b uuid; td uuid; BEGIN
  INSERT INTO pos_sales(customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES ('Cliente Conv', 'concluido', 'cancelado', 'devolucao') RETURNING id INTO a;
  INSERT INTO trocas_devolucoes(pedido_original_id, tipo) VALUES (a, 'devolucao') RETURNING id INTO td;
  PERFORM exchange_convert_return_to_exchange(td, 'cliente preferiu trocar');
  INSERT INTO results VALUES ('converter_em_troca_reativa', t_state(a)), ('converter_em_troca_log', t_log(a)),
    ('converter_em_troca_tipo', (SELECT tipo FROM trocas_devolucoes WHERE id = td));
  INSERT INTO pos_sales(customer_name, expedition_stage, status_cancelamento, motivo_cancelamento) VALUES ('Cliente Conv2', 'concluido', 'cancelado', 'devolucao') RETURNING id INTO b;
  INSERT INTO trocas_devolucoes(pedido_original_id, tipo) VALUES (b, 'devolucao');
  INSERT INTO trocas_devolucoes(pedido_original_id, tipo) VALUES (b, 'devolucao') RETURNING id INTO td;
  PERFORM exchange_convert_return_to_exchange(td, NULL);
  INSERT INTO results VALUES ('converter_com_outra_devolucao', t_state(b));
END $$;

-- Segurança: equipe só lê; ninguém grava pelo front; sem acesso anônimo.
INSERT INTO results VALUES
 ('rls_ligada', (SELECT relrowsecurity::text FROM pg_class WHERE relname = 'pos_sale_revenue_log')),
 ('anon_le', has_table_privilege('anon', 'pos_sale_revenue_log', 'SELECT')::text),
 ('equipe_le', has_table_privilege('authenticated', 'pos_sale_revenue_log', 'SELECT')::text),
 ('equipe_grava', (has_table_privilege('authenticated', 'pos_sale_revenue_log', 'INSERT') OR has_table_privilege('authenticated', 'pos_sale_revenue_log', 'UPDATE') OR has_table_privilege('authenticated', 'pos_sale_revenue_log', 'DELETE'))::text),
 ('ordem_gatilhos', (SELECT string_agg(tgname, ' < ' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'pos_sales'::regclass AND NOT tgisinternal AND tgtype & 2 = 2 AND tgtype & 16 = 16));
SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
