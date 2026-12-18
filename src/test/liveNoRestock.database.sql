-- Banco local descartável, dados sintéticos. Nunca toca a produção.
\set QUIET on
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULLIF(COALESCE(current_setting('test.uid', true), '00000000-0000-0000-0000-0000000000aa'), 'none')::uuid $$;
CREATE FUNCTION public.is_team_member(_uid uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT _uid <> '00000000-0000-0000-0000-0000000000cc'::uuid $$;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION public.has_role(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.has_module_access(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE events(id uuid, default_store_id uuid);
CREATE TABLE orders(id serial primary key, event_id uuid, products jsonb, is_paid boolean default false, paid_externally boolean default false, stage text default 'incomplete_order', notes text, release_to_expedition boolean default false, merged_into_order_id integer, paid_on_site boolean default false);
CREATE TABLE app_settings(key text primary key, value jsonb);
CREATE TABLE live_presenter_products(event_id uuid, code text, created_at timestamptz default now());
CREATE TABLE product_color_codes(code text, master_id uuid, color text);
CREATE TABLE product_variants(id uuid, master_id uuid, size text, color text, gtin text, sku text, is_active boolean, shopify_variant_id text);
CREATE TABLE pos_stores(id uuid, is_active boolean, is_simulation boolean);
CREATE TABLE pos_products(id uuid default gen_random_uuid(), store_id uuid, barcode text, sku text, stock numeric);
CREATE TABLE pos_stock_adjustments(product_id uuid, store_id uuid, movement_type text, sale_event text, sale_id uuid, created_at timestamptz);
CREATE TABLE pos_sales(id uuid, status text, status_cancelamento text, expedition_stage text, created_at timestamptz default now(), source_order_id integer);
CREATE TABLE pos_sale_items(id uuid, sale_id uuid, barcode text, sku text, quantity integer);
CREATE TABLE profiles(user_id uuid, display_name text);
INSERT INTO profiles VALUES ('00000000-0000-0000-0000-0000000000aa','  Ana Souza ');
\ir liveNoRestock.migration.sql
\ir liveNoRestock.migration2.sql
\ir liveNoRestock.migration3.sql
\ir liveNoRestock.migration4.sql
CREATE TABLE live_shown_products(event_id uuid, code text, shown_at timestamptz default now(), shown_by text, source text, UNIQUE(event_id, code));
\ir liveNoRestock.migration5.sql

\set E '00000000-0000-0000-0000-0000000000e1'
\set E2 '00000000-0000-0000-0000-0000000000e2'
\set S '00000000-0000-0000-0000-000000000020'
INSERT INTO pos_stores VALUES (:'S',true,false);
INSERT INTO events VALUES (:'E',:'S'),(:'E2',:'S');
-- SR = sem reposição; NM = normal (vende além do estoque). E2 não tem nenhum sem reposição.
INSERT INTO live_presenter_products(event_id,code,no_restock) VALUES (:'E','SR',true),(:'E','NM',false),(:'E2','SR',false);
INSERT INTO product_color_codes VALUES ('SR','00000000-0000-0000-0000-000000000010','Preto'),('NM','00000000-0000-0000-0000-000000000011','Bege');
INSERT INTO product_variants VALUES
 ('00000000-0000-0000-0000-000000000136','00000000-0000-0000-0000-000000000010','36',' preto ','G36','SKU-SR-36',true,'111'),
 ('00000000-0000-0000-0000-000000000137','00000000-0000-0000-0000-000000000010','37','Preto','G37','SKU-SR-37',true,'112'),
 ('00000000-0000-0000-0000-000000000138','00000000-0000-0000-0000-000000000010','38','Preto','G38','SKU-SR-38',true,null),
 ('00000000-0000-0000-0000-000000000139','00000000-0000-0000-0000-000000000010','39','Preto','G39','SKU-SR-39',true,'113'),
 ('00000000-0000-0000-0000-000000000236','00000000-0000-0000-0000-000000000011','36','Bege','N36','SKU-NM-36',true,'211');
INSERT INTO pos_products(store_id,barcode,sku,stock) VALUES (:'S','G36','SKU-SR-36',1),(:'S','G37','SKU-SR-37',0),(:'S','G38','SKU-SR-38',2),(:'S','G39','SKU-SR-39',1),(:'S','N36','SKU-NM-36',0);

CREATE TABLE res(k text primary key, v text);
CREATE FUNCTION try(p_k text, p_sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE st text; dt text; BEGIN
  BEGIN EXECUTE p_sql; INSERT INTO res VALUES (p_k,'ok');
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, dt = PG_EXCEPTION_DETAIL;
    INSERT INTO res VALUES (p_k, st || '|' || SQLERRM || '|' || COALESCE((dt::jsonb->0->>'key') || '/' || (dt::jsonb->0->>'available') || '/' || (dt::jsonb->0->>'wanted'), '')); END;
END $$;
CREATE FUNCTION item(p_vid text, p_qty int DEFAULT 1, p_extra jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id','x-'||p_vid,'shopifyId','gid://shopify/ProductVariant/'||p_vid,'title','TENIS','variant','Preto / '||p_vid,'quantity',p_qty) || p_extra $$;

-- produto normal sem estoque: continua vendendo
SELECT try('normal_sem_estoque', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('211'))));
-- sem reposição com 1 par: vários carrinhos para clientes diferentes, nada é reservado
SELECT try('carrinho_a', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111'))));
SELECT try('carrinho_b', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111'))));
SELECT try('carrinho_c', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111'))));
-- sem par: barrado na criação
SELECT try('sem_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111'), item('112'))));
-- 2 unidades com 1 par: barrado
SELECT try('qtd_maior', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111',2))));
-- adicionar item / aumentar quantidade em carrinho aberto
SELECT try('adicionar_item', format($q$UPDATE orders SET products = products || %L::jsonb WHERE id = 2$q$, jsonb_build_array(item('112'))));
SELECT try('aumentar_qtd', format($q$UPDATE orders SET products = %L WHERE id = 2$q$, jsonb_build_array(item('111',2))));
-- por SKU e por variação do ERP (sem id da Shopify)
SELECT try('por_sku', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', '[{"id":"a","shopifyId":"","sku":"SKU-SR-37","title":"T","variant":"37","quantity":1}]'));
SELECT try('por_erp', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', '[{"id":"b","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000137","title":"T","variant":"37","quantity":1}]'));
SELECT try('erp_com_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', '[{"id":"c","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":2}]'));
-- exceção confirmada pela equipe: entra e fica carimbada com quem e quando
SELECT try('excecao', format($q$INSERT INTO orders(event_id,products,notes) VALUES (%L, %L, 'exc')$q$, :'E', jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true,"by":"falso","name":"Ana"}}'))));
INSERT INTO res SELECT 'excecao_carimbo', (products->0->'stockException'->>'by') || '|' || (products->0->'stockException'->>'name') || '|' || ((products->0->'stockException'->>'at') IS NOT NULL)::text FROM orders WHERE notes='exc';
-- carrinho que já tinha o item: mexer em outra coisa, remover item ou regravar igual não trava
SELECT try('outra_coluna', $q$UPDATE orders SET notes='x' WHERE notes='exc'$q$);
SELECT try('regravar_igual', $q$UPDATE orders SET products = products || '[]'::jsonb, stage='awaiting_payment' WHERE id = 2$q$);
UPDATE pos_products SET stock = 0 WHERE barcode='G36';
SELECT try('item_antigo_fica', $q$UPDATE orders SET products = products || '[{"id":"z","shopifyId":"gid://shopify/ProductVariant/211","title":"N","variant":"36","quantity":1}]'::jsonb WHERE id = 2$q$);
SELECT try('remover_item', $q$UPDATE orders SET products = '[]'::jsonb WHERE id = 3$q$);
SELECT try('novo_apos_zerar', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('111'))));
-- pedido pago e live sem nenhum produto "sem reposição" não são conferidos
SELECT try('pago', format($q$INSERT INTO orders(event_id,products,is_paid) VALUES (%L, %L, true)$q$, :'E', jsonb_build_array(item('112'))));
SELECT try('outra_live', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E2', jsonb_build_array(item('112'))));
SELECT try('sem_live', format($q$INSERT INTO orders(event_id,products) VALUES (NULL, %L)$q$, jsonb_build_array(item('112'))));
-- segunda linha do mesmo par e duas linhas de uma vez somam (38 tem 2 pares)
SELECT try('duas_linhas', format($q$INSERT INTO orders(event_id,products,notes) VALUES (%L, %L, 'l2')$q$, :'E', '[{"id":"c","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":1},{"id":"c-cat","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":1}]'));
SELECT try('terceira_linha', $q$UPDATE orders SET products = products || '[{"id":"c-3","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":1}]'::jsonb WHERE notes='l2'$q$);
SELECT try('tres_de_uma_vez', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', '[{"id":"c","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":2},{"id":"c-cat","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":1}]'));
-- exceção antiga não libera aumento posterior (ex.: vitrine pública) e o registro de quem abriu fica intacto
SELECT set_config('test.uid','none',false);
SELECT try('aumento_apos_excecao', $q$UPDATE orders SET products = jsonb_set(products, '{0,quantity}', '2') WHERE notes='x'$q$);
SELECT try('excecao_sem_login', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true}}'))));
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000cc',false);
SELECT try('excecao_nao_equipe', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true}}'))));
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000bb',false);
SELECT try('outra_alteracao_mantem', $q$UPDATE orders SET products = products || '[{"id":"z","shopifyId":"gid://shopify/ProductVariant/211","title":"N","variant":"36","quantity":1}]'::jsonb WHERE notes='x'$q$);
INSERT INTO res SELECT 'excecao_intacta', (products->0->'stockException'->>'by') || '|' || (products->0->>'quantity') FROM orders WHERE notes='x';
-- nova confirmação da equipe libera o aumento e carimba quem confirmou agora
SELECT try('nova_excecao', $q$UPDATE orders SET products = jsonb_set(jsonb_set(products, '{0,quantity}', '2'), '{0,stockException}', '{"confirmed":true,"name":"Bia"}') WHERE notes='x'$q$);
INSERT INTO res SELECT 'nova_excecao_carimbo', (products->0->'stockException'->>'by') || '|' || (products->0->'stockException'->>'name') || '|' || (products->0->>'quantity') FROM orders WHERE notes='x';
-- mesma confirmação reenviada pela tela (cópia local, mesmo identificador) não libera aumento; outra confirmação libera
SELECT try('excecao_id', format($q$INSERT INTO orders(event_id,products,notes) VALUES (%L, %L, 'eid')$q$, :'E', jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true,"id":"c1","name":"bia@loja.com"}}'))));
SELECT try('copia_local', $q$UPDATE orders SET products = jsonb_build_array(item('112',2,'{"stockException":{"confirmed":true,"id":"c1","name":"bia@loja.com"}}')) WHERE notes='eid'$q$);
SELECT try('outra_confirmacao', $q$UPDATE orders SET products = jsonb_build_array(item('112',2,'{"stockException":{"confirmed":true,"id":"c2"}}')) WHERE notes='eid'$q$);
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000aa',false);
-- carrinho cancelado com par zerado: voltar para etapa aberta confere tudo de novo
SELECT try('cancelado_criado', format($q$INSERT INTO orders(event_id,products,stage,notes) VALUES (%L, %L, 'cancelled', 'cx')$q$, :'E', jsonb_build_array(item('112'), item('211'))));
SELECT try('reabrir_sem_par', $q$UPDATE orders SET stage='awaiting_payment' WHERE notes='cx'$q$);
INSERT INTO res SELECT 'reabrir_ficou', stage FROM orders WHERE notes='cx';
SELECT try('cancelado_continua', $q$UPDATE orders SET stage='cancelled', products = products || '[]'::jsonb WHERE notes='cx'$q$);
SELECT try('reabrir_com_excecao_nova', $q$UPDATE orders SET stage='awaiting_payment', products = jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true,"id":"r1"}}'), item('211')) WHERE notes='cx'$q$);
INSERT INTO res SELECT 'reabrir_carimbo', (products->0->'stockException'->>'name') || '|' || ((products->0->'stockException'->>'at') IS NOT NULL)::text || '|' || stage FROM orders WHERE notes='cx';
-- voltar de cancelado direto para pago não é conferido (pagamento é a fase 2)
SELECT try('cancelado_pg', format($q$INSERT INTO orders(event_id,products,stage,notes) VALUES (%L, %L, 'cancelled', 'cpg')$q$, :'E', jsonb_build_array(item('112'))));
SELECT try('reabrir_pago', $q$UPDATE orders SET stage='paid', is_paid=true WHERE notes='cpg'$q$);
-- com par disponível volta normalmente
SELECT try('cancelado_com_par', format($q$INSERT INTO orders(event_id,products,stage,notes) VALUES (%L, %L, 'cancelled', 'cp')$q$, :'E', '[{"id":"c","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000138","title":"T","variant":"38","quantity":2}]'));
SELECT try('reabrir_com_par', $q$UPDATE orders SET stage='incomplete_order' WHERE notes='cp'$q$);
-- exceção já carimbada continua valendo na volta, mesmo sem ninguém logado, e não é regravada
SELECT try('cancelar_excecao', $q$UPDATE orders SET stage='cancelled' WHERE notes='eid'$q$);
SELECT set_config('test.uid','none',false);
SELECT try('reabrir_excecao_antiga', $q$UPDATE orders SET stage='awaiting_payment' WHERE notes='eid'$q$);
INSERT INTO res SELECT 'reabrir_excecao_intacta', (products->0->'stockException'->>'by') || '|' || (products->0->'stockException'->>'id') || '|' || stage FROM orders WHERE notes='eid';
-- exceção marcada por quem não é da equipe não vale na volta
SELECT try('cancelado_falso', format($q$INSERT INTO orders(event_id,products,stage,notes) VALUES (%L, %L, 'cancelled', 'cf')$q$, :'E', jsonb_build_array(item('112'))));
SELECT try('reabrir_excecao_sem_login', $q$UPDATE orders SET stage='awaiting_payment', products = jsonb_build_array(item('112',1,'{"stockException":{"confirmed":true,"id":"f1"}}')) WHERE notes='cf'$q$);
SELECT set_config('test.uid','00000000-0000-0000-0000-0000000000aa',false);
-- mesmo par em duas linhas de formatos diferentes soma pela variação real (39 tem 1 par)
SELECT try('formatos_shopify_erp', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('113')) || '[{"id":"e39","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000139","sku":"G39","title":"T","variant":"39","quantity":1}]'::jsonb));
SELECT try('formatos_shopify_sku', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E', jsonb_build_array(item('113')) || '[{"id":"s39","shopifyId":"","sku":"SKU-SR-39","title":"T","variant":"39","quantity":1}]'::jsonb));
SELECT try('formato_unico', format($q$INSERT INTO orders(event_id,products,notes) VALUES (%L, %L, 'f39')$q$, :'E', jsonb_build_array(item('113'))));
SELECT try('segunda_linha_outro_formato', $q$UPDATE orders SET products = products || '[{"id":"e39","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000139","title":"T","variant":"39","quantity":1}]'::jsonb WHERE notes='f39'$q$);
SELECT try('segunda_linha_com_excecao', $q$UPDATE orders SET products = products || '[{"id":"e39","shopifyId":"","erp_variant_id":"00000000-0000-0000-0000-000000000139","title":"T","variant":"39","quantity":1,"stockException":{"confirmed":true,"id":"x39"}}]'::jsonb WHERE notes='f39'$q$);
INSERT INTO res SELECT 'nome_do_perfil', (products->1->'stockException'->>'name') || '|' || (products->1->'stockException'->>'by') FROM orders WHERE notes='f39';
-- a conta do painel continua igual e a função interna não é exposta
INSERT INTO res SELECT 'painel', string_agg(code || ':' || (SELECT string_agg((s->>'size') || '=' || (s->>'available_pairs'), ',') FROM jsonb_array_elements(sizes) s), ' ' ORDER BY code) FROM live_presenter_available_pairs(:'E');
INSERT INTO res VALUES ('interna_auth', has_function_privilege('authenticated','public._live_presenter_pairs(uuid,text[],integer,integer)','execute')::text),
 ('interna_anon', has_function_privilege('anon','public._live_presenter_pairs(uuid,text[],integer,integer)','execute')::text),
 ('painel_auth', has_function_privilege('authenticated','public.live_presenter_available_pairs(uuid,integer,integer)','execute')::text),
 ('painel_anon', has_function_privilege('anon','public.live_presenter_available_pairs(uuid,integer,integer)','execute')::text);

-- ===== Fase 2, etapa 1: conta nova de pares e gatilho do pagamento (live E3, produto F2 sem reposição) =====
\set E3 '00000000-0000-0000-0000-0000000000e3'
INSERT INTO events VALUES (:'E3',:'S');
INSERT INTO live_presenter_products(event_id,code,no_restock) VALUES (:'E3','F2',true);
INSERT INTO product_color_codes VALUES ('F2','00000000-0000-0000-0000-000000000012','Azul');
INSERT INTO product_variants SELECT ('00000000-0000-0000-0000-0000000003'||n)::uuid,'00000000-0000-0000-0000-000000000012',n::text,'Azul','F'||n,'SKU-F2-'||n,true,(271+n)::text FROM generate_series(40,47) n;
INSERT INTO pos_products(store_id,barcode,sku,stock) VALUES (:'S','F40','SKU-F2-40',1),(:'S','F41','SKU-F2-41',2),(:'S','F42','SKU-F2-42',0),(:'S','F43','SKU-F2-43',1),(:'S','F44','SKU-F2-44',1),(:'S','F45','SKU-F2-45',1),(:'S','F46','SKU-F2-46',2),(:'S','F47','SKU-F2-47',2);
CREATE FUNCTION cart(p_note text, p_vid text, p_qty int DEFAULT 1, p_extra jsonb DEFAULT '{}') RETURNS void LANGUAGE sql AS $$
  INSERT INTO orders(event_id,products,notes) VALUES ('00000000-0000-0000-0000-0000000000e3', jsonb_build_array(item(p_vid,p_qty,p_extra)), p_note) $$;
CREATE FUNCTION pairs(p_size text) RETURNS text LANGUAGE sql AS $$
  SELECT s->>'available_pairs' FROM _live_presenter_pairs('00000000-0000-0000-0000-0000000000e3', ARRAY['F2'], 1, 0) p, jsonb_array_elements(p.sizes) s WHERE s->>'size' = p_size $$;
CREATE FUNCTION pay(p_note text) RETURNS void LANGUAGE sql AS $$ UPDATE orders SET is_paid = true, stage = 'paid' WHERE notes = p_note $$;
CREATE FUNCTION sold(p_note text, p_bar text, p_status text DEFAULT 'paid') RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO pos_sales(id,status,source_order_id) SELECT gen_random_uuid(), p_status, id FROM orders WHERE notes = p_note;
  IF p_status = 'paid' THEN UPDATE pos_products SET stock = stock - 1 WHERE barcode = p_bar; END IF; END $$;
CREATE FUNCTION notice(p_note text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE((SELECT string_agg(concat_ws('/', n->>'size', n->>'pago', n->>'havia'), ',') FROM jsonb_array_elements(o.no_restock_notice->'pago_sem_par') n), '-') || '|' ||
         COALESCE((SELECT string_agg(concat_ws('/', (SELECT x.notes FROM orders x WHERE x.id = (n->>'order_id')::int), n->>'de', n->>'para'), ',' ORDER BY (n->>'order_id')::int) FROM jsonb_array_elements(o.no_restock_notice->'remocoes') n), '-')
    FROM orders o WHERE o.notes = p_note AND o.no_restock_notice IS NOT NULL $$;

-- chave desligada (sem linha em app_settings): pagar não grava aviso nenhum
SELECT cart('a40','311'); SELECT cart('b40','311');
SELECT try('off_paga', $q$SELECT pay('a40')$q$);
INSERT INTO res SELECT 'off_sem_aviso', COALESCE(no_restock_notice::text,'null') || '|' || is_paid::text FROM orders WHERE notes='a40';
-- conta nova: o par pago some na hora, antes de virar venda no PDV, e a trava da fase 1 já barra carrinho novo nesse intervalo
INSERT INTO res VALUES ('conta_pago_sem_venda', pairs('40'));
SELECT try('trava_no_intervalo', $q$SELECT cart('c40','311')$q$);
-- virou venda (estoque baixou): não conta duas vezes
SELECT cart('a41','312'); SELECT pay('a41'); INSERT INTO res VALUES ('antes_da_venda', pairs('41'));
SELECT sold('a41','F41'); INSERT INTO res VALUES ('depois_da_venda', pairs('41'));
-- pedido pago cancelado antes de virar venda devolve o par na hora
SELECT cart('a43','314'); SELECT pay('a43'); INSERT INTO res VALUES ('pago_43', pairs('43'));
UPDATE orders SET stage='cancelled' WHERE notes='a43'; INSERT INTO res VALUES ('cancelado_devolve', pairs('43'));
-- pagar na entrega: liberado para a Expedição conta como par levado, mesmo com a venda "a pagar" já criada
SELECT cart('a44','315'); UPDATE orders SET release_to_expedition = true WHERE notes='a44'; INSERT INTO res VALUES ('entrega_liberada', pairs('44'));
SELECT sold('a44','F44','pending_pickup'); INSERT INTO res VALUES ('entrega_com_venda_a_pagar', pairs('44'));
-- pedido unido a outro e pedido pago no site não descontam
SELECT cart('m47','318'); UPDATE orders SET is_paid=true, merged_into_order_id=1 WHERE notes='m47';
SELECT cart('s47','318'); UPDATE orders SET is_paid=true, paid_on_site=true WHERE notes='s47'; INSERT INTO res VALUES ('unido_e_site', pairs('47'));
UPDATE orders SET stage='cancelled' WHERE notes IN ('m47','s47');
-- item com exceção PAGO: não desconta par do sistema, nem antes nem depois de virar venda
SELECT cart('x42','313',1,'{"stockException":{"confirmed":true,"id":"p1"}}');
UPDATE pos_products SET stock = 1 WHERE barcode='F42';
SELECT pay('x42'); INSERT INTO res VALUES ('excecao_paga_antes', pairs('42'));
SELECT sold('x42','F42'); INSERT INTO res VALUES ('excecao_paga_depois', pairs('42') || '|' || (SELECT stock FROM pos_products WHERE barcode='F42'));
SELECT try('excecao_paga_nao_trava_outra', $q$SELECT cart('y42','313')$q$);

-- chave em "aviso": registra no pedido que pagou o que sairia dos outros, sem tirar nada
INSERT INTO app_settings VALUES ('live_no_restock_phase2', '"aviso"');
SELECT cart('g45','316'); SELECT cart('h45','316'); SELECT cart('i45','316',1,'{"stockException":{"confirmed":true,"id":"p2"}}');
INSERT INTO orders(event_id,products,notes) VALUES (:'E3', jsonb_build_array(item('316'), item('211')), 'j45');
SELECT pay('g45');
INSERT INTO res VALUES ('aviso_ultimo_par', notice('g45'));
INSERT INTO res SELECT 'aviso_nao_remove', jsonb_array_length(products)::text || '|' || COALESCE(no_restock_notice::text,'null') FROM orders WHERE notes='j45';
-- a segunda que paga o mesmo último par: "pago sem par", pagamento confirma
SELECT pay('h45'); INSERT INTO res SELECT 'aviso_pago_sem_par', notice('h45') || '|' || is_paid::text FROM orders WHERE notes='h45';
-- exceção paga não gera aviso nem derruba ninguém
SELECT pay('i45'); INSERT INTO res SELECT 'excecao_paga_sem_aviso', COALESCE(no_restock_notice::text,'null') FROM orders WHERE notes='i45';
-- 2 pares e 3 carrinhos: só cai no 2º pagamento
SELECT cart('k46','317'); SELECT cart('l46','317'); SELECT cart('m46','317'); SELECT cart('q46','317'); SELECT cart('r46','317');
SELECT pay('k46'); INSERT INTO res SELECT 'dois_pares_primeiro', COALESCE(no_restock_notice::text,'null') FROM orders WHERE notes='k46';
SELECT pay('l46'); INSERT INTO res VALUES ('dois_pares_segundo', notice('l46'));
-- carrinho pede 2 e sobra 1: baixa para 1
SELECT cart('n47','318'); SELECT cart('o47','318',2);
SELECT pay('n47'); INSERT INTO res VALUES ('baixa_para_um', notice('n47'));
-- outras formas de ficar pago passam pelo mesmo ponto: pago por fora, pagar na entrega, criado já pago
UPDATE orders SET paid_externally = true WHERE notes='q46'; INSERT INTO res VALUES ('pago_por_fora', notice('q46'));
UPDATE orders SET release_to_expedition = true WHERE notes='r46'; INSERT INTO res VALUES ('pagar_na_entrega', notice('r46'));
INSERT INTO orders(event_id,products,notes,is_paid) VALUES (:'E3', jsonb_build_array(item('317')), 't46', true); INSERT INTO res VALUES ('criado_pago', notice('t46'));
-- pedido já pago que muda de etapa não é conferido de novo
UPDATE orders SET no_restock_notice = NULL WHERE notes='q46'; UPDATE orders SET stage='awaiting_shipping' WHERE notes='q46';
INSERT INTO res SELECT 'ja_pago_nao_repete', COALESCE(no_restock_notice::text,'null') FROM orders WHERE notes='q46';
-- live sem produto marcado e produto que repõe: nada
INSERT INTO orders(event_id,products,notes) VALUES (:'E2', jsonb_build_array(item('112')), 'e2p'); SELECT pay('e2p');
INSERT INTO orders(event_id,products,notes) VALUES (:'E3', jsonb_build_array(item('211')), 'nm3'); SELECT pay('nm3');
INSERT INTO res SELECT 'sem_marcado', string_agg(COALESCE(no_restock_notice::text,'null'), '|' ORDER BY notes) FROM orders WHERE notes IN ('e2p','nm3');
-- erro forçado dentro da regra: o pagamento confirma do mesmo jeito e o erro fica anotado
SELECT cart('z47','318');
ALTER TABLE product_color_codes RENAME TO product_color_codes_off;
SELECT try('erro_nao_bloqueia', $q$SELECT pay('z47')$q$);
ALTER TABLE product_color_codes_off RENAME TO product_color_codes;
INSERT INTO res SELECT 'erro_anotado', is_paid::text || '|' || (no_restock_notice ? 'erro')::text FROM orders WHERE notes='z47';
-- chave de volta para desligado: para na hora
UPDATE app_settings SET value = '"off"' WHERE key='live_no_restock_phase2';
SELECT cart('u45','316',1,'{"stockException":{"confirmed":true,"id":"p3"}}'); UPDATE orders SET products = jsonb_build_array(item('316')) WHERE notes='u45';
SELECT pay('u45'); INSERT INTO res SELECT 'desligar_para', COALESCE(no_restock_notice::text,'null') || '|' || is_paid::text FROM orders WHERE notes='u45';
INSERT INTO res VALUES ('gatilho_nao_exposto', has_function_privilege('authenticated','public.live_no_restock_paid()','execute')::text || '|' || has_function_privilege('anon','public.live_no_restock_paid()','execute')::text);

-- ===== Padrão invertido (18/12): produto nasce "sem reposição" e o mostrado sem linha salva segue a mesma regra =====
\set E5 '00000000-0000-0000-0000-0000000000e5'
\set E6 '00000000-0000-0000-0000-0000000000e6'
INSERT INTO events VALUES (:'E5',:'S'),(:'E6',:'S');
INSERT INTO product_color_codes VALUES ('NV','00000000-0000-0000-0000-000000000050','Azul'),('MS','00000000-0000-0000-0000-000000000051','Rosa'),('AN','00000000-0000-0000-0000-000000000052','Verde'),('EX','00000000-0000-0000-0000-000000000053','Roxo');
INSERT INTO product_variants VALUES
 ('00000000-0000-0000-0000-000000000501','00000000-0000-0000-0000-000000000050','36','Azul','V36','SKU-NV-36',true,'501'),
 ('00000000-0000-0000-0000-000000000502','00000000-0000-0000-0000-000000000050','37','Azul','V37','SKU-NV-37',true,'502'),
 ('00000000-0000-0000-0000-000000000511','00000000-0000-0000-0000-000000000051','36','Rosa','M36','SKU-MS-36',true,'511'),
 ('00000000-0000-0000-0000-000000000512','00000000-0000-0000-0000-000000000051','37','Rosa','M37','SKU-MS-37',true,'512'),
 ('00000000-0000-0000-0000-000000000521','00000000-0000-0000-0000-000000000052','36','Verde','A36','SKU-AN-36',true,'521'),
 ('00000000-0000-0000-0000-000000000531','00000000-0000-0000-0000-000000000053','36','Roxo','X36','SKU-EX-36',true,'531');
INSERT INTO pos_products(store_id,barcode,sku,stock) VALUES (:'S','V36','SKU-NV-36',1),(:'S','V37','SKU-NV-37',0),(:'S','M36','SKU-MS-36',1),(:'S','M37','SKU-MS-37',0),(:'S','A36','SKU-AN-36',0),(:'S','X36','SKU-EX-36',0);
-- produto novo, criado como a tela cria (sem informar a chave): nasce true
INSERT INTO live_presenter_products(event_id,code) VALUES (:'E5','NV');
INSERT INTO res SELECT 'novo_nasce_true', no_restock::text FROM live_presenter_products WHERE event_id=:'E5' AND code='NV';
-- evento novo: todos os produtos preparados nascem true
INSERT INTO live_presenter_products(event_id,code) VALUES (:'E6','NV'),(:'E6','MS'),(:'E6','AN');
INSERT INTO res SELECT 'evento_novo_todo_true', bool_and(no_restock)::text || '|' || count(*) FROM live_presenter_products WHERE event_id=:'E6';
-- linhas que já existiam não mudam
INSERT INTO res SELECT 'antigas_intactas', string_agg(code || '=' || no_restock::text, ',' ORDER BY code) FROM live_presenter_products WHERE event_id=:'E';
-- o novo já trava sem par e vende com par
SELECT try('novo_sem_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('502'))));
SELECT try('novo_com_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('501'))));
-- desligar a chave em um produto: persiste e volta a vender sem par; os outros seguem travados
UPDATE live_presenter_products SET no_restock = false WHERE event_id=:'E5' AND code='NV';
INSERT INTO res SELECT 'desligar_persiste', no_restock::text FROM live_presenter_products WHERE event_id=:'E5' AND code='NV';
SELECT try('desligado_vende_sem_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('502'))));
-- mostrado no painel sem linha salva: segue a regra nova no servidor (com par vende, sem par trava)
INSERT INTO live_shown_products(event_id,code,shown_at,shown_by,source) VALUES (:'E5','MS','2026-12-19 12:00+00','Ana','manual');
SELECT try('mostrado_sem_linha_sem_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('512'))));
SELECT try('mostrado_sem_linha_com_par', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('511'))));
SELECT try('mostrado_sem_linha_excecao', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('512',1,'{"stockException":{"confirmed":true,"id":"ms1"}}'))));
-- live em que nada foi salvo, só mostrado: a trava também vale
\set E7 '00000000-0000-0000-0000-0000000000e7'
INSERT INTO events VALUES (:'E7',:'S');
INSERT INTO live_shown_products(event_id,code,shown_at,shown_by,source) VALUES (:'E7','MS','2026-12-19 12:00+00','@cliente','comment');
SELECT try('so_mostrado_trava', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E7', jsonb_build_array(item('512'))));
-- mostrado antes da mudança (live antiga) e removido da lista: como era, vende sem par
INSERT INTO live_shown_products(event_id,code,shown_at,shown_by,source) VALUES (:'E5','AN','2026-12-01 12:00+00','Ana','manual'),(:'E5','EX','2026-12-19 12:00+00','__excluido__','manual');
SELECT try('mostrado_antes_da_mudanca', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('521'))));
SELECT try('removido_da_lista', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('531'))));
-- linha salva com a chave desligada manda mais que "mostrado": continua vendendo sem par
INSERT INTO live_shown_products(event_id,code,shown_at,shown_by,source) VALUES (:'E5','NV','2026-12-19 12:00+00','Ana','manual');
SELECT try('salvo_desligado_e_mostrado', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('502'))));
-- produto que não está na live (nem salvo nem mostrado): nada muda
SELECT try('fora_da_live', format($q$INSERT INTO orders(event_id,products) VALUES (%L, %L)$q$, :'E5', jsonb_build_array(item('112'))));
-- a lista de pares do painel não ganha os mostrados sem linha
INSERT INTO res SELECT 'painel_sem_mostrados', COALESCE(string_agg(code, ',' ORDER BY code),'') FROM _live_presenter_pairs(:'E5', NULL, 200, 0);
INSERT INTO res VALUES ('regra_nao_exposta', has_function_privilege('authenticated','public._live_no_restock_codes(uuid,text[])','execute')::text || '|' || has_function_privilege('anon','public._live_no_restock_codes(uuid,text[])','execute')::text);
\t on
\a
SELECT 'RESULT_JSON:' || jsonb_object_agg(k, v)::text FROM res;
