-- Banco descartável, sem TCP. Parte de pagamento das ofertas por tamanho; jamais roda no banco da loja.
\ir sizeOffer.database.sql
ALTER TABLE orders ADD COLUMN mercadopago_payment_id text, ADD COLUMN gateway_snapshot jsonb, ADD COLUMN gateway_amount numeric,
  ADD COLUMN payment_review_required boolean NOT NULL DEFAULT false;
CREATE TABLE internal_function_secrets(key text PRIMARY KEY, value text);
INSERT INTO internal_function_secrets VALUES('cron_secret','segredo-de-prova');
CREATE SCHEMA net;
CREATE TABLE net.calls(url text, headers jsonb, body jsonb);
CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb) RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN INSERT INTO net.calls VALUES(url,headers,body); RETURN 1; END $$;
CREATE TABLE stock_log(order_id uuid);
CREATE FUNCTION apply_online_order_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.is_paid AND (TG_OP='INSERT' OR NOT OLD.is_paid) THEN INSERT INTO stock_log VALUES(NEW.id); END IF; RETURN NEW; END $$;
CREATE TRIGGER trg_online_order_stock_movement AFTER INSERT OR UPDATE OF is_paid ON orders FOR EACH ROW EXECUTE FUNCTION apply_online_order_stock_movement();
\ir ../../drizzle/migrations/0448_ofertas_por_tamanho_pagamento.sql
CREATE TABLE payment_splits(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid, seq smallint, method text, status text, gateway text, gateway_tx_id text);
\ir ../../drizzle/migrations/0449_ofertas_por_tamanho_pagamento_revisao.sql

CREATE FUNCTION pg_temp.item(p uuid) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_array(jsonb_build_object('id','oferta-'||p,'title','PROVA','price',80,'quantity',1,'promo',true,
   'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',80,'snapshot_date',current_date,'desconto_pct',20,'manual',false))) $$;
CREATE FUNCTION pg_temp.cart(e uuid, p uuid, pix text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE o uuid := gen_random_uuid();
BEGIN
 INSERT INTO orders(id,event_id,origin,stage,products) VALUES(o,e,'catalog','awaiting_payment','[]');
 PERFORM campanha_oferta_cart_write(o,'[]',pg_temp.item(p));
 IF pix IS NOT NULL THEN
   UPDATE orders SET mercadopago_payment_id=pix, gateway_amount=80,
     gateway_snapshot=jsonb_build_object('gateway','mercadopago','method','pix','payment_id',pix,'amount',80,'products',pg_temp.item(p)) WHERE id=o;
 END IF;
 RETURN o;
END $$;

DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p2 uuid:='00000000-0000-4000-8000-000000000002'; p3 uuid:='00000000-0000-4000-8000-000000000003';
 n uuid:=gen_random_uuid(); c uuid; d uuid; f uuid; g uuid; h uuid; k uuid; m uuid; j jsonb; q record;
BEGIN
 UPDATE events SET size_offer_enabled=true WHERE id=e;
 IF EXISTS(SELECT 1 FROM events WHERE size_offer_pix_rule_enabled OR size_offer_cancel_pix_enabled OR size_offer_charge_check_enabled) THEN RAISE EXCEPTION 'chave nova nasceu ligada'; END IF;
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
 VALUES(current_date,now()-interval '1 hour',p2,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',1,true,'36'),
       (current_date,now()-interval '1 hour',p3,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',1,true,'36');

 -- 1) CHAVES DESLIGADAS: igual a hoje (invalida o outro carrinho; sem fila, sem chamada, sem marca, estoque baixa normal).
 c:=pg_temp.cart(e,p2); d:=pg_temp.cart(e,p2,'pix-d');
 j:=campanha_oferta_cobranca_check(d);
 IF NOT (j->>'ok')::boolean OR (j->>'checked')::boolean THEN RAISE EXCEPTION 'conferência rodou com a chave desligada: %',j; END IF;
 IF (campanha_oferta_pix_contexto(e,ARRAY[p2])->>'enabled')::boolean THEN RAISE EXCEPTION 'regra do Pix ligada sem chave'; END IF;
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=c;
 IF NOT EXISTS(SELECT 1 FROM campanha_oferta_pedido_itens WHERE order_id=d AND invalidated_at IS NOT NULL) THEN RAISE EXCEPTION 'caminho B parou de invalidar'; END IF;
 IF EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos) OR EXISTS(SELECT 1 FROM net.calls) THEN RAISE EXCEPTION 'cancelamento rodou com a chave desligada'; END IF;
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=d;
 IF (SELECT size_offer_hold IS NOT NULL OR payment_review_required FROM orders WHERE id=d) THEN RAISE EXCEPTION 'marcou pedido com a chave desligada'; END IF;
 IF (SELECT count(*) FROM stock_log WHERE order_id IN(c,d))<>2 THEN RAISE EXCEPTION 'baixa normal mudou com a chave desligada'; END IF;
 RAISE NOTICE 'OK: chaves desligadas = caminho B de hoje, sem fila, sem marca e com baixa normal';

 -- 2) CHAVES LIGADAS, pedido NORMAL (sem item de oferta): nada muda.
 UPDATE events SET size_offer_pix_rule_enabled=true,size_offer_cancel_pix_enabled=true,size_offer_charge_check_enabled=true WHERE id=e;
 INSERT INTO orders(id,event_id,origin,stage,products,mercadopago_payment_id) VALUES(n,e,'live','awaiting_payment','[{"title":"Normal","price":100,"quantity":1}]','pix-n');
 j:=campanha_oferta_cobranca_check(n);
 IF NOT (j->>'ok')::boolean OR (j->>'offer')::boolean THEN RAISE EXCEPTION 'pedido normal tratado como oferta: %',j; END IF;
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=n;
 IF (SELECT size_offer_hold IS NOT NULL OR payment_review_required FROM orders WHERE id=n) OR NOT EXISTS(SELECT 1 FROM stock_log WHERE order_id=n)
   OR EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos) THEN RAISE EXCEPTION 'pedido normal foi afetado'; END IF;
 RAISE NOTICE 'OK: com as chaves ligadas, pedido normal paga, baixa e segue igual';

 -- 3) Regra do Pix: contexto devolve a chave e o custo. Conferência antes da cobrança com lote disponível passa.
 j:=campanha_oferta_pix_contexto(e,ARRAY[p3]);
 IF NOT (j->>'enabled')::boolean OR (j->'costs'->>p3::text)::numeric<>40 THEN RAISE EXCEPTION 'contexto do Pix errado: %',j; END IF;
 f:=pg_temp.cart(e,p3); g:=pg_temp.cart(e,p3,'pix-g'); h:=pg_temp.cart(e,p3);
 j:=campanha_oferta_cobranca_check(g);
 IF NOT (j->>'ok')::boolean OR NOT (j->>'checked')::boolean THEN RAISE EXCEPTION 'conferência recusou lote disponível: %',j; END IF;

 -- 4) Último par pago: enfileira só o carrinho com Pix pendente e chama o cancelador com o segredo interno.
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=f;
 IF (SELECT size_offer_hold FROM orders WHERE id=f) IS NOT NULL THEN RAISE EXCEPTION 'quem pagou o último par foi marcado'; END IF;
 IF (SELECT count(*) FROM campanha_oferta_pix_cancelamentos WHERE order_id=g AND payment_id='pix-g' AND status='pendente' AND trigger_order_id=f)<>1
   OR EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos WHERE order_id=h) THEN RAISE EXCEPTION 'fila de cancelamento errada'; END IF;
 IF (SELECT count(*) FROM net.calls WHERE url LIKE '%/campanha-oferta-cancelar-pix' AND headers->>'x-cron-secret'='segredo-de-prova')<>1 THEN RAISE EXCEPTION 'cancelador não foi chamado'; END IF;
 SELECT * INTO q FROM campanha_oferta_pix_cancel_claim(10);
 IF q.order_id<>g OR q.status<>'processando' OR q.attempts<>1 THEN RAISE EXCEPTION 'reserva da fila errada'; END IF;
 IF EXISTS(SELECT 1 FROM campanha_oferta_pix_cancel_claim(10)) THEN RAISE EXCEPTION 'fila reservou duas vezes'; END IF;

 -- 5) Conferência antes da cobrança com lote esgotado: recusa e tira o item.
 j:=campanha_oferta_cobranca_check(h);
 IF (j->>'ok')::boolean OR j->>'reason'<>'offer_ended' THEN RAISE EXCEPTION 'cobrança liberada com lote esgotado: %',j; END IF;

 -- 6) Pagamento em corrida (Pix antigo pago mesmo assim): marca, avisa e NÃO baixa estoque.
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=g;
 SELECT size_offer_hold AS hold, payment_review_required AS rev, is_paid INTO q FROM orders WHERE id=g;
 IF NOT q.is_paid OR NOT q.rev OR q.hold->>'motivo'<>'pago_apos_lote_esgotado' OR q.hold->'itens'->0->>'motivo'<>'lote_esgotado' THEN RAISE EXCEPTION 'pagamento tardio sem marca: %',q; END IF;
 IF EXISTS(SELECT 1 FROM stock_log WHERE order_id=g) THEN RAISE EXCEPTION 'baixou estoque de pedido pago após lote esgotado'; END IF;

 -- 7) Corrida sem invalidação prévia (carrinho novo que paga com o lote já zerado).
 k:=gen_random_uuid();
 INSERT INTO orders(id,event_id,origin,stage,products) VALUES(k,e,'catalog','awaiting_payment',pg_temp.item(p3));
 INSERT INTO campanha_oferta_pedido_itens(order_id,product_id,event_id,quantity,unit_price,full_price) VALUES(k,p3,e,1,80,100);
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=k;
 IF (SELECT size_offer_hold->'itens'->0->>'restavam' FROM orders WHERE id=k) IS DISTINCT FROM '0' OR EXISTS(SELECT 1 FROM stock_log WHERE order_id=k) THEN RAISE EXCEPTION 'corrida sem invalidação não foi marcada'; END IF;

 -- 8) Item já retirado do carrinho, mas a cobrança paga ainda o incluía.
 m:=gen_random_uuid();
 INSERT INTO orders(id,event_id,origin,stage,products,mercadopago_payment_id,gateway_snapshot)
 VALUES(m,e,'catalog','awaiting_payment','[{"title":"Normal","price":50,"quantity":1}]','pix-m',jsonb_build_object('method','pix','payment_id','pix-m','products',pg_temp.item(p3)));
 INSERT INTO campanha_oferta_pedido_itens(order_id,product_id,event_id,quantity,unit_price,full_price,removed_at,removed_reason) VALUES(m,p3,e,1,80,100,now(),'lote_esgotado');
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=m;
 IF (SELECT size_offer_hold->'itens'->0->>'motivo' FROM orders WHERE id=m) IS DISTINCT FROM 'item_removido_cobrado' THEN RAISE EXCEPTION 'cobrança antiga com item retirado não foi marcada'; END IF;

 -- 9) Liberação é só de administrador logado.
 BEGIN PERFORM campanha_oferta_hold_liberar(g); RAISE EXCEPTION 'liberou sem administrador';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Apenas administradores.' THEN RAISE; END IF; END;
 RAISE NOTICE 'OK: fila do cancelamento, conferência antes da cobrança, pagamento em corrida marcado sem baixa e liberação restrita';
END $$;

-- 9b) Revisão de 17/12: partes de pagamento dividido entram na fila; nova tentativa com espera; travado na 3ª vira aviso.
DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p2 uuid:='00000000-0000-4000-8000-000000000002';
 a uuid; b uuid; s1 uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); q record; n integer;
BEGIN
 UPDATE campanha_oferta_snapshot SET lido_em=now() WHERE product_id=p2; -- lote novo de 1 par
 a:=pg_temp.cart(e,p2); b:=pg_temp.cart(e,p2);
 INSERT INTO payment_splits(id,order_id,seq,method,status,gateway,gateway_tx_id) VALUES
   (s1,b,1,'pix','pending','mercadopago','sp-1'), (s2,b,2,'credit','approved','mercadopago','sp-2'),
   (gen_random_uuid(),b,3,'pix','pending',NULL,NULL);
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=a;
 IF (SELECT count(*) FROM campanha_oferta_pix_cancelamentos WHERE order_id=b)<>2
   OR NOT EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos WHERE order_id=b AND payment_id='sp-1' AND expected_reference='split:'||s1)
   OR NOT EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos WHERE order_id=b AND payment_id='sp-2' AND expected_reference='split:'||s2)
 THEN RAISE EXCEPTION 'partes do pagamento dividido não entraram na fila'; END IF;
 SELECT count(*) INTO n FROM campanha_oferta_pix_cancel_claim(10);
 IF n<>2 THEN RAISE EXCEPTION 'reserva das partes errada: %',n; END IF;
 -- falhou: volta para a fila com espera; antes da hora não é reservada de novo
 UPDATE campanha_oferta_pix_cancelamentos SET status='pendente', next_attempt_at=now()+interval '45 seconds' WHERE payment_id='sp-1';
 UPDATE campanha_oferta_pix_cancelamentos SET status='cancelado', done_at=now() WHERE payment_id='sp-2';
 IF EXISTS(SELECT 1 FROM campanha_oferta_pix_cancel_claim(10) c WHERE c.payment_id='sp-1') THEN RAISE EXCEPTION 'tentou de novo antes da espera'; END IF;
 UPDATE campanha_oferta_pix_cancelamentos SET next_attempt_at=now()-interval '1 second' WHERE payment_id='sp-1';
 SELECT * INTO q FROM campanha_oferta_pix_cancel_claim(10) c WHERE c.payment_id='sp-1';
 IF q.attempts IS DISTINCT FROM 2 OR q.status<>'processando' THEN RAISE EXCEPTION 'segunda tentativa errada: %',q; END IF;
 -- terceira tentativa travada (função caiu): encerra como falhou e avisa a equipe; nunca tenta a quarta
 UPDATE campanha_oferta_pix_cancelamentos SET attempts=3, updated_at=now()-interval '10 minutes' WHERE payment_id='sp-1';
 IF EXISTS(SELECT 1 FROM campanha_oferta_pix_cancel_claim(10) c WHERE c.payment_id='sp-1') THEN RAISE EXCEPTION 'quarta tentativa'; END IF;
 IF (SELECT status FROM campanha_oferta_pix_cancelamentos WHERE payment_id='sp-1')<>'falhou'
   OR NOT (SELECT payment_review_required FROM orders WHERE id=b) THEN RAISE EXCEPTION 'tentativa travada não virou aviso'; END IF;
 RAISE NOTICE 'OK: partes do pagamento dividido na fila, espera entre tentativas, máximo de 3 e aviso ao travar';
END $$;

-- 10) Falha ao chamar o cancelador não desfaz a invalidação nem a fila, e nunca bloqueia o pagamento.
DROP FUNCTION net.http_post(text,jsonb,jsonb);
DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p uuid; a uuid; b uuid;
BEGIN
 SELECT id INTO p FROM pos_products WHERE name='PROVA 1';
 UPDATE campanha_oferta_snapshot SET lido_em=now() WHERE product_id=p; -- lote novo de 1 par
 a:=pg_temp.cart(e,p); b:=pg_temp.cart(e,p,'pix-b');
 UPDATE orders SET is_paid=true,paid_at=now() WHERE id=a;
 IF NOT (SELECT is_paid FROM orders WHERE id=a) OR NOT EXISTS(SELECT 1 FROM campanha_oferta_pedido_itens WHERE order_id=b AND invalidated_at IS NOT NULL)
   OR NOT EXISTS(SELECT 1 FROM campanha_oferta_pix_cancelamentos WHERE order_id=b AND status='pendente') THEN RAISE EXCEPTION 'falha do cancelador afetou pagamento, invalidação ou fila'; END IF;
 RAISE NOTICE 'OK: cancelador fora do ar não bloqueia pagamento; fila fica pendente';
END $$;
