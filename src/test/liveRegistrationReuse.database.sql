\set ON_ERROR_STOP on
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('test.role',true),''),'service_role') $$;
CREATE FUNCTION public.is_team_member(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $1 IS NOT NULL$$;
CREATE FUNCTION public.has_module_access(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $1 IS NOT NULL$$;
CREATE FUNCTION public.event_phone_key(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT right(regexp_replace($1,'\D','','g'),10)$$;
CREATE TABLE public.customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), whatsapp text);
CREATE TABLE public.orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,customer_id uuid,products jsonb DEFAULT '[{"title":"teste"}]',is_paid boolean DEFAULT false,paid_externally boolean DEFAULT false,stage text DEFAULT 'incomplete_order',merged_into_order_id uuid,registered_at timestamptz,selfservice_cart_sent_at timestamptz,created_at timestamptz DEFAULT now());
CREATE TABLE public.live_selfservice_accesses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,order_ids uuid[] DEFAULT '{}',confirmed_phone text,confirmed_phone_key text,whatsapp_confirmed_at timestamptz,registered_at timestamptz,metadata jsonb DEFAULT '{}',updated_at timestamptz);
CREATE TABLE public.customer_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_id uuid UNIQUE,full_name text,cpf text,email text,whatsapp text,cep text,address text,address_number text,complement text,neighborhood text,city text,state text,created_at timestamptz DEFAULT now(),fbp text,fbc text,client_ip text,client_user_agent text,event_source_url text,selfservice_advertising_consent_id uuid,selfservice_advertising_snapshot jsonb);
CREATE TABLE public.selfservice_message_queue(message_key text PRIMARY KEY,event_id uuid,order_id uuid,kind text,phone text,whatsapp_number_id uuid,payload jsonb);
CREATE TABLE public.live_followup_cart_leases(order_id uuid PRIMARY KEY);
CREATE TABLE public.notify_calls(order_id uuid);
CREATE SCHEMA net;
CREATE TABLE public.internal_function_secrets(key text,value text);
CREATE TABLE public.app_settings(key text,value jsonb);
INSERT INTO internal_function_secrets VALUES('cron_secret','test-only');
INSERT INTO app_settings VALUES('selfservice_queue_worker_url','{"url":"http://test/selfservice-message-worker"}');
CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb) RETURNS bigint LANGUAGE plpgsql AS $$BEGIN INSERT INTO notify_calls VALUES((body->>'orderId')::uuid);RETURN 1;END$$;
CREATE FUNCTION public.selfservice_queue_enqueue(text,uuid,uuid,text,text,uuid,jsonb) RETURNS boolean LANGUAGE plpgsql AS $$BEGIN INSERT INTO selfservice_message_queue VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING;RETURN FOUND;END$$;
\ir ../../drizzle/migrations/0384_live_same_event_confirmed_registration_reuse.sql
DO $$
DECLARE e uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid; x uuid:=gen_random_uuid(); y uuid:=gen_random_uuid(); z uuid; result jsonb; ids uuid[]; d jsonb:='{"full_name":"Pessoa Teste","cpf":"52998224725","email":"pessoa@example.com","cep":"35000000","address":"Rua Teste","address_number":"10","complement":"","neighborhood":"Centro","city":"GV","state":"MG"}';
BEGIN
 INSERT INTO customers VALUES(c,'5533999998155');
 INSERT INTO orders(id,event_id,customer_id) VALUES(x,e,c),(y,e,c);
 INSERT INTO live_selfservice_accesses(id,event_id,order_ids,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(a,e,ARRAY[x],'5533999998155',event_phone_key('5533999998155'),now(),now(),jsonb_build_object('registration_details',d));
 result:=live_registration_reuse_apply(a);
 IF (SELECT count(*) FROM customer_registrations WHERE order_id IN(x,y))<>2 OR (SELECT count(*) FROM orders WHERE id IN(x,y) AND registered_at IS NOT NULL)<>2 THEN RAISE EXCEPTION 'Two orders not registered'; END IF;
 IF NOT ((SELECT order_ids FROM live_selfservice_accesses WHERE id=a) @> ARRAY[x,y]) THEN RAISE EXCEPTION 'Access did not expand'; END IF;
 ids:=live_registration_pending_links(a,ARRAY[x,y]);
 IF cardinality(ids)<>2 OR NOT live_registration_cart_enqueue(a,ids,'confirm:'||a,NULL,jsonb_build_object('order_ids',ids,'text','two links')) THEN RAISE EXCEPTION 'Two-link enqueue failed'; END IF;
 IF live_registration_cart_enqueue(a,ids,'cart:'||y,NULL,jsonb_build_object('order_ids',ids,'text','duplicate')) OR (SELECT count(*) FROM selfservice_message_queue)<>1 THEN RAISE EXCEPTION 'Duplicate message'; END IF;
 RAISE NOTICE 'PASS: two open orders, two registrations, one queue message; overlapping callback blocked';
 UPDATE orders SET selfservice_cart_sent_at=now() WHERE id=x;
 IF cardinality(live_registration_pending_links(a,ARRAY[x,y]))<>0 THEN RAISE EXCEPTION 'Sent or queued links returned'; END IF;
 z:=gen_random_uuid(); INSERT INTO orders(id,event_id,customer_id) VALUES(z,e,c);
 PERFORM live_registration_reuse_apply(a);
 ids:=live_registration_pending_links(a,ARRAY[x,y,z]);
 IF ids<>ARRAY[z] THEN RAISE EXCEPTION 'Only new pending link expected'; END IF;
 IF NOT live_registration_cart_enqueue(a,ids,'cart:'||z,NULL,jsonb_build_object('order_ids',ids,'text','one link')) THEN RAISE EXCEPTION 'New order enqueue failed'; END IF;
 RAISE NOTICE 'PASS: new order reuses registration without resending old links';
 -- Customer relationship cannot override a different full WhatsApp.
 UPDATE customers SET whatsapp='5533999988155' WHERE id=c;
 result:=live_registration_reuse_source(e,c);
 IF result->>'available'='true' OR result->>'conflict'<>'true' THEN RAISE EXCEPTION 'Conflicting full phone reused'; END IF;
 RAISE NOTICE 'PASS: divergent full WhatsApp blocked';
 UPDATE customers SET whatsapp='5533999998155' WHERE id=c;
 b:=gen_random_uuid(); INSERT INTO live_selfservice_accesses(id,event_id,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(b,e,'5533999998155',event_phone_key('5533999998155'),now(),now(),jsonb_build_object('registration_details',d||'{"address":"Outra Rua"}'));
 IF live_registration_reuse_source(e,c)->>'available'='true' THEN RAISE EXCEPTION 'Conflicting candidates reused'; END IF;
 RAISE NOTICE 'PASS: two different confirmed registrations blocked';
 DELETE FROM live_selfservice_accesses WHERE id=b;
 -- Button copies, records authenticated actor and calls only the normal notifier.
 z:=gen_random_uuid(); INSERT INTO orders(id,event_id,customer_id) VALUES(z,e,c);
 PERFORM set_config('test.uid','11111111-1111-4111-8111-111111111111',true); PERFORM set_config('test.role','authenticated',true);
 IF live_registration_reuse_status(e,c,z)->>'available'<>'true' THEN RAISE EXCEPTION 'Button should be available'; END IF;
 PERFORM live_registration_reuse_for_order(z);
 IF NOT EXISTS(SELECT 1 FROM live_registration_reuses WHERE order_id=z AND mode='button' AND created_by=auth.uid()) OR NOT EXISTS(SELECT 1 FROM notify_calls WHERE order_id=z) THEN RAISE EXCEPTION 'Button audit/notification absent'; END IF;
 RAISE NOTICE 'PASS: button registers order, records user and schedules normal callback';
 -- Complete manual registration is immutable; partial manual fields retained.
 UPDATE customer_registrations SET address='Rua Manual' WHERE order_id=z;
 PERFORM set_config('test.role','service_role',true); PERFORM live_registration_reuse_apply(a);
 IF (SELECT address FROM customer_registrations WHERE order_id=z)<>'Rua Manual' THEN RAISE EXCEPTION 'Complete manual data overwritten'; END IF;
 UPDATE customer_registrations SET email='',address='Rua Manual' WHERE order_id=z;
 PERFORM live_registration_reuse_apply(a);
 IF (SELECT address FROM customer_registrations WHERE order_id=z)<>'Rua Manual' OR (SELECT email FROM customer_registrations WHERE order_id=z)<>'pessoa@example.com' THEN RAISE EXCEPTION 'Partial manual data overwritten'; END IF;
 RAISE NOTICE 'PASS: complete and partial manual fields preserved';
 -- No cross-event, cancelled, merged, paid or empty orders.
 INSERT INTO orders(event_id,customer_id,stage) VALUES(e,c,'cancelled'); INSERT INTO orders(event_id,customer_id,is_paid) VALUES(e,c,true); INSERT INTO orders(event_id,customer_id,merged_into_order_id) VALUES(e,c,x); INSERT INTO orders(event_id,customer_id,products) VALUES(e,c,'[]'); INSERT INTO orders(event_id,customer_id) VALUES(gen_random_uuid(),c);
 PERFORM live_registration_reuse_apply(a);
 IF EXISTS(SELECT 1 FROM customer_registrations r JOIN orders o ON o.id=r.order_id WHERE o.event_id<>e OR o.stage='cancelled' OR o.is_paid OR o.merged_into_order_id IS NOT NULL OR o.products='[]') THEN RAISE EXCEPTION 'Ineligible order reused'; END IF;
 RAISE NOTICE 'PASS: cancelled, paid, merged, empty and other-event orders excluded';
 -- Exact customer identity works without phone or Instagram, and new-order callback uses it.
 UPDATE customers SET whatsapp=NULL WHERE id=c;
 z:=gen_random_uuid(); INSERT INTO orders(id,event_id,customer_id) VALUES(z,e,c);
 PERFORM selfservice_notify_late_order(z);
 IF NOT EXISTS(SELECT 1 FROM notify_calls WHERE order_id=z) THEN RAISE EXCEPTION 'Exact-customer callback lost'; END IF;
 PERFORM live_registration_reuse_apply(a);
 IF NOT EXISTS(SELECT 1 FROM customer_registrations WHERE order_id=z) THEN RAISE EXCEPTION 'Exact customer without phone not reused'; END IF;
 RAISE NOTICE 'PASS: same customer without full phone reuses safely and schedules callback';
 -- Same suffix is never identity.
 c:=gen_random_uuid(); INSERT INTO customers VALUES(c,'5533988888155');
 IF live_registration_reuse_source(e,c)->>'available'='true' THEN RAISE EXCEPTION 'Suffix-only identity reused'; END IF;
 RAISE NOTICE 'PASS: same last four digits do not establish identity';
END $$;
