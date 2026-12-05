\set ON_ERROR_STOP on
\ir liveRegistrationReuse.database.sql
-- Fixture-only reset: the preceding regression uses the same synthetic CPF.
TRUNCATE public.customers,public.orders,public.live_selfservice_accesses,public.customer_registrations,public.selfservice_message_queue,public.live_registration_reuses,public.notify_calls CASCADE;
CREATE TABLE public.customers_unified(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,cpf text,email text,phone_e164 text,cep text,address text,address_number text,complement text,neighborhood text,city text,state text,merged_into_id uuid,is_archived boolean DEFAULT false,metadata jsonb DEFAULT '{}',updated_at timestamptz DEFAULT now());
ALTER TABLE public.live_selfservice_accesses ADD COLUMN entered_phone text, ADD COLUMN phone_key text;
ALTER TABLE public.customer_registrations ADD COLUMN customer_id uuid;
CREATE TABLE public.events(id uuid PRIMARY KEY,name text);
CREATE TABLE public.live_followup_jobs(id uuid PRIMARY KEY,type text,order_id uuid,access_id uuid);
CREATE FUNCTION public.selfservice_br_phone(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT CASE WHEN d ~ '^55\d{10}$' THEN left(d,4)||'9'||substring(d from 5) ELSE d END FROM (SELECT CASE WHEN x ~ '^\d{10,11}$' THEN '55'||x ELSE x END d FROM (SELECT regexp_replace(coalesce(p,''),'\D','','g') x) s) t$$;
CREATE FUNCTION public.live_event_sender(uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}'::jsonb$$;
\ir ../../drizzle/migrations/0382_live_registration_gate_respects_later_registration.sql
CREATE FUNCTION public.live_followup_job_context(p_job_id uuid) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('access',jsonb_build_object('registered_at',a.registered_at)) FROM live_followup_jobs j LEFT JOIN orders o ON o.id=j.order_id LEFT JOIN live_selfservice_accesses a ON a.id=j.access_id WHERE j.id=p_job_id
$$;
\ir ../../drizzle/migrations/0386_live_lifetime_registration_safe_phase_abd.sql
\ir ../../drizzle/migrations/0387_live_lifetime_registration_guard_parity.sql
DO $$
DECLARE old_event uuid:=gen_random_uuid(); new_event uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); bad uuid:=gen_random_uuid(); src uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); x uuid:=gen_random_uuid(); r jsonb;
 a_phone text:='5533999990001'; b_phone text:='5533999990002'; queued boolean; again boolean; d jsonb:='{"full_name":"Maria Silva","cpf":"52998224725","email":"maria@example.com","cep":"35000000","address":"Rua Azul","address_number":"10","complement":"","neighborhood":"Centro","city":"GV","state":"MG"}';
BEGIN
 INSERT INTO customers VALUES(c,b_phone),(bad,'5533988880002');
 INSERT INTO live_selfservice_accesses(id,event_id,entered_phone,phone_key,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(src,old_event,a_phone,event_phone_key(a_phone),b_phone,event_phone_key(b_phone),now()-interval '1 day',now()-interval '1 day',jsonb_build_object('registration_details',d,'entered_phone_original',a_phone));
 INSERT INTO customers_unified(name,cpf,phone_e164) VALUES('Maria Silva','52998224725',a_phone),('Maria',NULL,b_phone);
 IF live_registration_lifetime_source(a_phone)->>'available'<>'true' OR live_registration_lifetime_source(b_phone)->>'access_id'<>src::text THEN RAISE EXCEPTION 'Typed and confirmed phones not found'; END IF;
 IF selfservice_reconcile_confirmed_phone(src)<>'linked_live_phones' OR (SELECT count(*) FROM customers_unified WHERE merged_into_id IS NOT NULL)<>0 THEN RAISE EXCEPTION 'Partial first name blocked or merged'; END IF;
 IF NOT ((SELECT metadata#>'{live_registration_phones,phones}' FROM customers_unified WHERE cpf='52998224725') @> jsonb_build_array(a_phone,b_phone)) THEN RAISE EXCEPTION 'Two phones absent'; END IF;
 RAISE NOTICE 'PASS: typed and confirmed WhatsApp both find one lifetime registration without CRM merge';
 INSERT INTO orders(id,event_id,customer_id) VALUES(o,new_event,c);
 PERFORM set_config('test.uid','11111111-1111-4111-8111-111111111111',true); PERFORM set_config('test.role','authenticated',true);
 IF live_registration_gate(new_event,c,o)->>'blocked'<>'false' OR live_registration_reuse_status(new_event,c,o)->>'available'<>'true' THEN RAISE EXCEPTION 'Lifetime gate/button unavailable'; END IF;
 PERFORM live_registration_reuse_for_order(o);
 IF NOT EXISTS(SELECT 1 FROM customer_registrations WHERE order_id=o AND whatsapp=b_phone) OR NOT EXISTS(SELECT 1 FROM live_registration_reuses WHERE order_id=o AND access_id=src AND criterion='lifetime_b' AND mode='button' AND created_by=auth.uid()) OR NOT EXISTS(SELECT 1 FROM notify_calls WHERE order_id=o) THEN RAISE EXCEPTION 'Button reuse incomplete'; END IF;
 PERFORM set_config('test.role','service_role',true);
 queued:=live_registration_lifetime_cart_enqueue(o,src,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',jsonb_build_object('text','um link','order_ids',jsonb_build_array(o)));
 again:=live_registration_lifetime_cart_enqueue(o,src,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',jsonb_build_object('text','repetido','order_ids',jsonb_build_array(o)));
 IF NOT queued OR again OR (SELECT count(*) FROM selfservice_message_queue WHERE order_id=o)<>1 THEN RAISE EXCEPTION 'Lifetime queue idempotency failed'; END IF;
 RAISE NOTICE 'PASS: previous-live button reuses, records audit and enqueues one link through existing queue';
 INSERT INTO live_followup_jobs VALUES(gen_random_uuid(),'A',x,NULL); INSERT INTO orders(id,event_id,customer_id) VALUES(x,new_event,c);
 IF (SELECT live_followup_job_context(id)#>>'{access,registered_at}' FROM live_followup_jobs WHERE order_id=x) IS NULL THEN RAISE EXCEPTION 'Incomplete reminder not suppressed'; END IF;
 RAISE NOTICE 'PASS: incomplete-registration reminder is stopped for lifetime registration';
 -- Read-back projection is private and reports whether the exact order needs a copy.
 PERFORM set_config('test.role','authenticated',true);
 IF live_registration_lifetime_ficha(c,x)->>'needs_copy'<>'true' OR live_registration_lifetime_ficha(c,o)->>'needs_copy'<>'false' THEN RAISE EXCEPTION 'Ficha copy projection is wrong'; END IF;
 -- A new valid address on another proven phone wins over an incomplete newer access.
 PERFORM set_config('test.role','service_role',true);
 INSERT INTO live_selfservice_accesses(event_id,entered_phone,phone_key,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(new_event,a_phone,event_phone_key(a_phone),b_phone,event_phone_key(b_phone),now()-interval '10 minutes',now()-interval '10 minutes',jsonb_build_object('registration_details',d||'{"address":"Rua Nova"}'));
 INSERT INTO live_selfservice_accesses(event_id,entered_phone,phone_key,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(new_event,a_phone,event_phone_key(a_phone),b_phone,event_phone_key(b_phone),now(),now(),jsonb_build_object('registration_details',d-'email'));
 IF live_registration_lifetime_source(a_phone)#>>'{details,address}'<>'Rua Nova' THEN RAISE EXCEPTION 'Latest complete address not chosen'; END IF;
 -- Missing full phone may reuse by the exact customer, never by suffix or handle.
 UPDATE live_selfservice_accesses SET order_ids=ARRAY[o] WHERE id=src;
 UPDATE customers SET whatsapp=NULL WHERE id=c;
 IF live_registration_lifetime_order_source(c,x)->>'criterion'<>'a' THEN RAISE EXCEPTION 'Exact customer proof lost'; END IF;
 UPDATE customers SET whatsapp=b_phone WHERE id=c;
 -- The public/browser roles cannot read the full private lifetime source.
 IF has_function_privilege('anon','public.live_registration_lifetime_source(text)','EXECUTE') OR has_function_privilege('authenticated','public.live_registration_lifetime_source(text)','EXECUTE') THEN RAISE EXCEPTION 'Private source exposed'; END IF;
 RAISE NOTICE 'PASS: latest complete address, exact customer identity and private permissions';
 INSERT INTO customer_registrations(order_id,cpf,whatsapp) VALUES(x,'11144477735',b_phone);
 PERFORM set_config('test.role','authenticated',true);
 IF live_registration_reuse_status(new_event,c,x)->>'conflict'<>'true' THEN RAISE EXCEPTION 'Different CPF accepted'; END IF;
 IF live_registration_lifetime_source('5533999980001')->>'available'='true' OR live_registration_reuse_status(new_event,bad,NULL)->>'available'='true' THEN RAISE EXCEPTION 'Suffix/name identity accepted'; END IF;
 PERFORM set_config('test.role','service_role',true);
 INSERT INTO live_selfservice_accesses(event_id,entered_phone,phone_key,confirmed_phone,confirmed_phone_key,whatsapp_confirmed_at,registered_at,metadata) VALUES(gen_random_uuid(),b_phone,event_phone_key(b_phone),b_phone,event_phone_key(b_phone),now(),now(),jsonb_build_object('registration_details',d||'{"cpf":"11144477735"}'));
 r:=live_registration_lifetime_source(b_phone);
 IF r->>'available'='true' OR r->>'conflict'<>'true' THEN RAISE EXCEPTION 'Conflicting CPFs reused'; END IF;
 RAISE NOTICE 'PASS: different CPF, suffix-only phone and different customer fail closed';
END $$;
