\set ON_ERROR_STOP on
-- Sorteio "leads da live": só o WhatsApp da primeira etapa não é cadastro.
BEGIN;
CREATE TABLE event_raffles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,audience text,max_registration_minutes int,max_payment_minutes int,prize_requires_paid boolean,min_purchase_value numeric);
CREATE TABLE event_raffle_winners(id uuid DEFAULT gen_random_uuid(),raffle_id uuid,phone text,voided_at timestamptz);
CREATE TABLE orders(id uuid,event_id uuid,customer_id uuid,created_at timestamptz,stage text,is_paid boolean,paid_externally boolean,products jsonb,registered_at timestamptz,paid_at timestamptz);
CREATE TABLE customers(id uuid,whatsapp text,instagram_handle text);
CREATE TABLE event_leads(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,instagram text,name text,source text,event_id uuid,disqualified boolean,created_at timestamptz DEFAULT now());
CREATE TABLE live_selfservice_accesses(id uuid DEFAULT gen_random_uuid(),event_id uuid,phone_key text,confirmed_phone_key text,lead_id uuid,instagram text,registered_at timestamptz);
CREATE FUNCTION raffle_norm_phone(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT nullif(regexp_replace(coalesce(p,''),'\D','','g'),'') $$;
\ir eventRaffleLeadRegistration.migration.sql
DO $$ DECLARE ev uuid:=gen_random_uuid(); r uuid; l uuid; x record; BEGIN
 INSERT INTO event_raffles(event_id,audience) VALUES(ev,'live_leads') RETURNING id INTO r;
 -- 1) só digitou o WhatsApp
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270001','Lead WhatsApp','live_whatsapp_link',ev) RETURNING id INTO l;
 INSERT INTO live_selfservice_accesses(event_id,phone_key,lead_id) VALUES(ev,'8694270001',l);
 -- 2) cadastro concluído, nome genérico, @ só no cadastro
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270002','Lead WhatsApp','live_whatsapp_link',ev) RETURNING id INTO l;
 INSERT INTO live_selfservice_accesses(event_id,phone_key,lead_id,instagram,registered_at) VALUES(ev,'8694270002',l,'ana_live',now());
 -- 3) cadastro concluído sem @ nem nome
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270003','Lead WhatsApp','live_whatsapp_link',ev);
 INSERT INTO live_selfservice_accesses(event_id,phone_key,registered_at) VALUES(ev,'8694270003',now());
 -- 4) lead de página de captura, sem cadastro de live: segue concorrendo
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270004','Maria Página','landing_page',ev);
 -- 5) nome genérico sem nenhum acesso
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270005','Lead WhatsApp','outro',ev);
 -- 6) cadastro concluído por outro número confirmado vinculado ao lead
 INSERT INTO event_leads(phone,name,source,event_id) VALUES('5586994270006','Bia Real','live_whatsapp_link',ev) RETURNING id INTO l;
 INSERT INTO live_selfservice_accesses(event_id,phone_key,confirmed_phone_key,lead_id,registered_at) VALUES(ev,'8600000000','8611111111',l,now());
 FOR x IN SELECT right(phone,1) n,display_name,eligible,reason FROM _event_raffle_base_pool(r) LOOP
  IF x.n IN ('1','5') AND (x.eligible OR x.reason<>'cadastro não concluído') THEN RAISE EXCEPTION 'incompleto concorre: %',x; END IF;
  IF x.n IN ('2','3','4','6') AND NOT x.eligible THEN RAISE EXCEPTION 'completo fora: %',x; END IF;
  IF x.display_name='Lead WhatsApp' AND x.eligible THEN RAISE EXCEPTION 'nome genérico elegível: %',x; END IF;
  IF x.n='2' AND x.display_name<>'ana_live' THEN RAISE EXCEPTION 'nome 2: %',x; END IF;
  IF x.n='3' AND x.display_name<>'Cliente final 0003' THEN RAISE EXCEPTION 'nome 3: %',x; END IF;
 END LOOP;
 IF (SELECT count(*) FROM _event_raffle_base_pool(r))<>6 THEN RAISE EXCEPTION 'total'; END IF;
 IF (SELECT count(*) FROM _event_raffle_base_pool(r) WHERE eligible)<>4 THEN RAISE EXCEPTION 'elegíveis'; END IF;
END $$;
ROLLBACK;
\echo OK eventRaffleLeadRegistration
