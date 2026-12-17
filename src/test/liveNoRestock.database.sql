-- Banco local descartável, dados sintéticos. Nunca toca a produção.
\set QUIET on
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULLIF(COALESCE(current_setting('test.uid', true), '00000000-0000-0000-0000-0000000000aa'), 'none')::uuid $$;
CREATE FUNCTION public.is_team_member(_uid uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT _uid <> '00000000-0000-0000-0000-0000000000cc'::uuid $$;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE FUNCTION public.has_role(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.has_module_access(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE events(id uuid, default_store_id uuid);
CREATE TABLE orders(id serial primary key, event_id uuid, products jsonb, is_paid boolean default false, paid_externally boolean default false, stage text default 'incomplete_order', notes text);
CREATE TABLE live_presenter_products(event_id uuid, code text, created_at timestamptz default now());
CREATE TABLE product_color_codes(code text, master_id uuid, color text);
CREATE TABLE product_variants(id uuid, master_id uuid, size text, color text, gtin text, sku text, is_active boolean, shopify_variant_id text);
CREATE TABLE pos_stores(id uuid, is_active boolean, is_simulation boolean);
CREATE TABLE pos_products(id uuid default gen_random_uuid(), store_id uuid, barcode text, sku text, stock numeric);
CREATE TABLE pos_stock_adjustments(product_id uuid, store_id uuid, movement_type text, sale_event text, sale_id uuid, created_at timestamptz);
CREATE TABLE pos_sales(id uuid, status text, status_cancelamento text, expedition_stage text, created_at timestamptz);
CREATE TABLE pos_sale_items(id uuid, sale_id uuid, barcode text, sku text, quantity integer);
CREATE TABLE profiles(user_id uuid, display_name text);
INSERT INTO profiles VALUES ('00000000-0000-0000-0000-0000000000aa','  Ana Souza ');
\ir liveNoRestock.migration.sql
\ir liveNoRestock.migration2.sql
\ir liveNoRestock.migration3.sql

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
\t on
\a
SELECT 'RESULT_JSON:' || jsonb_object_agg(k, v)::text FROM res;
