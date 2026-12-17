-- Banco descartável, sem TCP. Cashback não é usado em item promocional (chave geral desligada por padrão); jamais roda no banco da loja.
\ir sizeCampaign.database.sql
CREATE TABLE IF NOT EXISTS app_settings(key text PRIMARY KEY, value jsonb);
CREATE TABLE IF NOT EXISTS internal_cashback(id uuid PRIMARY KEY, min_purchase numeric);
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
\ir ../../drizzle/migrations/0453_cashback_nao_usa_em_promocao.sql

DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p uuid:='00000000-0000-4000-8000-000000000003'; o uuid; r record; d jsonb;
 cb uuid := gen_random_uuid(); cbmin uuid := gen_random_uuid();
 normal jsonb := jsonb_build_object('id','n','title','NORMAL','price',100,'quantity',1);
 live jsonb := jsonb_build_object('id','l','price',80,'basePrice',100,'quantity',1,'promotion','Oferta da apresentação');
 cat jsonb := jsonb_build_object('id','c','price',80,'quantity',1,'promo',true);
 i20 jsonb; i10 jsonb;
BEGIN
 i20 := jsonb_build_object('id','o20','price',80,'quantity',1,'promo',true,'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',80));
 i10 := jsonb_build_object('id','o10','price',90,'quantity',1,'promo',true,'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',90));
 INSERT INTO internal_cashback VALUES (cb, 0), (cbmin, 150);

 -- 1) marca única de item em promoção
 IF cashback_item_promocional(normal) OR NOT cashback_item_promocional(live) OR NOT cashback_item_promocional(cat) OR NOT cashback_item_promocional(i10)
    OR NOT cashback_item_promocional('{"price":90,"basePrice":100}') OR cashback_item_promocional('{"price":100,"basePrice":100,"promo":false}')
    OR NOT cashback_item_promocional('{"price":50,"discounted":true}') OR NOT cashback_item_promocional('{"price":50,"promotion_id":"x"}')
    OR cashback_item_promocional('{"price":"abc","basePrice":"xyz"}') OR cashback_item_promocional('"texto"')
    OR cashback_item_promocional('{"price":100,"size_offer":{"ativa":false}}')
 THEN RAISE EXCEPTION 'marca de promoção errada'; END IF;
 IF cashback_base_elegivel(jsonb_build_array(normal, live, cat, jsonb_build_object('price',19.99,'quantity',2))) <> 139.98
    OR cashback_base_elegivel(jsonb_build_array(live, cat)) <> 0 OR cashback_base_elegivel(NULL) <> 0 OR cashback_base_elegivel('{}') <> 0
    OR cashback_uso_permitido(jsonb_build_array(normal, live), 150, 0) <> 100 OR cashback_uso_permitido(jsonb_build_array(normal, live), 30, 150) <> 0
    OR cashback_uso_permitido(jsonb_build_array(live), 30, 0) <> 0 OR cashback_uso_permitido(jsonb_build_array(normal), 30, 100) <> 30
 THEN RAISE EXCEPTION 'base elegível errada'; END IF;

 -- 2) chave DESLIGADA (ausente e false): nada muda, nem em carrinho só de promoção
 IF cashback_regra_promocao_ativa() THEN RAISE EXCEPTION 'chave nasceu ligada'; END IF;
 INSERT INTO orders(event_id,stage,products,cashback_id,cashback_amount,discount_type,discount_value) VALUES(e,'awaiting_payment',jsonb_build_array(live),cb,30,'fixed',30) RETURNING id INTO o;
 INSERT INTO app_settings(key,value) VALUES('cashback_promo_block_enabled','false');
 UPDATE orders SET products=jsonb_build_array(live,cat) WHERE id=o;
 SELECT cashback_id, cashback_amount, discount_type, discount_value INTO r FROM orders WHERE id=o;
 IF r.cashback_id IS DISTINCT FROM cb OR r.cashback_amount<>30 OR r.discount_type<>'fixed' OR r.discount_value<>30 THEN RAISE EXCEPTION 'chave desligada mudou o pedido: %',r; END IF;

 -- 3) chave LIGADA
 UPDATE app_settings SET value='{"enabled":true}' WHERE key='cashback_promo_block_enabled';
 IF NOT cashback_regra_promocao_ativa() THEN RAISE EXCEPTION 'chave não ligou'; END IF;
 -- só promoção: cashback sai inteiro e volta a ficar guardado
 UPDATE orders SET products=jsonb_build_array(live) WHERE id=o;
 SELECT cashback_id, cashback_amount, discount_type, discount_value INTO r FROM orders WHERE id=o;
 IF r.cashback_id IS NOT NULL OR r.cashback_amount<>0 OR r.discount_type IS NOT NULL OR r.discount_value<>0 THEN RAISE EXCEPTION 'só promoção aceitou cashback: %',r; END IF;
 -- misto: R$ 150 de cashback abatem só os R$ 100 do item normal
 UPDATE orders SET products=jsonb_build_array(normal,live), cashback_id=cb, cashback_amount=150, discount_type='fixed', discount_value=150 WHERE id=o;
 SELECT cashback_id, cashback_amount, discount_type, discount_value INTO r FROM orders WHERE id=o;
 IF r.cashback_id IS DISTINCT FROM cb OR r.cashback_amount<>100 OR r.discount_value<>100 THEN RAISE EXCEPTION 'misto errado: %',r; END IF;
 -- outro desconto junto (R$ 20) é preservado; só a parte do cashback cai
 UPDATE orders SET products=jsonb_build_array(jsonb_build_object('price',20,'quantity',1),live), cashback_id=cb, cashback_amount=30, discount_type='fixed', discount_value=50 WHERE id=o;
 SELECT cashback_id, cashback_amount, discount_type, discount_value INTO r FROM orders WHERE id=o;
 IF r.cashback_amount<>20 OR r.discount_value<>40 THEN RAISE EXCEPTION 'outro desconto não foi preservado: %',r; END IF;
 -- compra mínima vale sobre os itens fora de promoção
 UPDATE orders SET products=jsonb_build_array(normal,live), cashback_id=cbmin, cashback_amount=30, discount_type='fixed', discount_value=30 WHERE id=o;
 IF (SELECT cashback_id IS NOT NULL OR cashback_amount<>0 FROM orders WHERE id=o) THEN RAISE EXCEPTION 'mínimo não valeu sobre a base elegível'; END IF;
 -- carrinho normal: igual
 UPDATE orders SET products=jsonb_build_array(normal), cashback_id=cb, cashback_amount=30, discount_type='fixed', discount_value=30 WHERE id=o;
 IF (SELECT cashback_amount<>30 OR discount_value<>30 FROM orders WHERE id=o) THEN RAISE EXCEPTION 'carrinho normal foi alterado'; END IF;
 -- item promocional acrescentado depois, trocando o normal: cashback sai na hora
 UPDATE orders SET products=jsonb_build_array(cat) WHERE id=o;
 IF (SELECT cashback_id IS NOT NULL OR discount_value<>0 FROM orders WHERE id=o) THEN RAISE EXCEPTION 'troca por item promocional manteve o cashback'; END IF;
 -- pedido pago nunca é tocado
 UPDATE app_settings SET value='false' WHERE key='cashback_promo_block_enabled';
 UPDATE orders SET products=jsonb_build_array(live), cashback_id=cb, cashback_amount=30, discount_type='fixed', discount_value=30, is_paid=true WHERE id=o;
 UPDATE app_settings SET value='true' WHERE key='cashback_promo_block_enabled';
 UPDATE orders SET discount_value=30 WHERE id=o;
 IF (SELECT cashback_amount<>30 OR discount_value<>30 FROM orders WHERE id=o) THEN RAISE EXCEPTION 'pedido pago foi alterado'; END IF;
 IF (cashback_uso_no_pedido(o)->>'base')::numeric<>0 OR NOT (cashback_uso_no_pedido(o)->>'ativa')::boolean OR NOT (cashback_uso_no_pedido(o)->>'tem_promocao')::boolean THEN RAISE EXCEPTION 'consulta da ficha errada'; END IF;
 DELETE FROM app_settings WHERE key='cashback_promo_block_enabled';

 -- 4) ofertas por tamanho (valem pela chave do evento, independem da chave geral)
 UPDATE events SET size_offer_enabled=true, size_offer_charge_check_enabled=true, size_offer_stack_mode='ate_10' WHERE id=e;
 -- oferta de 10% com cashback: não aceita nada de cashback (antes aceitava)
 INSERT INTO orders(event_id,origin,stage,products,cashback_id,cashback_amount,discount_type,discount_value) VALUES(e,'catalog','awaiting_payment',jsonb_build_array(i10),cb,15,'fixed',15) RETURNING id INTO o;
 d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>0 OR (d->>'cashback_permitido')::numeric<>0 THEN RAISE EXCEPTION 'oferta de 10%% aceitou cashback: %',d; END IF;
 -- misto: cashback de R$ 150 vale só os R$ 100 do item normal
 UPDATE orders SET products=jsonb_build_array(normal,i10), cashback_amount=150, discount_value=150 WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>100 OR (d->>'cashback_permitido')::numeric<>100 THEN RAISE EXCEPTION 'cashback do misto com oferta errado: %',d; END IF;
 -- cupom/prêmio (sem cashback) continua como ontem: oferta de 10% aceita e para no custo (90 - 40 = 50)
 UPDATE orders SET products=jsonb_build_array(i10), cashback_id=NULL, cashback_amount=0, discount_type='fixed', discount_value=70 WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>50 THEN RAISE EXCEPTION 'regra de cupom/prêmio mudou: %',d; END IF;
 -- cashback R$ 30 + cupom R$ 20 em normal (100) + oferta de 10%: os dois cabem (cashback só no normal)
 UPDATE orders SET products=jsonb_build_array(normal,i10), cashback_id=cb, cashback_amount=30, discount_value=50 WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>50 OR (d->>'cashback_permitido')::numeric<>30 THEN RAISE EXCEPTION 'cashback + cupom errado: %',d; END IF;
 -- item de oferta passa a GERAR cashback normalmente
 UPDATE orders SET products=jsonb_build_array(normal,i20), cashback_id=NULL, cashback_amount=0, discount_type=NULL, discount_value=0 WHERE id=o;
 IF campanha_oferta_cashback_base(o,180)<>180 THEN RAISE EXCEPTION 'item de oferta não gerou cashback'; END IF;
 RAISE NOTICE 'OK: cashback em promoção — chave desligada idêntico; ligada: só promoção não aceita, misto só nos normais, mínimo na base, pago intocado; oferta por tamanho nunca aceita uso e passa a gerar';
END $$;
