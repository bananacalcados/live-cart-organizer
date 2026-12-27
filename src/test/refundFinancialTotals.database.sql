CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.gateway_refunds(id uuid DEFAULT gen_random_uuid(), source text DEFAULT 'order', source_id uuid DEFAULT gen_random_uuid(), status text, amount numeric, created_at timestamptz DEFAULT '2026-12-01', completed_at timestamptz, approved_at timestamptz);
\ir ../../drizzle/migrations/0523_refund_failed_pending_visibility.sql
INSERT INTO gateway_refunds(status,amount) VALUES ('aguardando_aprovacao',100),('processando',200),('verificar',300),('falhou',40),('recusado',900);
INSERT INTO gateway_refunds(source_id,status,amount,created_at) VALUES
('00000000-0000-0000-0000-000000000001','falhou',999,'2026-12-01'),
('00000000-0000-0000-0000-000000000001','concluido',999,'2026-12-02'),
('00000000-0000-0000-0000-000000000002','falhou',80,'2026-12-01'),
('00000000-0000-0000-0000-000000000002','falhou',80,'2026-12-02');
INSERT INTO gateway_refunds(source,status,amount,completed_at,approved_at) VALUES
('order','concluido',15,'2026-12-26 12:00Z',null),
('pos_sale','concluido_manual',25,'2026-12-26 13:00Z',null),
('order','concluido',35,null,'2026-12-26 14:00Z'),
('order','concluido',200,'2026-12-25 23:59Z',null);
INSERT INTO gateway_refunds(status,amount,completed_at) SELECT 'concluido',1,'2026-12-26 15:00Z' FROM generate_series(1,1001);
DO $$ DECLARE r jsonb; BEGIN
r := refund_financial_totals('2026-12-26 00:00Z','2026-12-26 23:59:59Z');
IF r->>'open_amount' <> '720' OR r->>'open_count' <> '5' THEN RAISE EXCEPTION 'open: %',r; END IF;
IF r->>'pending_amount' <> '220' OR r->>'pending_count' <> '3' THEN RAISE EXCEPTION 'pending: %',r; END IF;
IF r->>'completed_amount' <> '1076' OR r->>'completed_count' <> '1004' THEN RAISE EXCEPTION 'completed: %',r; END IF;
r := refund_financial_totals('2026-12-26 00:00Z','2026-12-26 23:59:59Z','pos_sale');
IF r->>'completed_amount' <> '25' OR r->>'open_amount' <> '720' THEN RAISE EXCEPTION 'channel: %',r; END IF;
r := refund_financial_totals('2027-01-01',null);
IF r->>'completed_amount' <> '0' THEN RAISE EXCEPTION 'empty: %',r; END IF;
IF has_function_privilege('anon','refund_financial_totals(timestamptz,timestamptz,text)','execute') OR has_function_privilege('authenticated','refund_financial_totals(timestamptz,timestamptz,text)','execute') THEN RAISE EXCEPTION 'permission'; END IF;
IF (SELECT count(*) FROM refund_pending_actions) <> 3 THEN RAISE EXCEPTION 'pending list'; END IF;
END $$;
SELECT 'Totais: aprovação, andamento, falhas refeitas, manual, período, canal, 1001 registros e permissões passaram' AS result;
