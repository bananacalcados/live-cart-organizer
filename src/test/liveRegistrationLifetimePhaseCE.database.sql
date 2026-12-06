\set ON_ERROR_STOP on
\ir liveRegistrationLifetime.database.sql
-- Amplia somente o banco descartável com as colunas usadas pela fase C/E.
ALTER TABLE public.orders ADD COLUMN phone_last4 text;
ALTER TABLE public.live_selfservice_accesses ADD COLUMN confirm_code text, ADD COLUMN form_draft jsonb, ADD COLUMN confirmed_number_id uuid, ADD COLUMN confirm_message_id uuid, ADD COLUMN instagram text;
ALTER TABLE public.selfservice_message_queue ADD COLUMN status text DEFAULT 'pending', ADD COLUMN next_attempt_at timestamptz DEFAULT now(), ADD COLUMN last_error text;
ALTER TABLE public.live_followup_jobs ADD COLUMN status text DEFAULT 'pending', ADD COLUMN reason text;
ALTER TABLE public.events ADD COLUMN operation_mode text, ADD COLUMN self_service_lifetime_registration_enabled boolean DEFAULT false;
CREATE TABLE public.live_followup_settings(id boolean PRIMARY KEY,value jsonb);
INSERT INTO public.live_followup_settings VALUES(true,'{"lifetime_auto_send_seconds":60}');
CREATE TABLE public.banned_test_orders(order_id uuid PRIMARY KEY);
CREATE FUNCTION public.purchase_ban_blocked(jsonb,uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT EXISTS(SELECT 1 FROM banned_test_orders WHERE order_id=$2)$$;
CREATE FUNCTION public.live_followup_source_contexts(integer) RETURNS TABLE(source_key text,changed_at timestamptz,context jsonb) LANGUAGE sql AS $$SELECT NULL::text,NULL::timestamptz,jsonb_build_object('access',jsonb_build_object('instagram',a.instagram)) FROM live_selfservice_accesses a WHERE false$$;
CREATE OR REPLACE FUNCTION public.live_followup_job_context(p_job_id uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('access',jsonb_build_object('registered_at',coalesce(a.registered_at,CASE WHEN j.type='A' AND public.live_registration_lifetime_order_source(o.customer_id,o.id)->>'available'='true' THEN now() END))) FROM live_followup_jobs j LEFT JOIN live_selfservice_accesses a ON a.id=j.access_id LEFT JOIN orders o ON o.id=j.order_id WHERE j.id=p_job_id$$;
\ir ../../drizzle/migrations/0389_live_lifetime_registration_phase_ce.sql
\ir ../../drizzle/migrations/0390_live_lifetime_phase_ce_guard_fix.sql

DO $$
DECLARE old_event uuid:=gen_random_uuid(); new_event uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); source uuid:=gen_random_uuid(); current_access uuid:=gen_random_uuid(); oid uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); result jsonb; due timestamptz; code text:='ABCDE';
 d jsonb:='{"full_name":"Maria Silva","cpf":"52998224725","email":"maria@example.com","cep":"35000000","address":"Rua Azul","address_number":"123","complement":"","neighborhood":"Centro","city":"GV","state":"MG"}';
 alt jsonb:='{"cep":"35000001","address":"Rua Nova","address_number":"456","complement":"Apto 1","neighborhood":"Bairro Novo","city":"GV","state":"MG"}';
 a_phone text:='5533999990001'; b_phone text:='5533999990002'; sender uuid:='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
BEGIN
 TRUNCATE customers,orders,live_selfservice_accesses,customer_registrations,selfservice_message_queue,live_registration_reuses,live_registration_cart_reservations,live_followup_jobs,events CASCADE;
 INSERT INTO events(id,name,operation_mode,self_service_lifetime_registration_enabled) VALUES(old_event,'Antiga','whatsapp_autoatendimento',false),(new_event,'Nova','whatsapp_autoatendimento',false);
 INSERT INTO customers(id,whatsapp) VALUES(c,a_phone);
 INSERT INTO live_selfservice_accesses(id,event_id,entered_phone,phone_key,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(source,old_event,a_phone,event_phone_key(a_phone),b_phone,event_phone_key(b_phone),now()-interval '1 day',now()-interval '1 day',jsonb_build_object('registration_details',d));
 INSERT INTO orders(id,event_id,customer_id,phone_last4) VALUES(oid,new_event,c,right(a_phone,4));
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,entered_phone,phone_key,metadata) VALUES(current_access,new_event,ARRAY[oid],a_phone,event_phone_key(a_phone),'{}');
 -- Desligado: exatamente o caminho antigo, sem marcação nem agendamento.
 result:=live_registration_lifetime_identify(current_access,a_phone);
 IF result->>'available'<>'false' OR EXISTS(SELECT 1 FROM selfservice_message_queue WHERE kind='lifetime_auto_cart') THEN RAISE EXCEPTION 'Feature flag off changed legacy behavior'; END IF;
 UPDATE events SET self_service_lifetime_registration_enabled=true WHERE id=new_event;
 result:=live_registration_lifetime_identify(current_access,a_phone);
 IF result->>'known'<>'true' OR result->>'first_name'<>'Maria' OR result->>'delivery_address'<>'Rua Azul, nº ***, Centro, GV/MG' OR result ? 'cpf' OR result ? 'email' OR result ? 'details' THEN RAISE EXCEPTION 'Unsafe public projection: %',result; END IF;
 SELECT next_attempt_at INTO due FROM selfservice_message_queue WHERE message_key='lifetime-auto:'||oid AND kind='lifetime_auto_cart' AND whatsapp_number_id IS NULL;
 IF due IS NULL OR due<now()+interval '59 seconds' OR due>now()+interval '61 seconds' THEN RAISE EXCEPTION 'Automatic schedule missing/wrong'; END IF;
 RAISE NOTICE 'PASS: flag off unchanged; masked identify and one delayed internal job';

 -- A confirmação manual gera código, mantém WhatsApp ainda não confirmado e aplica o endereço só ao pedido.
 result:=live_registration_lifetime_apply(current_access,a_phone,NULL,'confirmação_1_toque',alt,code);
 IF result->>'ok'<>'true' OR (SELECT confirm_code FROM live_selfservice_accesses WHERE id=current_access)<>code OR (SELECT whatsapp_confirmed_at FROM live_selfservice_accesses WHERE id=current_access) IS NOT NULL THEN RAISE EXCEPTION 'One-tap confirmation failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM customer_registrations WHERE order_id=oid AND address='Rua Nova' AND address_number='456' AND whatsapp=a_phone) OR NOT EXISTS(SELECT 1 FROM live_registration_reuses WHERE order_id=oid AND mode='confirmação_1_toque') THEN RAISE EXCEPTION 'Alternative address/audit not saved'; END IF;
 RAISE NOTICE 'PASS: one-tap code and order-only alternative address';

 -- Novo pedido isolado: edição cancela somente o agendamento e impede envio com endereço antigo.
 UPDATE orders SET stage='cancelled' WHERE id=oid;
 oid:=gen_random_uuid(); current_access:=gen_random_uuid();
 INSERT INTO orders(id,event_id,customer_id,phone_last4) VALUES(oid,new_event,c,right(a_phone,4));
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,entered_phone,phone_key,metadata) VALUES(current_access,new_event,ARRAY[oid],a_phone,event_phone_key(a_phone),'{}');
 PERFORM live_registration_lifetime_identify(current_access,a_phone);
 IF live_registration_lifetime_cancel(current_access,a_phone) IS NOT TRUE THEN RAISE EXCEPTION 'Cancel function rejected access'; END IF;
 IF (SELECT status FROM selfservice_message_queue WHERE message_key='lifetime-auto:'||oid)<>'cancelled' THEN RAISE EXCEPTION 'Edit did not cancel schedule'; END IF;
 result:=live_registration_lifetime_apply(current_access,a_phone,oid,'automático',NULL,NULL);
 IF result->>'ok'<>'false' THEN RAISE EXCEPTION 'Edit did not stop automatic send'; END IF;
 RAISE NOTICE 'PASS: editing cancels automatic sending without blocking manual flow';

 -- Pedido único: aplicação automática, telefone histórico confirmado, histórico e fila normal cart:<orderId>.
 UPDATE orders SET stage='cancelled' WHERE id=oid;
 oid:=gen_random_uuid(); current_access:=gen_random_uuid();
 INSERT INTO orders(id,event_id,customer_id,phone_last4) VALUES(oid,new_event,c,right(a_phone,4));
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,entered_phone,phone_key,metadata) VALUES(current_access,new_event,ARRAY[oid],a_phone,event_phone_key(a_phone),'{}');
 INSERT INTO live_followup_jobs(id,type,order_id,access_id,status) VALUES(gen_random_uuid(),'A',oid,current_access,'pending'),(gen_random_uuid(),'D',oid,current_access,'pending'),(gen_random_uuid(),'E',oid,current_access,'pending');
 PERFORM live_registration_lifetime_identify(current_access,a_phone);
 result:=live_registration_lifetime_apply(current_access,a_phone,oid,'automático',NULL,NULL);
 IF result->>'ok'<>'true' OR result->>'phone'<>b_phone OR NOT EXISTS(SELECT 1 FROM customer_registrations WHERE order_id=oid AND whatsapp=b_phone AND address='Rua Azul') OR NOT EXISTS(SELECT 1 FROM live_registration_reuses WHERE order_id=oid AND mode='automático') THEN RAISE EXCEPTION 'Automatic apply failed: %',result; END IF;
 IF (SELECT count(*) FROM live_followup_jobs WHERE order_id=oid AND type='A' AND status='cancelled')<>1 OR (SELECT count(*) FROM live_followup_jobs WHERE order_id=oid AND type IN('D','E') AND status='pending')<>2 THEN RAISE EXCEPTION 'Followup scope changed'; END IF;
 IF NOT live_registration_lifetime_cart_enqueue(oid,source,sender,jsonb_build_object('text','link com endereço','order_ids',jsonb_build_array(oid))) THEN RAISE EXCEPTION 'Automatic cart was not accepted by existing queue'; END IF;
 IF live_registration_lifetime_cart_enqueue(oid,source,sender,jsonb_build_object('text','duplicado','order_ids',jsonb_build_array(oid))) OR (SELECT count(*) FROM selfservice_message_queue WHERE message_key='cart:'||oid)<>1 THEN RAISE EXCEPTION 'Duplicate automatic cart'; END IF;
 result:=live_registration_lifetime_apply(current_access,a_phone,oid,'automático',NULL,NULL);
 IF result->>'ok'<>'false' THEN RAISE EXCEPTION 'Automatic apply repeated after queue'; END IF;
 RAISE NOTICE 'PASS: automatic apply, audit, A-only cancellation and idempotent normal cart queue';

 -- Banida e telefone final ambíguo não agendam.
 UPDATE orders SET stage='cancelled' WHERE id=oid;
 oid:=gen_random_uuid(); current_access:=gen_random_uuid(); other:=gen_random_uuid();
 INSERT INTO orders(id,event_id,customer_id,phone_last4) VALUES(oid,new_event,c,right(a_phone,4)),(other,new_event,c,right(a_phone,4));
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,entered_phone,phone_key,metadata) VALUES(current_access,new_event,ARRAY[oid],a_phone,event_phone_key(a_phone),'{}');
 PERFORM live_registration_lifetime_identify(current_access,a_phone);
 IF EXISTS(SELECT 1 FROM selfservice_message_queue WHERE message_key='lifetime-auto:'||oid) THEN RAISE EXCEPTION 'Ambiguous order scheduled'; END IF;
 UPDATE orders SET stage='cancelled' WHERE id=other;
 INSERT INTO banned_test_orders VALUES(oid);
 PERFORM live_registration_lifetime_identify(current_access,a_phone);
 IF EXISTS(SELECT 1 FROM selfservice_message_queue WHERE message_key='lifetime-auto:'||oid) THEN RAISE EXCEPTION 'Banned customer scheduled'; END IF;
 RAISE NOTICE 'PASS: ambiguity and purchase ban fail closed';

 -- Sem pedido, o cadastro é reconhecido mas nenhuma mensagem automática é criada.
 current_access:=gen_random_uuid();
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,entered_phone,phone_key,metadata) VALUES(current_access,new_event,'{}',a_phone,event_phone_key(a_phone),'{}');
 result:=live_registration_lifetime_identify(current_access,a_phone);
 IF result->>'known'<>'true' OR result->>'auto_send_at' IS NOT NULL OR EXISTS(SELECT 1 FROM selfservice_message_queue WHERE kind='lifetime_auto_cart' AND payload->>'access_id'=current_access::text) THEN RAISE EXCEPTION 'No-order automatic send exists'; END IF;
 IF has_function_privilege('anon','public.live_registration_lifetime_identify(uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.live_registration_lifetime_apply(uuid,text,uuid,text,jsonb,text)','EXECUTE') THEN RAISE EXCEPTION 'Private C/E function exposed'; END IF;
 RAISE NOTICE 'PASS: no order means no automatic message; private functions stay service-only';
END $$;
