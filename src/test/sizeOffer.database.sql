-- Banco descartável, sem TCP. Este arquivo jamais roda no banco da loja.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TYPE public.app_role AS ENUM ('admin','manager','user');
CREATE FUNCTION public.has_role(uuid,app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.is_team_member(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.erp_photo_color_key(uuid,text) RETURNS text LANGUAGE sql AS $$ SELECT lower($2) $$;
CREATE FUNCTION public.automation_phone_key(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT substring(regexp_replace($1,'\D','','g') FROM 3 FOR 2)||right(regexp_replace($1,'\D','','g'),8)
$$;
CREATE TABLE events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,operation_mode text,self_service_slug text,public_catalog_enabled boolean,public_catalog_until timestamptz,created_at timestamptz DEFAULT now());
CREATE TABLE pos_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid,name text,sku text,barcode text,parent_sku text,color text,size text,price numeric,cost_price numeric,stock numeric,is_active boolean);
CREATE TABLE products_master(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sku_root text);
CREATE TABLE product_color_photos(master_id uuid,color_key text,url_medium text,url_full text,url_thumb text,position integer,created_at timestamptz);
CREATE TABLE customers(id uuid PRIMARY KEY,instagram_handle text,whatsapp text);
CREATE TABLE orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,customer_id uuid,origin text,stage text,is_paid boolean DEFAULT false,paid_externally boolean DEFAULT false,products jsonb DEFAULT '[]',paid_at timestamptz,updated_at timestamptz DEFAULT now(),dispatch_id uuid,dispatch_recipient_id uuid,dispatch_clicked_at timestamptz,attribution jsonb,cashback_id uuid,cashback_amount numeric,discount_type text,discount_value numeric);
CREATE TABLE customers_unified(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,phone_e164 text,phone_suffix8 text GENERATED ALWAYS AS(right(regexp_replace(phone_e164,'\D','','g'),8)) STORED,shoe_size text,classificacao_disparo text,merged_into_id uuid,is_archived boolean,is_banned boolean,opt_out_mass_dispatch boolean,last_purchase_at timestamptz);
CREATE TABLE automation_opt_outs(id uuid DEFAULT gen_random_uuid(),phone text,source text,phone_key text GENERATED ALWAYS AS(automation_phone_key(phone)) STORED);
CREATE TABLE dispatch_recipients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,dispatch_id uuid,tracking_code text,status text,sent_at timestamptz,created_at timestamptz DEFAULT now(),unified_customer_id uuid);
CREATE VIEW dispatch_recipients_all AS SELECT * FROM dispatch_recipients;
CREATE TABLE dispatch_link_clicks(recipient_id uuid,clicked_at timestamptz);
CREATE TABLE dispatch_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE dispatch_touch_limits(classificacao text,tipos_permitidos text[],cota_mensal integer,min_dias_entre_toques integer);
CREATE TABLE pos_sales(store_id uuid,status text,total numeric,customer_phone text,phone_suffix8 text GENERATED ALWAYS AS(right(customer_phone,8)) STORED,paid_at timestamptz,created_at timestamptz DEFAULT now(),status_cancelamento text,sale_type text);
CREATE TABLE campanha_oferta_snapshot(snapshot_date date,lido_em timestamptz,product_id uuid,store_id uuid,preco_cheio numeric,preco_com_desconto numeric,regra_aplicada text,pares_em_oferta integer,tem_foto boolean,tamanho text,loja text,desconto_pct numeric);
INSERT INTO events(id,name,operation_mode,self_service_slug,public_catalog_enabled) VALUES('eeeeeeee-0000-4000-8000-000000000001','Prova','whatsapp_autoatendimento','prova',true);
INSERT INTO products_master(id,sku_root) VALUES('aaaaaaaa-0000-4000-8000-000000000001','PROVA');
INSERT INTO product_color_photos VALUES('aaaaaaaa-0000-4000-8000-000000000001','preto','https://fotos.servidorbanana.com/prova.webp',NULL,NULL,1,now());
INSERT INTO pos_products(id,store_id,name,sku,barcode,parent_sku,color,size,price,cost_price,stock,is_active)
SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','PROVA '||i,'P'||i,'789000000000'||i,'PROVA','Preto','36',100,40,3,true FROM generate_series(1,3)i;
INSERT INTO pos_products VALUES(gen_random_uuid(),'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','SEM FOTO','SEM','SEM','SEM','Preto','36',100,40,3,true),(gen_random_uuid(),'4ade7b44-5043-4ab1-a124-7a6ab5468e29','CENTRO','C','C','PROVA','Preto','36',100,40,3,true);
INSERT INTO dispatch_recipients(phone,dispatch_id,tracking_code,status) VALUES('5511900000001','dddddddd-0000-4000-8000-000000000001','abc123','sent');
\ir ../../drizzle/migrations/0439_ofertas_por_tamanho_vitrine_publico_botoes.sql
\ir ../../drizzle/migrations/0440_ofertas_por_tamanho_politicas_leves.sql
\ir ../../drizzle/migrations/0441_ofertas_por_tamanho_permissoes.sql
\ir ../../drizzle/migrations/0442_ofertas_por_tamanho_prova.sql
\ir ../../drizzle/migrations/0443_ofertas_por_tamanho_lote_ajustes.sql
\ir ../../drizzle/migrations/0444_ofertas_por_tamanho_escrita_atomica.sql
-- A prova antiga é reproduzida com base fictícia, nunca depende do estoque da loja.
\ir ../../drizzle/migrations/0442_ofertas_por_tamanho_prova.sql

DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p uuid:='00000000-0000-4000-8000-000000000001'; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); its jsonb; j jsonb;
BEGIN
 UPDATE events SET size_offer_enabled=true WHERE id=e;
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
 VALUES(current_date,now()-interval '1 hour',p,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',1,true,'36');
 its:=jsonb_build_array(jsonb_build_object('id','oferta-'||p,'title','PROVA','price',80,'quantity',1,'promo',true,'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',80,'snapshot_date',current_date,'desconto_pct',20,'manual',false)));
 INSERT INTO orders(id,event_id,origin,stage,products) VALUES(a,e,'catalog','awaiting_payment','[]'),(b,e,'catalog','awaiting_payment','[]');
 PERFORM campanha_oferta_cart_write(a,'[]',its);
 PERFORM campanha_oferta_cart_write(b,'[]',its);
 IF (SELECT count(*) FROM campanha_oferta_pedido_itens WHERE order_id IN(a,b))<>2 THEN RAISE EXCEPTION 'escrita atômica sem contador'; END IF;
 BEGIN PERFORM campanha_oferta_cart_write(a,'[]',its); RAISE EXCEPTION 'aceitou versão antiga'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Carrinho mudou. Confira e tente novamente.' THEN RAISE; END IF; END;
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=a;
 IF NOT EXISTS(SELECT 1 FROM campanha_oferta_pedido_itens WHERE order_id=b AND invalidated_at IS NOT NULL) THEN RAISE EXCEPTION 'outro carrinho não invalidado'; END IF;
 j:=campanha_oferta_cart_sync(b);
 IF NOT (j->>'cancelled')::boolean THEN RAISE EXCEPTION 'carrinho invalidado não encerrou'; END IF;
 j:=campanha_oferta_publico_montar('individual',e,'36',NULL,0,200,'11900000099');
 IF j->>'token' IS NULL OR (j->>'envio')::integer<>1 OR (j->>'controle')::integer<>0 THEN RAISE EXCEPTION 'teste sem token ou com público errado'; END IF;
 RAISE NOTICE 'OK: escrita atômica, conflito de versão, último par invalida outros carrinhos e teste único com token';
END $$;

-- Só a função nova da base elegível: não precisa de gateways ou do cadastro de cashback.
-- Só crédito de cashback. Nenhum cálculo de cobrança, gateway ou pagamento é alterado.
CREATE OR REPLACE FUNCTION public.campanha_oferta_cashback_base(p_order_id uuid,p_paid numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $fn$
DECLARE items jsonb; total numeric; eligible numeric;
BEGIN
 SELECT o.products INTO items FROM public.orders o JOIN public.events e ON e.id=o.event_id
  WHERE o.id=p_order_id AND e.size_offer_enabled AND EXISTS(SELECT 1 FROM jsonb_array_elements(o.products) x WHERE x ? 'size_offer');
 IF items IS NULL THEN RETURN p_paid; END IF;
 SELECT sum((x->>'price')::numeric*coalesce((x->>'quantity')::numeric,1)),
   sum((x->>'price')::numeric*coalesce((x->>'quantity')::numeric,1)) FILTER(WHERE NOT(x ? 'size_offer'))
 INTO total,eligible FROM jsonb_array_elements(items) x;
 RETURN CASE WHEN coalesce(total,0)>0 THEN round(p_paid*coalesce(eligible,0)/total,2) ELSE 0 END;
END $fn$;
REVOKE ALL ON FUNCTION public.campanha_oferta_cashback_base(uuid,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cashback_base(uuid,numeric) TO service_role;

DO $$ DECLARE o uuid; e uuid:='eeeeeeee-0000-4000-8000-000000000001'; v numeric;
BEGIN
 SELECT id INTO o FROM orders WHERE event_id=e AND is_paid LIMIT 1;
 IF campanha_oferta_cashback_base(o,80)<>0 THEN RAISE EXCEPTION 'oferta gerou cashback'; END IF;
 UPDATE orders SET products=products||'[ {"price":20,"quantity":1,"title":"normal"} ]'::jsonb WHERE id=o;
 IF campanha_oferta_cashback_base(o,100)<>20 THEN RAISE EXCEPTION 'base mista errada'; END IF;
 UPDATE events SET size_offer_enabled=false WHERE id=e;
 IF campanha_oferta_cashback_base(o,100)<>100 THEN RAISE EXCEPTION 'chave desligada alterou cashback'; END IF;
 RAISE NOTICE 'OK: oferta não gera cashback; misto usa só normal; chave desligada preserva valor';
END $$;
\ir ../../drizzle/migrations/0446_ofertas_por_tamanho_medicao_envio.sql
\ir ../../drizzle/migrations/0447_ofertas_por_tamanho_teste_unico.sql
DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; j jsonb;
BEGIN
 UPDATE events SET size_offer_enabled=true WHERE id=e;
 PERFORM campanha_oferta_publico_montar('individual',e,'36',NULL,0,200,'11900000100');
 IF (SELECT count(*) FROM campanha_oferta_publico WHERE campanha='individual')<>1 THEN RAISE EXCEPTION 'teste ficou com mais de um telefone'; END IF;
 IF NOT EXISTS(SELECT 1 FROM campanha_oferta_publico WHERE campanha='individual' AND phone='5511900000100') THEN RAISE EXCEPTION 'teste não usa telefone novo'; END IF;
 IF campanha_oferta_resultado('individual',7)->'grupos'<>'{}'::jsonb THEN RAISE EXCEPTION 'teste entrou no relatório'; END IF;
 RAISE NOTICE 'OK: trocar telefone mantém teste de um destinatário e teste fica fora do relatório final';
END $$;
