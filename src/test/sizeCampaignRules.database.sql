-- Banco descartável, sem TCP. Campanha por tamanho — regras de disparo de 30/12/2026; jamais roda no banco da loja.
\ir sizeCampaignPhotos.database.sql
ALTER TABLE campanha_oferta_snapshot ADD COLUMN IF NOT EXISTS parent_sku text, ADD COLUMN IF NOT EXISTS cor text,
  ADD COLUMN IF NOT EXISTS primeira_evidencia_em timestamptz, ADD COLUMN IF NOT EXISTS entradas_reposicao_30d numeric;
ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(), ADD COLUMN IF NOT EXISTS customer_unified_id uuid;
CREATE TABLE trocas_devolucoes(id uuid DEFAULT gen_random_uuid(), pedido_original_id uuid, status text, valor_devolvido numeric);
ALTER TABLE customers_unified ADD COLUMN IF NOT EXISTS total_spent numeric, ADD COLUMN IF NOT EXISTS legacy_spent numeric;
ALTER TABLE whatsapp_numbers ADD COLUMN IF NOT EXISTS business_account_id text;
UPDATE whatsapp_numbers SET business_account_id = 'WABA1' WHERE provider = 'meta';
CREATE TABLE meta_template_category_alerts(id uuid DEFAULT gen_random_uuid(), template_name text, template_language text, whatsapp_number_id uuid,
  previous_category text, new_category text NOT NULL, acknowledged boolean NOT NULL DEFAULT false);
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF; END $$;
\ir sizeCampaignRules.migration.sql
\ir sizeCampaignRulesReview.migration.sql
ALTER TABLE campanha_oferta_snapshot ADD COLUMN IF NOT EXISTS entradas_balanco_30d numeric, ADD COLUMN IF NOT EXISTS entradas_internas_30d numeric;
CREATE TABLE IF NOT EXISTS pos_stock_adjustments(id uuid DEFAULT gen_random_uuid(), product_id uuid, created_at timestamptz DEFAULT now());
\ir sizeCampaignDecisions.migration.sql

DO $$ DECLARE adm text := 'aaaaaaaa-1111-4000-8000-000000000001'; inst uuid := '99999999-0000-4000-8000-000000000001';
 loja uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'; hoje date := current_date; dow integer := extract(dow FROM current_date)::integer;
 j jsonb; ro uuid; rl uuid; evo uuid; d uuid; d2 uuid; x record; n integer; t text; m uuid; f uuid; cal jsonb; c1 uuid; c2 uuid; c3 uuid; s1 uuid;
 comps jsonb := '[{"type":"BODY","text":"Oii {{1}} seu cadastro foi confirmado {{2}}"},{"type":"BUTTONS","buttons":[{"type":"QUICK_REPLY","text":"Sim, Quero"},{"type":"QUICK_REPLY","text":"Nao, Obrigado"}]}]';
 vars_num jsonb := '{"body_1":{"mode":"__first_name__","staticValue":""},"body_2":{"mode":"__shoe_size__","staticValue":""}}';
BEGIN
 -- Estado limpo: nenhuma campanha antiga interfere.
 DELETE FROM campanha_oferta_fotos; DELETE FROM campanha_oferta_publico; DELETE FROM campanha_tamanho_execucoes; DELETE FROM dispatch_recipients;
 DELETE FROM campanha_oferta_snapshot; DELETE FROM campanha_oferta_vitrine_ajustes; DELETE FROM customers_unified; DELETE FROM pos_sales;
 UPDATE campanha_tamanho_rotinas SET ativa = false, proxima_data = NULL;
 UPDATE pos_products SET stock = 0;
 UPDATE events SET is_live_broadcasting = false, live_active_until = NULL;
 DELETE FROM event_bulk_sends; UPDATE dispatch_history SET status = 'completed';
 PERFORM set_config('campanha_tamanho.agora', '', false);
 DELETE FROM dispatch_touch_limits;
 INSERT INTO dispatch_touch_limits VALUES('quente',ARRAY['oferta','lancamento'],40,0),('morno',ARRAY['oferta','lancamento'],40,0);

 -- 0) Texto que cita número de calçado.
 IF NOT _campanha_texto_cita_numero('com o número 34. Quer ver?') OR NOT _campanha_texto_cita_numero('calça 37') OR _campanha_texto_cita_numero('com o seu número')
    OR _campanha_texto_cita_numero('por R$ 39,90') OR _campanha_texto_cita_numero('https://x.com/a37b') OR _campanha_texto_cita_numero('pedido 123456')
    OR _campanha_texto_cita_numero('em 2026') THEN RAISE EXCEPTION 'detecção de número fixo errada'; END IF;
 IF _campanha_botao_norm('Nao, Obrigado') <> _campanha_botao_norm('não obrigado') THEN RAISE EXCEPTION 'normalização do botão'; END IF;

 -- Produtos: modelos MA e MB em oferta (36 e 37); lançamentos LA, LB, LC (36) e só LA no 37; modelo VELHO; chegada só interna (INT).
 INSERT INTO products_master(id, sku_root) SELECT ('dddddddd-0000-4000-8000-00000000000' || i)::uuid, k
   FROM unnest(ARRAY['MA','MB','LA','LB','LC','VELHO','INT']) WITH ORDINALITY q(k, i);
 INSERT INTO product_color_photos SELECT ('dddddddd-0000-4000-8000-00000000000' || i)::uuid, 'geral', 'https://fotos.servidorbanana.com/' || i || '.webp',
   'https://fotos.servidorbanana.com/' || i || '.jpg', NULL, 1, now() FROM generate_series(1, 7) i;
 INSERT INTO pos_products(id, store_id, name, sku, barcode, parent_sku, color, size, price, cost_price, stock, is_active) VALUES
   ('f0f0f0f0-0000-4000-8000-000000000001', loja, 'Tenis MA', 'A36', 'A36', 'MA', 'Preto', '36', 100, 40, 3, true),
   ('f0f0f0f0-0000-4000-8000-000000000002', loja, 'Tenis MA', 'A37', 'A37', 'MA', 'Preto', '37', 100, 40, 3, true),
   ('f0f0f0f0-0000-4000-8000-000000000003', loja, 'Sandalia MB', 'B36', 'B36', 'MB', 'Bege', '36', 100, 40, 3, true),
   ('f0f0f0f0-0000-4000-8000-000000000011', loja, 'Bota LA', 'LA36', 'LA36', 'LA', 'Preto', '36', 200, 80, 2, true),
   ('f0f0f0f0-0000-4000-8000-000000000012', loja, 'Bota LA', 'LA37', 'LA37', 'LA', 'Preto', '37', 200, 80, 2, true),
   ('f0f0f0f0-0000-4000-8000-000000000013', loja, 'Rasteira LB', 'LB36', 'LB36', 'LB', 'Nude', '36', 150, 60, 2, true),
   ('f0f0f0f0-0000-4000-8000-000000000014', loja, 'Tamanco LC', 'LC36', 'LC36', 'LC', 'Caramelo', '36', 180, 70, 1, true),
   ('f0f0f0f0-0000-4000-8000-000000000015', loja, 'Sapato VELHO', 'V36', 'V36', 'VELHO', 'Preto', '36', 120, 50, 5, true),
   ('f0f0f0f0-0000-4000-8000-000000000016', loja, 'Chinelo INT', 'I36', 'I36', 'INT', 'Azul', '36', 90, 30, 5, true);
 INSERT INTO campanha_oferta_snapshot(snapshot_date, lido_em, product_id, store_id, preco_cheio, preco_com_desconto, regra_aplicada, pares_em_oferta, tem_foto, tamanho,
   parent_sku, cor, primeira_evidencia_em, entradas_reposicao_30d) VALUES
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000001', loja, 100, 80, 'lote_parado', 2, true, '36', 'MA', 'Preto', now() - interval '90 days', 0),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000002', loja, 100, 80, 'lote_parado', 2, true, '37', 'MA', 'Preto', now() - interval '90 days', 0),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000003', loja, 100, 70, 'excesso', 2, true, '36', 'MB', 'Bege', now() - interval '90 days', 0),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000011', loja, 200, NULL, NULL, 0, true, '36', 'LA', 'Preto', now() - interval '5 days', 2),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000012', loja, 200, NULL, NULL, 0, true, '37', 'LA', 'Preto', now() - interval '4 days', 2),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000013', loja, 150, NULL, NULL, 0, true, '36', 'LB', 'Nude', now() - interval '10 days', 2),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000014', loja, 180, NULL, NULL, 0, true, '36', 'LC', 'Caramelo', now() - interval '14 days', 1),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000015', loja, 120, NULL, NULL, 0, true, '36', 'VELHO', 'Preto', now() - interval '40 days', 5),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-000000000016', loja, 90, NULL, NULL, 0, true, '36', 'INT', 'Azul', now() - interval '3 days', 0);
 IF EXISTS (SELECT 1 FROM campanha_tamanho_execucoes) THEN RAISE EXCEPTION 'com tudo desligado a foto do dia executou alguma coisa'; END IF;
 -- Entrada lançada como BALANÇO: BAL é a primeira entrada do produto (vira lançamento); BALV já tinha movimento antigo em outra loja
 -- (só foi recontado); BALI veio junto com movimentação interna. Número 38 para não mexer nos outros casos.
 INSERT INTO products_master(id, sku_root) VALUES ('dddddddd-0000-4000-8000-0000000000b1', 'BAL'), ('dddddddd-0000-4000-8000-0000000000b2', 'BALV'), ('dddddddd-0000-4000-8000-0000000000b3', 'BALI');
 INSERT INTO product_color_photos SELECT m.id, 'geral', 'https://fotos.servidorbanana.com/' || m.sku_root || '.webp', 'https://fotos.servidorbanana.com/' || m.sku_root || '.jpg', NULL, 1, now()
   FROM products_master m WHERE m.sku_root IN ('BAL', 'BALV', 'BALI');
 INSERT INTO pos_products(id, store_id, name, sku, barcode, parent_sku, color, size, price, cost_price, stock, is_active) VALUES
   ('f0f0f0f0-0000-4000-8000-0000000000b1', loja, 'Bota BAL', 'BAL38', 'BAL38', 'BAL', 'Preto', '38', 210, 90, 2, true),
   ('f0f0f0f0-0000-4000-8000-0000000000b2', loja, 'Bota BALV', 'BALV38', 'BALV38', 'BALV', 'Preto', '38', 210, 90, 2, true),
   ('f0f0f0f0-0000-4000-8000-0000000000b3', loja, 'Bota BALI', 'BALI38', 'BALI38', 'BALI', 'Preto', '38', 210, 90, 2, true),
   ('f0f0f0f0-0000-4000-8000-0000000000b4', gen_random_uuid(), 'Bota BALV', 'BALV38c', 'BALV38c', 'BALV', ' preto ', '38', 210, 90, 0, true);
 INSERT INTO pos_stock_adjustments(product_id, created_at) VALUES ('f0f0f0f0-0000-4000-8000-0000000000b4', now() - interval '80 days'),
   ('f0f0f0f0-0000-4000-8000-0000000000b1', now() - interval '6 days');
 INSERT INTO campanha_oferta_snapshot(snapshot_date, lido_em, product_id, store_id, preco_cheio, regra_aplicada, pares_em_oferta, tem_foto, tamanho,
   parent_sku, cor, primeira_evidencia_em, entradas_reposicao_30d, entradas_balanco_30d, entradas_internas_30d) VALUES
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-0000000000b1', loja, 210, NULL, 0, true, '38', 'BAL', 'Preto', now() - interval '6 days', 0, 2, 0),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-0000000000b2', loja, 210, NULL, 0, true, '38', 'BALV', 'Preto', now() - interval '6 days', 0, 2, 0),
   (hoje, now(), 'f0f0f0f0-0000-4000-8000-0000000000b3', loja, 210, NULL, 0, true, '38', 'BALI', 'Preto', now() - interval '6 days', 0, 2, 1);

 -- Lançamento = primeira chegada REAL nos últimos 15 dias: LA, LB, LC. Modelo velho e chegada só interna ficam fora.
 IF (SELECT array_agg(DISTINCT l.modelo ORDER BY l.modelo) FROM campanha_lancamento_itens(NULL, 15) l) <> ARRAY['BAL','LA','LB','LC'] THEN
   RAISE EXCEPTION 'lançamentos errados: %', (SELECT array_agg(DISTINCT l.modelo) FROM campanha_lancamento_itens(NULL, 15) l); END IF;
 IF (SELECT count(*) FROM campanha_lancamento_itens('36', 7)) <> 1 OR (SELECT preco FROM campanha_lancamento_itens('37', 15)) <> 200 THEN RAISE EXCEPTION 'janela ou preço cheio do lançamento'; END IF;

 -- Clientes do 36 e 37.
 INSERT INTO customers_unified(name, phone_e164, shoe_size, classificacao_disparo, total_spent)
 SELECT 'Cli ' || i, '55339777700' || lpad(i::text, 2, '0'), CASE WHEN i <= 6 THEN '36' ELSE '37' END, 'quente', 500 FROM generate_series(1, 9) i;
 INSERT INTO customers_unified(name, phone_e164, shoe_size, classificacao_disparo, total_spent) VALUES ('Do 38', '5533977770038', '38', 'quente', 500);
 SELECT id INTO c1 FROM customers_unified WHERE phone_e164 = '5533977770001';
 SELECT id INTO c2 FROM customers_unified WHERE phone_e164 = '5533977770002';
 SELECT id INTO c3 FROM customers_unified WHERE phone_e164 = '5533977770003';

 -- 1) Operação pelo banco: só serviço, com o nome de quem opera; anônimo sem acesso.
 PERFORM set_config('prova.uid', adm, false);
 BEGIN PERFORM campanha_tamanho_op('painel', '{}', 'claude'); RAISE EXCEPTION 'op aceitou usuário logado'; EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'forbidden' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', '', false);
 BEGIN PERFORM campanha_tamanho_op('painel', '{}', ' '); RAISE EXCEPTION 'op sem operador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Informe quem%' THEN RAISE; END IF; END;
 BEGIN PERFORM campanha_tamanho_salvar('{}'::jsonb); RAISE EXCEPTION 'salvou sem operador nem administrador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'Apenas administradores.' THEN RAISE; END IF; END;
 BEGIN PERFORM campanha_tamanho_aprovar('oferta', ARRAY['MA'], 'aprovado'); RAISE EXCEPTION 'aprovou sem operador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'Apenas administradores.' THEN RAISE; END IF; END;
 IF has_function_privilege('anon', 'public.campanha_tamanho_op(text, jsonb, text)', 'EXECUTE') OR has_function_privilege('authenticated', 'public.campanha_tamanho_op(text, jsonb, text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.campanha_tamanho_aprovar(text, text[], text)', 'EXECUTE') OR has_function_privilege('anon', 'public.campanha_tamanho_resultado(uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.campanha_tamanho_barrar(uuid, text, text, boolean)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.campanha_oferta_botao_tipo(text, uuid, text)', 'EXECUTE')
    OR has_table_privilege('anon', 'public.campanha_tamanho_aprovacoes', 'SELECT') OR has_table_privilege('authenticated', 'public.campanha_tamanho_auditoria', 'INSERT')
 THEN RAISE EXCEPTION 'permissões abertas demais'; END IF;

 -- 2) Salvar: calendário, texto fixo com número barrado, botões e padrões novos.
 cal := jsonb_build_object(dow::text, '["36","37"]'::jsonb, ((dow + 1) % 7)::text, '["38","xx"]'::jsonb, ((dow + 2) % 7)::text, '[]'::jsonb);
 BEGIN PERFORM campanha_tamanho_op('salvar', jsonb_build_object('nome', 'Ofertas', 'calendario', cal, 'whatsapp_number_id', inst, 'template_name', 'confirm_prod2',
     'template_category', 'UTILITY', 'template_components', comps,
     'variables_config', '{"body_1":{"mode":"__first_name__","staticValue":""},"body_2":{"mode":"__static__","staticValue":"com o número 34"}}'::jsonb), 'claude');
   RAISE EXCEPTION 'aceitou número fixo com vários números'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'A mensagem cita um número%' THEN RAISE; END IF; END;
 j := campanha_tamanho_op('salvar', jsonb_build_object('nome', 'Ofertas', 'calendario', cal, 'whatsapp_number_id', inst, 'template_name', 'confirm_prod2',
     'template_category', 'UTILITY', 'template_components', comps, 'variables_config', vars_num, 'ao_aceitar', 'fotos', 'fotos_qtd', 3), 'claude');
 ro := (j->>'id')::uuid; evo := (j->>'event_id')::uuid;
 IF (j->>'ativa')::boolean OR j->'tamanhos' <> '["36","37","38"]'::jsonb OR j->'calendario' <> jsonb_build_object(dow::text, '["36","37"]'::jsonb, ((dow + 1) % 7)::text, '["38"]'::jsonb)
    OR NOT (j->>'controle')::boolean OR (j->>'hora')::int <> 8 OR (j->>'intervalo_cliente_dias')::int <> 15 OR (j->>'fotos_repetir_dias')::int <> 60
    OR j->>'botao_aceita' <> 'Sim, Quero' OR j->>'botao_recusa' <> 'Nao, Obrigado' OR NOT (j->>'has_dynamic_vars')::boolean OR j->>'assunto' <> 'oferta'
 THEN RAISE EXCEPTION 'campanha nova fora do padrão: %', j; END IF;
 IF NOT EXISTS (SELECT 1 FROM campanha_tamanho_auditoria WHERE acao = 'criar' AND rotina_id = ro AND ator = 'operador:claude') THEN RAISE EXCEPTION 'operação sem registro de quem fez'; END IF;
 BEGIN PERFORM campanha_tamanho_op('salvar', (j - 'slug') || jsonb_build_object('botao_aceita', 'Outro botão'), 'claude');
   RAISE EXCEPTION 'aceitou botão que não existe'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'O botão escolhido%' THEN RAISE; END IF; END;
 -- um número só pode citar o número no texto
 PERFORM campanha_tamanho_op('salvar', jsonb_build_object('nome', 'Só 34', 'tamanhos', '["34"]'::jsonb, 'dias_semana', '[1]'::jsonb, 'whatsapp_number_id', inst,
   'template_name', 'confirm_prod2', 'template_category', 'UTILITY', 'template_components', comps,
   'variables_config', '{"body_2":{"mode":"__static__","staticValue":"com o número 34"}}'::jsonb), 'claude');

 -- 3) Ligar: precisa da autorização do dono e de modelo de utilidade.
 BEGIN PERFORM campanha_tamanho_op('ligar', jsonb_build_object('id', ro), 'claude'); RAISE EXCEPTION 'ligou sem autorização'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Para ligar%' THEN RAISE; END IF; END;
 UPDATE campanha_tamanho_rotinas SET template_category = 'MARKETING' WHERE id = ro;
 BEGIN PERFORM campanha_tamanho_op('ligar', jsonb_build_object('id', ro, 'autorizacao', 'pode ligar'), 'claude'); RAISE EXCEPTION 'ligou modelo de marketing';
   EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'A mensagem desta campanha não é de utilidade%' THEN RAISE; END IF; END;
 UPDATE campanha_tamanho_rotinas SET template_category = 'UTILITY' WHERE id = ro;
 PERFORM campanha_tamanho_op('ligar', jsonb_build_object('id', ro, 'autorizacao', 'Matthews: pode ligar'), 'claude');
 UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;

 -- 4) Só produto aprovado: sem aprovação ninguém recebe.
 IF campanha_tamanho_executar(ro) <> 'sem_oferta_nos_numeros' THEN RAISE EXCEPTION 'enviaria produto sem aprovação'; END IF;
 j := campanha_tamanho_op('aprovacao_lista', jsonb_build_object('id', ro), 'claude');
 IF (j->'totais'->>'pendente')::int <> 2 OR jsonb_array_length(j->'modelos') <> 2 OR j->'modelos'->0->>'modelo' <> 'MB' THEN RAISE EXCEPTION 'lista aguardando aprovação: %', j; END IF;
 IF jsonb_array_length(campanha_tamanho_op('aprovacao_lista', jsonb_build_object('id', ro, 'tamanho', '37'), 'claude')->'modelos') <> 1 THEN RAISE EXCEPTION 'lista por número'; END IF;
 PERFORM campanha_tamanho_op('aprovar', '{"assunto":"oferta","modelos":["MA"]}', 'claude');
 PERFORM campanha_tamanho_op('vetar', '{"assunto":"oferta","modelos":["MB"]}', 'claude');
 IF (SELECT decidido_por FROM campanha_tamanho_aprovacoes WHERE modelo = 'MA') <> 'operador:claude' THEN RAISE EXCEPTION 'aprovação sem autor'; END IF;
 j := campanha_tamanho_op('previa', jsonb_build_object('id', ro, 'tamanho', '36'), 'claude');
 IF jsonb_array_length(j->'fotos') <> 1 OR (j->>'modelos_vetados')::int <> 1 THEN RAISE EXCEPTION 'prévia com produto não aprovado: %', j; END IF;

 -- 5) Público: 15 dias por cliente (qualquer campanha), quem troca demais fora.
 DELETE FROM campanha_tamanho_execucoes; UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;
 INSERT INTO campanha_oferta_publico(campanha, event_id, tamanho, phone, phone_key, grupo, created_at) VALUES
   ('antiga-1', 'eeeeeeee-0000-4000-8000-000000000001', '36', '5533977770001', automation_phone_key('5533977770001'), 'envio', now() - interval '10 days'),
   ('antiga-2', 'eeeeeeee-0000-4000-8000-000000000001', '36', '5533977770002', automation_phone_key('5533977770002'), 'controle', now() - interval '16 days');
 INSERT INTO pos_sales(id, customer_unified_id, status, total, created_at) VALUES (gen_random_uuid(), c3, 'completed', 300, now() - interval '30 days') RETURNING id INTO s1;
 INSERT INTO trocas_devolucoes(pedido_original_id, status, valor_devolvido) VALUES (s1, 'concluida', 300);
 IF NOT campanha_tamanho_troca_muito(c3) OR campanha_tamanho_troca_muito(c2) THEN RAISE EXCEPTION 'regra de quem troca demais'; END IF;
 UPDATE customers_unified SET total_spent = 5000 WHERE id = c3;
 IF campanha_tamanho_troca_muito(c3) THEN RAISE EXCEPTION 'quem compra bem mais do que troca saiu da lista'; END IF;
 UPDATE customers_unified SET total_spent = 400 WHERE id = c3;
 UPDATE trocas_devolucoes SET status = 'cancelada'; IF campanha_tamanho_troca_muito(c3) THEN RAISE EXCEPTION 'troca cancelada contou'; END IF;
 UPDATE trocas_devolucoes SET status = 'aguardando_retorno';
 UPDATE campanha_tamanho_rotinas SET controle = false WHERE id = ro;
 t := campanha_tamanho_executar(ro);
 SELECT * INTO x FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje;
 IF t <> 'agendado' OR x.publico <> 6 OR x.tamanhos <> ARRAY['36','37'] THEN RAISE EXCEPTION 'execução: % %', t, x; END IF;
 d := x.dispatch_id;
 IF EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone IN ('5533977770001', '5533977770003', '5533977770038'))
    OR NOT EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770002' AND assunto = 'oferta' AND rotina_id = ro)
 THEN RAISE EXCEPTION 'público: recebeu há 10 dias, troca demais ou número de outro dia entrou; ou quem recebeu há 16 dias ficou fora'; END IF;
 IF (SELECT proxima_data FROM campanha_tamanho_rotinas WHERE id = ro) <> hoje + 1 THEN RAISE EXCEPTION 'calendário não marcou o próximo dia'; END IF;
 IF (SELECT tipo_comunicacao FROM dispatch_history WHERE id = d) <> 'oferta' THEN RAISE EXCEPTION 'tipo do disparo'; END IF;

 -- 6) Trava de utilidade na hora de sair: cancela, libera as clientes, marca "barrada" e avisa.
 PERFORM set_config('prova.uid', adm, false);
 BEGIN PERFORM campanha_tamanho_barrar(d, 'MARKETING', 'x'); RAISE EXCEPTION 'barrar aberto para usuário'; EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'forbidden' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', '', false);
 j := campanha_tamanho_barrar(d, 'MARKETING', 'categoria MARKETING');
 IF (SELECT status FROM dispatch_history WHERE id = d) <> 'cancelled' OR EXISTS (SELECT 1 FROM dispatch_recipients WHERE dispatch_id = d AND status = 'pending')
    OR EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d)
    OR (SELECT status || '/' || motivo FROM campanha_tamanho_execucoes WHERE dispatch_id = d) <> 'barrado/modelo_nao_utilidade'
    OR (SELECT bloqueio_motivo FROM campanha_tamanho_rotinas WHERE id = ro) IS NULL
    OR (SELECT count(*) FROM meta_template_category_alerts WHERE template_name = 'confirm_prod2' AND new_category = 'MARKETING' AND NOT acknowledged) <> 1
 THEN RAISE EXCEPTION 'trava de utilidade não barrou direito: %', j; END IF;
 -- barrada não monta público no dia seguinte, nem liga
 DELETE FROM campanha_tamanho_execucoes; UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;
 IF campanha_tamanho_executar(ro) <> 'modelo_nao_utilidade' OR EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE rotina_id = ro) THEN RAISE EXCEPTION 'campanha barrada montou público'; END IF;
 IF (SELECT status FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje) <> 'barrado' THEN RAISE EXCEPTION 'execução não ficou barrada'; END IF;
 -- utilidade confirmada de novo destrava
 PERFORM campanha_tamanho_categoria(ro, 'utility');
 IF (SELECT bloqueio_motivo FROM campanha_tamanho_rotinas WHERE id = ro) IS NOT NULL THEN RAISE EXCEPTION 'não destravou'; END IF;
 -- consulta que falha: barra o envio do dia, avisa, mas não trava a campanha
 DELETE FROM campanha_tamanho_execucoes; UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;
 IF campanha_tamanho_executar(ro) <> 'agendado' THEN RAISE EXCEPTION 'não agendou depois de destravar'; END IF;
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje;
 PERFORM campanha_tamanho_barrar(d, NULL, 'timeout', true);
 IF (SELECT motivo FROM campanha_tamanho_execucoes WHERE dispatch_id = d) <> 'consulta_meta_falhou' OR (SELECT bloqueio_motivo FROM campanha_tamanho_rotinas WHERE id = ro) IS NOT NULL
    OR EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d) THEN RAISE EXCEPTION 'falha de consulta mal tratada'; END IF;
 -- aviso da Meta (mudança de categoria) barra antes do próximo envio e cancela o que estava agendado
 DELETE FROM campanha_tamanho_execucoes; UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;
 PERFORM campanha_tamanho_executar(ro);
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje;
 IF campanha_tamanho_categoria_evento('confirm_prod2', 'pt_BR', 'MARKETING', 'OUTRA_CONTA') <> 0 THEN RAISE EXCEPTION 'aviso de outra conta barrou'; END IF;
 IF campanha_tamanho_categoria_evento('confirm_prod2', 'pt_BR', 'MARKETING', 'WABA1') <> 2 THEN RAISE EXCEPTION 'aviso da Meta não achou as campanhas'; END IF;
 IF (SELECT status FROM dispatch_history WHERE id = d) <> 'cancelled' OR EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d)
    OR (SELECT bloqueio_motivo FROM campanha_tamanho_rotinas WHERE id = ro) IS NULL THEN RAISE EXCEPTION 'aviso da Meta não barrou o envio agendado'; END IF;
 -- disparo comum não é tocado
 INSERT INTO dispatch_history(status, audience_source) VALUES ('sending', 'crm') RETURNING id INTO d2;
 IF (campanha_tamanho_barrar(d2, 'MARKETING', 'x')->>'ok')::boolean OR (SELECT status FROM dispatch_history WHERE id = d2) <> 'sending' THEN RAISE EXCEPTION 'mexeu em disparo comum'; END IF;
 PERFORM campanha_tamanho_categoria(ro, 'UTILITY');
 UPDATE meta_template_category_alerts SET acknowledged = true;

 -- 7) Lançamentos: campanha própria, preço cheio, mínimo de 3 fotos; alternância com ofertas.
 j := campanha_tamanho_op('salvar', jsonb_build_object('nome', 'Lançamentos', 'assunto', 'lancamento', 'calendario', jsonb_build_object(dow::text, '["36","37"]'::jsonb),
     'whatsapp_number_id', inst, 'template_name', 'confirm_prod2', 'template_category', 'UTILITY', 'template_components', comps, 'variables_config', vars_num), 'claude');
 rl := (j->>'id')::uuid;
 IF j->>'ao_aceitar' <> 'fotos' OR (j->>'fotos_min')::int <> 3 OR j->>'assunto' <> 'lancamento'
    OR (SELECT size_offer_enabled OR public_catalog_enabled OR NOT size_offer_buttons_enabled FROM events WHERE id = (j->>'event_id')::uuid)
 THEN RAISE EXCEPTION 'campanha de lançamento fora do padrão: %', j; END IF;
 PERFORM campanha_tamanho_op('aprovar', '{"assunto":"lancamento","modelos":["LA","LB","LC"]}', 'claude');
 IF (SELECT itens FROM campanha_tamanho_numeros(rl, ARRAY['36'])) <> 3 OR (SELECT itens FROM campanha_tamanho_numeros(rl, ARRAY['37'])) <> 1 THEN RAISE EXCEPTION 'lançamentos por número'; END IF;
 PERFORM campanha_tamanho_op('ligar', jsonb_build_object('id', rl, 'autorizacao', 'Matthews: ok'), 'claude');
 UPDATE campanha_tamanho_rotinas SET controle = false, proxima_data = hoje WHERE id IN (ro, rl);
 DELETE FROM campanha_tamanho_execucoes; DELETE FROM campanha_oferta_publico;
 -- Cli 4 (36) recebeu OFERTA há 20 dias; Cli 5 (36) recebeu LANÇAMENTO há 20 dias; Cli 7 (37) recebeu oferta há 20 dias (37 tem só 1 lançamento: abaixo do mínimo).
 INSERT INTO campanha_oferta_publico(campanha, event_id, tamanho, phone, phone_key, grupo, assunto, created_at) VALUES
   ('ant-4', evo, '36', '5533977770004', automation_phone_key('5533977770004'), 'envio', 'oferta', now() - interval '20 days'),
   ('ant-5', evo, '36', '5533977770005', automation_phone_key('5533977770005'), 'envio', 'lancamento', now() - interval '20 days'),
   ('ant-7', evo, '37', '5533977770007', automation_phone_key('5533977770007'), 'envio', 'oferta', now() - interval '20 days');
 IF campanha_tamanho_executar(ro) <> 'agendado' THEN RAISE EXCEPTION 'ofertas não agendou'; END IF;
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje;
 IF EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770004')
    OR NOT EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770005')
    OR NOT EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770007')
 THEN RAISE EXCEPTION 'alternância (ofertas): última oferta + lançamento disponível deveria esperar; sem lançamento no número pode ir oferta de novo'; END IF;
 IF campanha_tamanho_executar(rl) <> 'agendado' THEN RAISE EXCEPTION 'lançamentos não agendou'; END IF;
 SELECT dispatch_id INTO d2 FROM campanha_tamanho_execucoes WHERE rotina_id = rl AND dia = hoje;
 IF (SELECT array_agg(phone ORDER BY phone) FROM campanha_oferta_publico WHERE dispatch_id = d2) <> ARRAY['5533977770004']
    OR (SELECT tipo_comunicacao FROM dispatch_history WHERE id = d2) <> 'lancamento'
    OR (SELECT tamanhos FROM campanha_tamanho_execucoes WHERE dispatch_id = d2) <> ARRAY['36']
 THEN RAISE EXCEPTION 'lançamentos: só quem recebeu oferta por último e ainda não recebeu nada em 15 dias: %', (SELECT array_agg(phone) FROM campanha_oferta_publico WHERE dispatch_id = d2); END IF;

 -- 8) Botões configurados e resposta da cliente.
 IF campanha_oferta_botao_tipo('5533977770004', inst, 'Nao, Obrigado') <> 'nao_quero' OR campanha_oferta_botao_tipo('5533977770004', inst, 'SIM QUERO') <> 'quero'
    OR campanha_oferta_botao_tipo('5533977770004', inst, 'Oi') IS NOT NULL OR campanha_oferta_botao_tipo('5533977770004', '99999999-0000-4000-8000-000000000002', 'Sim, Quero') IS NOT NULL
    OR campanha_oferta_botao_tipo('5533900000000', inst, 'Sim, Quero') IS NOT NULL THEN RAISE EXCEPTION 'reconhecimento do botão configurado'; END IF;
 j := campanha_oferta_botao_claim('5533977770004', 'quero', 'wamid.l1');
 IF j->>'action' <> 'send_link' OR j->>'assunto' <> 'lancamento' THEN RAISE EXCEPTION 'aceite do lançamento: %', j; END IF;
 m := (j->>'member_id')::uuid;
 j := campanha_oferta_fotos_reservar(m);
 IF j->>'modo' <> 'fotos' OR jsonb_array_length(j->'fotos') <> 3 OR (j->'fotos'->0->>'preco_oferta')::numeric <> (j->'fotos'->0->>'preco_cheio')::numeric
 THEN RAISE EXCEPTION 'fotos do lançamento: %', j; END IF;
 f := (j->'fotos'->0->>'id')::uuid;
 UPDATE pos_products SET price = 210 WHERE id = (j->'fotos'->0->>'product_id')::uuid;
 j := campanha_oferta_foto_conferir(f);
 IF NOT (j->>'ok')::boolean OR (j->>'preco_oferta')::numeric <> 210 OR (j->>'preco_cheio')::numeric <> 210 THEN RAISE EXCEPTION 'conferência do lançamento: %', j; END IF;
 -- "EU QUERO" na foto fica ligado à campanha
 UPDATE campanha_oferta_fotos SET status = 'enviado', message_id = 'wamid.foto1' WHERE id = f;
 IF NOT campanha_oferta_foto_quero('wamid.foto1', 'wamid.resp1') OR campanha_oferta_foto_quero('wamid.foto1', 'wamid.resp2') OR campanha_oferta_foto_quero('wamid.nada', 'x') THEN RAISE EXCEPTION 'EU QUERO na foto'; END IF;
 -- "não quero" configurado vira descadastro (a função de borda grava o descadastro real)
 j := campanha_oferta_botao_claim('5533977770005', 'nao_quero', 'wamid.n1');
 -- Padrão novo: o botão negativo só registra "não quis desta vez" (não descadastra) e a cliente segue no rodízio.
 IF j->>'action' <> 'skip' OR (SELECT nao_quero_at FROM campanha_oferta_publico WHERE id = (j->>'member_id')::uuid) IS NULL
    OR (SELECT DISTINCT botao_recusa_efeito FROM campanha_tamanho_rotinas) <> 'pular' THEN RAISE EXCEPTION 'recusa devia pular esta vez: %', j; END IF;
 -- Campanha que escolher "descadastrar" continua descadastrando.
 UPDATE campanha_tamanho_rotinas SET botao_recusa_efeito = 'descadastrar';
 IF campanha_oferta_botao_claim('5533977770005', 'nao_quero', 'wamid.n2')->>'action' <> 'opt_out' THEN RAISE EXCEPTION 'recusa com descadastro escolhido'; END IF;
 UPDATE campanha_tamanho_rotinas SET botao_recusa_efeito = 'pular';

 -- 9) Fotos de oferta: só aprovado, não repete em 60 dias e o que ela nunca viu vem primeiro.
 PERFORM campanha_tamanho_op('aprovar', '{"assunto":"oferta","modelos":["MB"]}', 'claude');
 SELECT id INTO m FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770005';
 INSERT INTO campanha_oferta_fotos(member_id, event_id, phone_key, product_id, posicao, status, created_at)
 VALUES (m, evo, automation_phone_key('5533977770005'), 'f0f0f0f0-0000-4000-8000-000000000001', 1, 'enviado', now() - interval '40 days');
 j := campanha_oferta_fotos_reservar(m);
 IF jsonb_array_length(j->'fotos') <> 1 OR (j->'fotos'->0->>'product_id')::uuid <> 'f0f0f0f0-0000-4000-8000-000000000003' THEN RAISE EXCEPTION 'repetiu produto antes de 60 dias: %', j; END IF;
 DELETE FROM campanha_oferta_fotos WHERE member_id = m AND status = 'reservado'; UPDATE campanha_oferta_publico SET fotos_at = NULL WHERE id = m;
 UPDATE campanha_oferta_fotos SET created_at = now() - interval '70 days' WHERE member_id = m;
 j := campanha_oferta_fotos_reservar(m);
 IF jsonb_array_length(j->'fotos') <> 2 OR (j->'fotos'->0->>'product_id')::uuid <> 'f0f0f0f0-0000-4000-8000-000000000003' THEN RAISE EXCEPTION 'não priorizou o que ela nunca viu: %', j; END IF;

 -- 9b) Quem recebeu antes da regra (sem campanha gravada na linha) continua recebendo as fotos sem aprovação; vetado nunca vai.
 PERFORM campanha_tamanho_op('voltar_pendente', '{"assunto":"oferta","modelos":["MA"]}', 'claude');
 PERFORM campanha_tamanho_op('vetar', '{"assunto":"oferta","modelos":["MB"]}', 'claude');
 INSERT INTO campanha_oferta_publico(campanha, event_id, tamanho, phone, phone_key, grupo, created_at)
 VALUES ('legado', evo, '36', '5533977770099', automation_phone_key('5533977770099'), 'envio', timestamptz '2026-12-30 12:00+00') RETURNING id INTO m;
 j := campanha_oferta_fotos_reservar(m);
 IF jsonb_array_length(j->'fotos') <> 1 OR (j->'fotos'->0->>'product_id')::uuid <> 'f0f0f0f0-0000-4000-8000-000000000001' THEN RAISE EXCEPTION 'envio antigo perdeu as fotos ou recebeu vetado: %', j; END IF;
 DELETE FROM campanha_oferta_publico WHERE id = m;
 PERFORM campanha_tamanho_op('aprovar', '{"assunto":"oferta","modelos":["MA","MB"]}', 'claude');

 -- 10) Medição: quem recebeu × grupo de comparação, compra em 7 dias, "EU QUERO".
 SELECT id INTO x FROM campanha_tamanho_execucoes WHERE dispatch_id = d2;
 UPDATE campanha_oferta_publico SET customer_id = (SELECT id FROM customers_unified WHERE phone_e164 = '5533977770004') WHERE dispatch_id = d2;
 INSERT INTO campanha_oferta_publico(campanha, event_id, tamanho, customer_id, phone, phone_key, grupo, assunto, rotina_id, dispatch_id)
 VALUES ('ctrl', evo, '36', c1, '5533977770001', automation_phone_key('5533977770001'), 'controle', 'lancamento', rl, d2);
 INSERT INTO pos_sales(customer_unified_id, status, total, status_cancelamento, created_at) VALUES
   ((SELECT id FROM customers_unified WHERE phone_e164 = '5533977770004'), 'completed', 210, 'ativo', now() + interval '1 day'),
   ((SELECT id FROM customers_unified WHERE phone_e164 = '5533977770004'), 'completed', 999, 'cancelado', now() + interval '1 day'),
   (c1, 'paid', 100, 'ativo', now() + interval '9 days');
 j := campanha_tamanho_op('resultado', jsonb_build_object('execucao', x.id), 'claude');
 IF (j->>'aceitaram')::int <> 1 OR (j->>'eu_quero')::int <> 1 OR (j->>'eu_quero_compraram')::int <> 1 OR (j->'grupos'->'envio'->>'compraram')::int <> 1
    OR (j->'grupos'->'envio'->>'receita')::numeric <> 210 OR (j->'grupos'->'controle'->>'clientes')::int <> 1 OR (j->'grupos'->'controle'->>'compraram')::int <> 0
 THEN RAISE EXCEPTION 'medição: %', j; END IF;

 -- 11) Calendário: dia sem número não envia e a campanha passa para o próximo dia marcado; desligar pelo banco funciona.
 j := campanha_tamanho_op('calendario', jsonb_build_object('id', ro, 'calendario', jsonb_build_object(((dow + 1) % 7)::text, '["38"]'::jsonb)), 'claude');
 IF j->'tamanhos' <> '["38"]'::jsonb OR j->>'botao_recusa' <> 'Nao, Obrigado' THEN RAISE EXCEPTION 'calendário pelo banco: %', j; END IF;
 DELETE FROM campanha_tamanho_execucoes WHERE rotina_id = ro; UPDATE campanha_tamanho_rotinas SET proxima_data = hoje WHERE id = ro;
 t := campanha_tamanho_executar(ro);
 IF t <> 'dia_nao_permitido' OR (SELECT proxima_data FROM campanha_tamanho_rotinas WHERE id = ro) <> hoje + 1 THEN RAISE EXCEPTION 'dia fora do calendário: % %', t, (SELECT to_jsonb(r) - 'template_components' FROM campanha_tamanho_rotinas r WHERE id = ro); END IF;
 j := campanha_tamanho_op('desligar', jsonb_build_object('id', ro), 'claude');
 IF (j->>'ativa')::boolean OR campanha_tamanho_executar(ro) <> 'desligada' THEN RAISE EXCEPTION 'desligar pelo banco'; END IF;
 IF (SELECT count(DISTINCT acao) FROM campanha_tamanho_auditoria WHERE ator = 'operador:claude') < 6 THEN RAISE EXCEPTION 'auditoria incompleta'; END IF;
 -- 12) Revisão: barrar no meio do envio preserva quem já recebeu; morna não fica presa na alternância; teste de lançamento funciona.
 DELETE FROM campanha_tamanho_execucoes; DELETE FROM campanha_oferta_fotos; DELETE FROM campanha_oferta_publico; DELETE FROM dispatch_recipients;
 PERFORM campanha_tamanho_op('salvar', jsonb_build_object('nome', 'Ofertas B', 'calendario', jsonb_build_object(dow::text, '["36","37"]'::jsonb), 'whatsapp_number_id', inst,
   'template_name', 'outro_modelo', 'template_category', 'UTILITY', 'template_components', comps, 'variables_config', vars_num, 'ao_aceitar', 'fotos', 'botao_recusa_efeito', 'descadastrar'), 'claude');
 SELECT id INTO ro FROM campanha_tamanho_rotinas WHERE nome = 'Ofertas B';
 IF (SELECT botao_recusa_efeito FROM campanha_tamanho_rotinas WHERE id = ro) <> 'descadastrar' THEN RAISE EXCEPTION 'salvar não guardou o efeito do botão negativo'; END IF;
 UPDATE campanha_tamanho_rotinas SET ativa = true, controle = false, proxima_data = hoje WHERE id = ro;
 UPDATE campanha_tamanho_rotinas SET ativa = false WHERE id NOT IN (ro, rl);
 -- Cli 4 quente e Cli 6 morna receberam OFERTA há 20 dias; lançamento ligado no 36; morna não pode receber lançamento.
 DELETE FROM dispatch_touch_limits; INSERT INTO dispatch_touch_limits VALUES('quente',ARRAY['oferta','lancamento'],40,0),('morno',ARRAY['oferta'],40,0);
 UPDATE customers_unified SET classificacao_disparo = 'morno' WHERE phone_e164 = '5533977770006';
 INSERT INTO campanha_oferta_publico(campanha, event_id, tamanho, phone, phone_key, grupo, assunto, created_at) VALUES
   ('rev-4', evo, '36', '5533977770004', automation_phone_key('5533977770004'), 'envio', 'oferta', now() - interval '20 days'),
   ('rev-6', evo, '36', '5533977770006', automation_phone_key('5533977770006'), 'envio', 'oferta', now() - interval '20 days');
 IF campanha_tamanho_executar(ro) <> 'agendado' THEN RAISE EXCEPTION 'revisão: ofertas não agendou'; END IF;
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id = ro AND dia = hoje;
 IF EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770004')
    OR NOT EXISTS (SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id = d AND phone = '5533977770006')
 THEN RAISE EXCEPTION 'morna ficou presa esperando lançamento que ela não pode receber (ou quente não alternou)'; END IF;
 -- duas já receberam, o resto ainda não: barrar solta só quem não recebeu
 UPDATE dispatch_recipients SET status = 'sent', sent_at = now() WHERE dispatch_id = d AND phone IN ('5533977770006', '5533977770002');
 n := (SELECT count(*) FROM campanha_oferta_publico WHERE dispatch_id = d);
 PERFORM campanha_tamanho_barrar(d, NULL, 'timeout', true);
 IF n <= 2 OR (SELECT array_agg(phone ORDER BY phone) FROM campanha_oferta_publico WHERE dispatch_id = d) <> ARRAY['5533977770002', '5533977770006']
    OR EXISTS (SELECT 1 FROM dispatch_recipients WHERE dispatch_id = d AND status = 'pending')
    OR (SELECT status FROM campanha_tamanho_execucoes WHERE dispatch_id = d) <> 'barrado'
    OR campanha_oferta_botao_claim('5533977770006', 'quero', 'wamid.rev1')->>'action' <> 'send_link'
 THEN RAISE EXCEPTION 'barrar no meio apagou quem já tinha recebido: %', (SELECT array_agg(phone) FROM campanha_oferta_publico WHERE dispatch_id = d); END IF;
 -- teste individual em campanha de lançamento
 j := campanha_tamanho_op('teste', jsonb_build_object('id', rl, 'telefone', '33988883333', 'tamanho', '36'), 'claude');
 m := (j->>'token')::uuid;
 IF m IS NULL OR (SELECT assunto || '/' || (rotina_id = rl)::text || '/' || is_test::text FROM campanha_oferta_publico WHERE id = m) <> 'lancamento/true/true' THEN RAISE EXCEPTION 'teste de lançamento: %', j; END IF;
 IF campanha_oferta_botao_claim('5533988883333', 'quero', 'wamid.rev2')->>'assunto' <> 'lancamento' OR jsonb_array_length(campanha_oferta_fotos_reservar(m)->'fotos') <> 3 THEN RAISE EXCEPTION 'teste de lançamento não recebe as fotos'; END IF;
 j := campanha_tamanho_op('teste', jsonb_build_object('id', ro, 'telefone', '33988884444', 'tamanho', '36'), 'claude');
 IF j->>'link' NOT LIKE '%/vitrine?n=36&t=%' OR (SELECT rotina_id FROM campanha_oferta_publico WHERE id = (j->>'token')::uuid) <> ro THEN RAISE EXCEPTION 'teste de oferta mudou: %', j; END IF;
 RAISE NOTICE 'OK: regras novas da campanha por tamanho';
END $$;
