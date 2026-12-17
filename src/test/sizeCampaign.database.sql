-- Banco descartável, sem TCP. Campanha por tamanho (rotina, reserva de par, descontos acumulados); jamais roda no banco da loja.
\ir sizeOfferPayment.database.sql
CREATE FUNCTION net.http_post(url text, headers jsonb, body jsonb) RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN INSERT INTO net.calls VALUES(url,headers,body); RETURN 1; END $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULLIF(current_setting('prova.uid', true), '')::uuid $$;
SET TIME ZONE 'America/Sao_Paulo';
ALTER TABLE events ADD COLUMN IF NOT EXISTS is_live_broadcasting boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS live_active_until timestamptz,
  ADD COLUMN IF NOT EXISTS default_store_id uuid, ADD COLUMN IF NOT EXISTS whatsapp_number_id uuid, ADD COLUMN IF NOT EXISTS live_followup_enabled boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS catalog_enabled boolean DEFAULT false, ADD COLUMN IF NOT EXISTS catalog_auto_invite boolean DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_store_id uuid, ADD COLUMN IF NOT EXISTS free_shipping boolean, ADD COLUMN IF NOT EXISTS shipping_cost numeric,
  ADD COLUMN IF NOT EXISTS meta_capi_purchase_sent_at timestamptz;
ALTER TABLE dispatch_history ADD COLUMN template_name text, ADD COLUMN campaign_name text, ADD COLUMN template_language text, ADD COLUMN whatsapp_number_id uuid,
  ADD COLUMN audience_source text, ADD COLUMN audience_filters jsonb, ADD COLUMN total_recipients integer, ADD COLUMN variables_config jsonb, ADD COLUMN force_resend boolean,
  ADD COLUMN track_clicks boolean, ADD COLUMN status text, ADD COLUMN template_components jsonb, ADD COLUMN has_dynamic_vars boolean, ADD COLUMN header_media_url text,
  ADD COLUMN template_category text, ADD COLUMN tipo_comunicacao text, ADD COLUMN provider text, ADD COLUMN scheduled_at timestamptz, ADD COLUMN started_at timestamptz DEFAULT now(),
  ADD COLUMN completed_at timestamptz, ADD COLUMN sent_count integer, ADD COLUMN failed_count integer;
ALTER TABLE dispatch_recipients ADD COLUMN IF NOT EXISTS last_error text, ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE dispatch_link_clicks ADD COLUMN IF NOT EXISTS dispatch_id uuid;
CREATE TABLE whatsapp_numbers(id uuid PRIMARY KEY, provider text, is_active boolean);
INSERT INTO whatsapp_numbers VALUES('99999999-0000-4000-8000-000000000001','meta',true),('99999999-0000-4000-8000-000000000002','uazapi',true);
CREATE TABLE event_bulk_sends(status text);
CREATE FUNCTION bc_order_total(products jsonb, discount_type text, discount_value numeric) RETURNS numeric LANGUAGE sql AS $$
 SELECT COALESCE(sum((x->>'price')::numeric*COALESCE((x->>'quantity')::numeric,1)),0) FROM jsonb_array_elements(products) x $$;
-- Motor de cota de mentira: enfileira todo mundo, menos o telefone terminado em 0009 (simula bloqueio por cota).
CREATE FUNCTION enqueue_dispatch_recipients_guarded(p_dispatch_id uuid, p_candidates jsonb, p_tipo_comunicacao text, p_provider text DEFAULT NULL,
  p_overrides jsonb DEFAULT '[]', p_skip_unify boolean DEFAULT false, p_override_quota boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
 INSERT INTO dispatch_recipients(dispatch_id, phone, status, unified_customer_id)
 SELECT p_dispatch_id, c->>'phone', 'pending', (c->>'unified_id')::uuid FROM jsonb_array_elements(p_candidates) c WHERE c->>'phone' NOT LIKE '%0009';
 GET DIAGNOSTICS n = ROW_COUNT; RETURN jsonb_build_object('inserted', n);
END $$;
\ir ../../drizzle/migrations/0450_ofertas_por_tamanho_liberar_aviso_loja.sql
\ir ../../drizzle/migrations/0451_campanha_por_tamanho_rotina.sql

-- A) Descontos acumulados: até 10% aceita, acima não; misto só nos itens com direito; nunca abaixo do custo.
DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p uuid:='00000000-0000-4000-8000-000000000003'; o uuid; d jsonb; j jsonb;
 i20 jsonb; i10 jsonb; normal jsonb := jsonb_build_object('id','n','title','NORMAL','price',100,'quantity',1);
BEGIN
 i20 := jsonb_build_object('id','o20','price',80,'quantity',1,'promo',true,'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',80));
 i10 := jsonb_build_object('id','o10','price',90,'quantity',1,'promo',true,'size_offer',jsonb_build_object('product_id',p,'preco_cheio',100,'preco_oferta',90));
 IF NOT campanha_oferta_item_acumula(i10,'ate_10') OR campanha_oferta_item_acumula(i20,'ate_10') OR campanha_oferta_item_acumula(i10,'nao')
    OR NOT campanha_oferta_item_acumula(normal,'nao')
    OR campanha_oferta_item_acumula(jsonb_build_object('price',89.99,'size_offer',jsonb_build_object('preco_cheio',100)),'ate_10')
    OR NOT campanha_oferta_item_acumula(jsonb_build_object('price',413.99,'size_offer',jsonb_build_object('preco_cheio',459.99)),'ate_10')
 THEN RAISE EXCEPTION 'regra de até 10%% errada'; END IF;
 UPDATE events SET size_offer_enabled=true, size_offer_charge_check_enabled=true, size_offer_stack_mode='ate_10' WHERE id=e;
 -- só oferta acima de 10%: cupom de 10% não vale nada
 INSERT INTO orders(event_id,origin,stage,products,discount_type,discount_value) VALUES(e,'catalog','awaiting_payment',jsonb_build_array(i20),'percentage',10) RETURNING id INTO o;
 d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>0 OR (d->>'atual')::numeric<>8 THEN RAISE EXCEPTION 'acima de 10%% aceitou desconto: %',d; END IF;
 -- misto: 10% vale só sobre o item normal (R$ 10), não sobre os R$ 180
 UPDATE orders SET products=jsonb_build_array(normal,i20) WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>10 OR (d->>'atual')::numeric<>18 THEN RAISE EXCEPTION 'misto errado: %',d; END IF;
 -- oferta de 10%: aceita, mas para no custo (90 - 40 = 50 de folga)
 UPDATE orders SET products=jsonb_build_array(i10), discount_type='fixed', discount_value=70 WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>50 THEN RAISE EXCEPTION 'desconto passou do custo: %',d; END IF;
 UPDATE orders SET discount_type='percentage', discount_value=10 WHERE id=o; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>9 OR (d->>'atual')::numeric<>9 THEN RAISE EXCEPTION 'oferta de 10%% não aceitou o cupom: %',d; END IF;
 -- opção "não acumula": nem a oferta de 10% aceita
 UPDATE events SET size_offer_stack_mode='nao' WHERE id=e; d := campanha_oferta_desconto_base(o);
 IF (d->>'permitido')::numeric<>0 THEN RAISE EXCEPTION 'modo "não acumula" aceitou: %',d; END IF;
 UPDATE events SET size_offer_stack_mode='ate_10' WHERE id=e;
 -- cashback ganho: misto com oferta de 20% conta só o item normal; com oferta de 10% conta tudo
 UPDATE orders SET products=jsonb_build_array(normal,i20), discount_type=NULL, discount_value=0 WHERE id=o;
 IF campanha_oferta_cashback_base(o,180)<>100 THEN RAISE EXCEPTION 'cashback do misto errado'; END IF;
 UPDATE orders SET products=jsonb_build_array(normal,i10) WHERE id=o;
 IF campanha_oferta_cashback_base(o,190)<>190 THEN RAISE EXCEPTION 'oferta de 10%% não ganhou cashback'; END IF;
 -- pedido sem item de oferta: nada muda
 UPDATE orders SET products=jsonb_build_array(normal) WHERE id=o;
 IF (campanha_oferta_desconto_base(o)->>'enabled')::boolean OR campanha_oferta_cashback_base(o,100)<>100 THEN RAISE EXCEPTION 'pedido normal foi afetado'; END IF;
 RAISE NOTICE 'OK: descontos acumulados — até 10%% aceita, acima não, misto só no que tem direito, nunca abaixo do custo, pedido normal igual';
END $$;

-- B) Conferência antes da cobrança: desconto indevido é acertado; par reservado enquanto outra cliente paga; reserva expira sozinha.
DO $$ DECLARE e uuid:='eeeeeeee-0000-4000-8000-000000000001'; p uuid:='00000000-0000-4000-8000-000000000003'; a uuid; b uuid; j jsonb;
BEGIN
 DELETE FROM campanha_oferta_snapshot WHERE product_id=p;
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
 SELECT max(snapshot_date), now(), p, '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2', 100, 80, 'lote_parado', 1, true, '36' FROM campanha_oferta_snapshot;
 a:=pg_temp.cart(e,p); b:=pg_temp.cart(e,p);
 -- cashback de R$ 15 num item com 20% de oferta: sai do pedido e a cobrança é recusada uma vez para a cliente conferir
 UPDATE orders SET cashback_id=gen_random_uuid(), cashback_amount=15, discount_type='fixed', discount_value=15 WHERE id=a;
 j:=campanha_oferta_cobranca_check(a);
 IF (j->>'ok')::boolean OR j->>'reason'<>'offer_discount' OR (SELECT cashback_id IS NOT NULL OR COALESCE(discount_value,0)<>0 OR discount_type IS NOT NULL FROM orders WHERE id=a)
 THEN RAISE EXCEPTION 'desconto indevido não foi retirado: %',j; END IF;
 j:=campanha_oferta_cobranca_check(a);
 IF NOT (j->>'ok')::boolean OR NOT EXISTS(SELECT 1 FROM campanha_oferta_reservas WHERE order_id=a AND product_id=p AND expires_at>now()+interval '25 minutes')
 THEN RAISE EXCEPTION 'não reservou o par: %',j; END IF;
 j:=campanha_oferta_cobranca_check(b);
 IF (j->>'ok')::boolean OR j->>'reason'<>'offer_reserved' OR EXISTS(SELECT 1 FROM campanha_oferta_reservas WHERE order_id=b) THEN RAISE EXCEPTION 'segunda cliente passou pela reserva: %',j; END IF;
 j:=campanha_oferta_cobranca_check(a); -- a própria dona renova
 IF NOT (j->>'ok')::boolean THEN RAISE EXCEPTION 'dona da reserva foi barrada'; END IF;
 UPDATE campanha_oferta_reservas SET expires_at=now()-interval '1 second' WHERE order_id=a;
 j:=campanha_oferta_cobranca_check(b);
 IF NOT (j->>'ok')::boolean OR NOT EXISTS(SELECT 1 FROM campanha_oferta_reservas WHERE order_id=b) THEN RAISE EXCEPTION 'reserva não expirou sozinha: %',j; END IF;
 -- chave desligada: nada de reserva nem de acerto
 DELETE FROM campanha_oferta_reservas;
 UPDATE events SET size_offer_charge_check_enabled=false WHERE id=e;
 j:=campanha_oferta_cobranca_check(a);
 IF NOT (j->>'ok')::boolean OR (j->>'checked')::boolean OR EXISTS(SELECT 1 FROM campanha_oferta_reservas) THEN RAISE EXCEPTION 'chave desligada mudou algo: %',j; END IF;
 UPDATE orders SET stage='cancelled' WHERE id IN (a,b);
 RAISE NOTICE 'OK: desconto indevido retirado antes da cobrança; par reservado por 30 min; expira sozinho; chave desligada = igual';
END $$;

-- C) Rotina: nasce desligada, acorda com a foto do dia, só manda para quem tem oferta no número, não repete, respeita live e desligar.
DO $$ DECLARE adm text:='aaaaaaaa-1111-4000-8000-000000000001'; j jsonb; rid uuid; ev uuid; d uuid; n integer; x record; hoje date := current_date;
 p1 uuid:='00000000-0000-4000-8000-000000000001'; r2 uuid; st text;
BEGIN
 UPDATE campanha_oferta_snapshot SET snapshot_date = hoje - 1;
 DELETE FROM customers_unified; DELETE FROM dispatch_touch_limits; DELETE FROM automation_opt_outs;
 INSERT INTO dispatch_touch_limits VALUES('quente',ARRAY['oferta'],4,5),('morno',ARRAY['oferta'],3,5),('frio',ARRAY['reativacao'],1,5);
 INSERT INTO customers_unified(name,phone_e164,shoe_size,classificacao_disparo)
 SELECT 'Cliente '||i, '55339888800'||lpad(i::text,2,'0'), '36', CASE WHEN i%2=0 THEN 'quente' ELSE 'morno' END FROM generate_series(1,9) i;
 INSERT INTO customers_unified(name,phone_e164,shoe_size,classificacao_disparo) VALUES
   ('Calça 37','5533988880037','37','quente'), ('Fria','5533988880050','36','frio'), ('Descadastrada','5533988880060','36','quente');
 INSERT INTO automation_opt_outs(phone,source) VALUES('5533988880060','prova');

 -- sem ser administrador não salva
 BEGIN PERFORM campanha_tamanho_salvar('{}'::jsonb); RAISE EXCEPTION 'salvou sem administrador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Apenas administradores.' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', adm, false);
 BEGIN PERFORM campanha_tamanho_salvar(jsonb_build_object('nome','X','tamanhos',jsonb_build_array('36'),'whatsapp_number_id','99999999-0000-4000-8000-000000000002','template_name','t','dias_semana','[1]'::jsonb));
   RAISE EXCEPTION 'aceitou instância não oficial'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Escolha um WhatsApp oficial ativo.' THEN RAISE; END IF; END;
 j := campanha_tamanho_salvar(jsonb_build_object('nome','Prova','tamanhos',jsonb_build_array('36','37','xx'),'whatsapp_number_id','99999999-0000-4000-8000-000000000001',
   'template_name','ofertas_numero','template_components',
   '[{"type":"BODY","text":"Oi {{1}}"},{"type":"BUTTONS","buttons":[{"type":"URL","url":"https://checkout.bananacalcados.com.br/pedido/{{1}}"}]}]'::jsonb,
   'variables_config','{"body_1":{"mode":"__first_name__","staticValue":""}}'::jsonb,
   'intervalo_dias',7,'hora',10,'dias_semana','[0,1,2,3,4,5,6]'::jsonb,'max_clientes',200));
 rid := (j->>'id')::uuid; ev := (j->>'event_id')::uuid;
 IF (j->>'ativa')::boolean OR j->>'proxima_data' IS NOT NULL OR j->'tamanhos' <> '["36","37"]'::jsonb
   OR j->'variables_config'->'button_url_0'->>'staticValue' <> (j->>'slug')||'/vitrine' OR NOT (j->>'has_dynamic_vars')::boolean
 THEN RAISE EXCEPTION 'campanha não nasceu desligada ou link não preenchido: %',j; END IF;
 SELECT e.size_offer_enabled AND e.size_offer_buttons_enabled AND e.size_offer_pix_rule_enabled AND e.size_offer_cancel_pix_enabled AND e.size_offer_charge_check_enabled
        AND e.public_catalog_enabled AND NOT e.live_followup_enabled AND e.created_at < now()-interval '1 year' AND e.size_offer_control_pct=0 AND e.size_offer_stack_mode='ate_10' AS ok
   INTO x FROM events e WHERE e.id=ev;
 IF NOT x.ok THEN RAISE EXCEPTION 'evento da campanha não ficou pronto'; END IF;
 IF (SELECT count(*) FROM events WHERE size_offer_enabled AND id NOT IN (ev,'eeeeeeee-0000-4000-8000-000000000001'))>0 THEN RAISE EXCEPTION 'ligou chave em outro evento'; END IF;

 -- desligada: a foto do dia não dispara nada
 PERFORM set_config('prova.uid', '', false);
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
 VALUES(hoje-1,now(),p1,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',2,true,'36');
 IF EXISTS(SELECT 1 FROM campanha_tamanho_execucoes) OR EXISTS(SELECT 1 FROM dispatch_history WHERE audience_source='oferta_tamanho') THEN RAISE EXCEPTION 'rotina desligada executou'; END IF;

 -- ligada, mas sem foto de hoje: não envia
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_ligar(rid, true);
 IF (j->>'proxima_data')::date <> hoje THEN RAISE EXCEPTION 'próxima data errada: %',j; END IF;
 PERFORM set_config('prova.uid', '', false);
 IF campanha_tamanho_executar(rid) <> 'sem_foto' THEN RAISE EXCEPTION 'enviou sem a foto do dia'; END IF;

 -- foto de hoje (só número 36 tem oferta): a própria foto acorda a rotina
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
 VALUES(hoje,now(),p1,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',2,true,'36');
 SELECT * INTO x FROM campanha_tamanho_execucoes WHERE rotina_id=rid AND dia=hoje;
 IF x.status IS DISTINCT FROM 'agendado' OR x.publico<>8 THEN RAISE EXCEPTION 'execução errada: %',x; END IF;
 d := x.dispatch_id;
 IF (SELECT status FROM dispatch_history WHERE id=d)<>'scheduled' OR (SELECT audience_source FROM dispatch_history WHERE id=d)<>'oferta_tamanho'
   OR (SELECT count(*) FROM dispatch_recipients WHERE dispatch_id=d AND status='pending')<>8
   OR EXISTS(SELECT 1 FROM dispatch_recipients WHERE dispatch_id=d AND phone IN ('5533988880037','5533988880050','5533988880060','5533988880009'))
   OR EXISTS(SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id=d AND (tamanho<>'36' OR phone='5533988880009'))
   OR (SELECT count(*) FROM campanha_oferta_publico WHERE dispatch_id=d)<>8
 THEN RAISE EXCEPTION 'público errado (sem oferta no número, fria, descadastrada ou barrada pela cota entrou)'; END IF;
 IF (SELECT proxima_data FROM campanha_tamanho_rotinas WHERE id=rid) <> hoje+7 THEN RAISE EXCEPTION 'não agendou a próxima'; END IF;
 -- o link de cada cliente abre no número dela
 UPDATE dispatch_recipients SET tracking_code='zz99aa' WHERE dispatch_id=d AND phone='5533988880001';
 IF campanha_oferta_tamanho_por_codigo(ev,'zz99aa') IS DISTINCT FROM '36' OR campanha_oferta_tamanho_por_codigo(ev,'nada00') IS NOT NULL THEN RAISE EXCEPTION 'número pelo código errado'; END IF;
 -- mesma foto de novo (ou segunda chamada): não duplica
 IF campanha_tamanho_executar(rid) <> 'nao_e_dia' THEN RAISE EXCEPTION 'executou duas vezes'; END IF;

 -- live no ar na hora de sair (10h): não sai, adia 30 min
 PERFORM set_config('campanha_tamanho.agora', ((hoje + time '10:00')::timestamp AT TIME ZONE 'America/Sao_Paulo')::text, false);
 UPDATE events SET is_live_broadcasting=true WHERE id='eeeeeeee-0000-4000-8000-000000000001';
 UPDATE dispatch_history SET status='sending' WHERE id=d AND status='scheduled';
 IF (SELECT status FROM dispatch_history WHERE id=d)<>'scheduled'
    OR (SELECT scheduled_at FROM dispatch_history WHERE id=d) <> (hoje + time '10:30')::timestamp AT TIME ZONE 'America/Sao_Paulo'
    OR (SELECT status||':'||motivo FROM campanha_tamanho_execucoes WHERE dispatch_id=d)<>'adiado:live_no_ar' THEN RAISE EXCEPTION 'disparou durante a live ou não adiou'; END IF;
 -- disparo comum nunca passa por essa trava
 INSERT INTO dispatch_history(id,status,audience_source) VALUES('dddddddd-0000-4000-8000-0000000000aa','scheduled','crm');
 UPDATE dispatch_history SET status='sending' WHERE id='dddddddd-0000-4000-8000-0000000000aa';
 IF (SELECT status FROM dispatch_history WHERE id='dddddddd-0000-4000-8000-0000000000aa')<>'sending' THEN RAISE EXCEPTION 'trava mexeu em disparo comum'; END IF;
 UPDATE events SET is_live_broadcasting=false;
 -- outro disparo saindo: também espera
 UPDATE dispatch_history SET status='sending' WHERE id=d AND status='scheduled';
 IF (SELECT status FROM dispatch_history WHERE id=d)='sending' OR (SELECT motivo FROM campanha_tamanho_execucoes WHERE dispatch_id=d)<>'disparo_saindo' THEN RAISE EXCEPTION 'saiu junto de outro disparo'; END IF;
 UPDATE dispatch_history SET status='completed' WHERE id='dddddddd-0000-4000-8000-0000000000aa';
 -- caminho livre: sai
 UPDATE dispatch_history SET status='sending' WHERE id=d AND status='scheduled';
 IF (SELECT status FROM dispatch_history WHERE id=d)<>'sending' OR (SELECT status FROM campanha_tamanho_execucoes WHERE dispatch_id=d)<>'enviando' THEN RAISE EXCEPTION 'não saiu com o caminho livre'; END IF;
 UPDATE dispatch_history SET status='completed' WHERE id=d;
 UPDATE dispatch_recipients SET status='sent', sent_at=now() WHERE dispatch_id=d;
 -- não repete para a mesma cliente antes de 7 dias, mesmo se a rotina for chamada de novo
 DELETE FROM campanha_tamanho_execucoes WHERE rotina_id=rid;
 UPDATE campanha_tamanho_rotinas SET proxima_data=hoje WHERE id=rid;
 st := campanha_tamanho_executar(rid);
 IF st <> 'sem_clientes' THEN RAISE EXCEPTION 'repetiu para a mesma cliente antes de 7 dias: % / %', st, (SELECT jsonb_agg(phone) FROM campanha_oferta_publico WHERE event_id=ev); END IF;

 -- fim do dia (19h45) com live no ar: não sai hoje, libera as clientes e fica para o próximo dia permitido
 DELETE FROM campanha_tamanho_execucoes WHERE rotina_id=rid; DELETE FROM campanha_oferta_publico WHERE event_id=ev; DELETE FROM dispatch_recipients WHERE dispatch_id=d;
 UPDATE campanha_tamanho_rotinas SET proxima_data=hoje WHERE id=rid;
 IF campanha_tamanho_executar(rid) <> 'agendado' THEN RAISE EXCEPTION 'não reagendou'; END IF;
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id=rid AND dia=hoje;
 PERFORM set_config('campanha_tamanho.agora', ((hoje + time '19:45')::timestamp AT TIME ZONE 'America/Sao_Paulo')::text, false);
 UPDATE events SET is_live_broadcasting=true WHERE id='eeeeeeee-0000-4000-8000-000000000001';
 UPDATE dispatch_history SET status='sending' WHERE id=d AND status='scheduled';
 UPDATE events SET is_live_broadcasting=false;
 IF (SELECT status FROM dispatch_history WHERE id=d)<>'cancelled' OR EXISTS(SELECT 1 FROM dispatch_recipients WHERE dispatch_id=d AND status='pending')
   OR EXISTS(SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id=d) OR (SELECT status FROM campanha_tamanho_execucoes WHERE dispatch_id=d)<>'cancelado'
   OR (SELECT proxima_data FROM campanha_tamanho_rotinas WHERE id=rid)<>hoje+1 THEN RAISE EXCEPTION 'fim do dia: não ficou para o próximo dia permitido'; END IF;
 PERFORM set_config('campanha_tamanho.agora', '', false);

 -- rotina só com número sem oferta: pula e não cria disparo
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_salvar(jsonb_build_object('nome','Só 37','tamanhos',jsonb_build_array('37'),'whatsapp_number_id','99999999-0000-4000-8000-000000000001',
   'template_name','ofertas_numero','intervalo_dias',3,'hora',9,'dias_semana','[0,1,2,3,4,5,6]'::jsonb,'controle',true,'acumula','nao'));
 r2 := (j->>'id')::uuid;
 IF (SELECT size_offer_control_pct<>10 OR size_offer_stack_mode<>'nao' FROM events WHERE id=(j->>'event_id')::uuid) THEN RAISE EXCEPTION 'opções simples não chegaram ao evento'; END IF;
 PERFORM campanha_tamanho_ligar(r2, true);
 PERFORM set_config('prova.uid', '', false);
 UPDATE campanha_tamanho_rotinas SET proxima_data=hoje WHERE id=r2;
 SELECT count(*) INTO n FROM dispatch_history;
 IF campanha_tamanho_executar(r2) <> 'sem_oferta_nos_numeros' OR (SELECT count(*) FROM dispatch_history)<>n
   OR (SELECT status||':'||motivo FROM campanha_tamanho_execucoes WHERE rotina_id=r2)<>'pulou:sem_oferta_nos_numeros' THEN RAISE EXCEPTION 'mandou para número sem oferta'; END IF;

 -- desligar cancela o envio que ainda não saiu e libera as clientes
 UPDATE campanha_tamanho_rotinas SET proxima_data=hoje, intervalo_dias=1 WHERE id=rid;
 DELETE FROM campanha_tamanho_execucoes WHERE rotina_id=rid; DELETE FROM campanha_oferta_publico WHERE event_id=ev; DELETE FROM dispatch_recipients WHERE dispatch_id=d;
 IF campanha_tamanho_executar(rid) <> 'agendado' THEN RAISE EXCEPTION 'não reagendou para o teste de desligar'; END IF;
 SELECT dispatch_id INTO d FROM campanha_tamanho_execucoes WHERE rotina_id=rid AND dia=hoje;
 PERFORM set_config('prova.uid', adm, false);
 PERFORM campanha_tamanho_ligar(rid, false);
 IF (SELECT status FROM dispatch_history WHERE id=d)<>'cancelled' OR EXISTS(SELECT 1 FROM dispatch_recipients WHERE dispatch_id=d AND status='pending')
   OR EXISTS(SELECT 1 FROM campanha_oferta_publico WHERE dispatch_id=d) OR (SELECT ativa FROM campanha_tamanho_rotinas WHERE id=rid) THEN RAISE EXCEPTION 'desligar não cancelou o envio pendente'; END IF;
 j := campanha_tamanho_painel();
 IF jsonb_array_length(j)<>2 OR jsonb_array_length(campanha_tamanho_resumo(ev)->'tamanhos')<>12 THEN RAISE EXCEPTION 'painel/resumo errados'; END IF;
 j := campanha_tamanho_teste(rid,'33988887777','36');
 IF NOT (j->>'teste')::boolean OR j->>'link' NOT LIKE '%/vitrine?n=36&t=%' THEN RAISE EXCEPTION 'teste individual errado: %',j; END IF;
 PERFORM set_config('prova.uid', '', false);
 RAISE NOTICE 'OK: rotina nasce desligada, acorda com a foto, só número com oferta, sem repetir, nunca durante live/outro disparo, desligar cancela';
END $$;

-- D) Pedido "pago após lote esgotado" liberado: a compra só vai para a Meta na liberação.
DO $$ DECLARE o uuid; n integer;
BEGIN
 PERFORM set_config('prova.uid', 'aaaaaaaa-1111-4000-8000-000000000001', false);
 INSERT INTO orders(event_id,stage,is_paid,products,size_offer_hold) VALUES('eeeeeeee-0000-4000-8000-000000000001','paid',true,
   '[{"price":80,"quantity":1}]'::jsonb,'{"motivo":"pago_apos_lote_esgotado"}'::jsonb) RETURNING id INTO o;
 SELECT count(*) INTO n FROM net.calls WHERE url LIKE '%meta-capi-event';
 PERFORM campanha_oferta_hold_liberar(o); PERFORM campanha_oferta_hold_liberar(o);
 IF (SELECT count(*) FROM net.calls WHERE url LIKE '%meta-capi-event' AND body->>'order_id'=o::text AND (body->>'value')::numeric=80)<>1 THEN RAISE EXCEPTION 'compra não foi (uma vez) para a Meta ao liberar'; END IF;
 PERFORM set_config('prova.uid', '', false);
 RAISE NOTICE 'OK: liberado pela equipe manda a compra para a Meta uma única vez';
END $$;
