\set ON_ERROR_STOP on
-- Run only with runLiveShownReappear.sh: synthetic, socket-only local cluster.
BEGIN;
\ir fixtures/liveShownReappear.sql
\ir ../../drizzle/migrations/0519_overlay_shown_products_allow_erp.sql
CREATE OR REPLACE VIEW public.v_product_color_codes AS
SELECT code, 'Synthetic product'::text AS product_name, 'Test'::text AS color,
       359.99::numeric AS sale_price, linked AS shopify_ok
FROM (VALUES ('ERP-CURRENT',false),('ERP-PREVIOUS',false),('SHOPIFY',true),
             ('STOPPED',false),('BEFORE-LIVE',false),('EXPIRED',false)) AS p(code,linked);
DO $$
DECLARE
  event_id uuid := gen_random_uuid();
  token uuid := gen_random_uuid();
  fixed uuid := gen_random_uuid();
  result jsonb;
BEGIN
  INSERT INTO events(id,overlay_token,live_broadcast_started_at)
  VALUES(event_id,token,now()-interval '30 minutes');
  INSERT INTO live_overlay_templates(fixed_token) VALUES(fixed);
  INSERT INTO live_code_settings VALUES(event_id,10,true);
  INSERT INTO live_presenter_products VALUES(event_id,'ERP-CURRENT',150,true,6);
  INSERT INTO live_shown_products(event_id,code,shown_at,source,is_current,stopped_at) VALUES
    (event_id,'ERP-CURRENT',now(),'manual',true,null),
    (event_id,'ERP-PREVIOUS',now()-interval '1 minute','manual',false,null),
    (event_id,'SHOPIFY',now()-interval '2 minutes','comment',false,null),
    (event_id,'STOPPED',now(),'manual',false,now()),
    (event_id,'BEFORE-LIVE',now()-interval '40 minutes','manual',false,null),
    (event_id,'EXPIRED',now()-interval '20 minutes','manual',false,null);
  result := overlay_shown_products(token);
  IF result #>> '{current,code}' IS DISTINCT FROM 'ERP-CURRENT' THEN
    RAISE EXCEPTION 'ERP without Shopify must appear as current: %',result;
  END IF;
  IF (result #>> '{current,offer_price}')::numeric <> 150
     OR (result #>> '{current,sale_price}')::numeric <> 359.99
     OR result #>> '{current,free_shipping}' <> 'true'
     OR result #>> '{current,interest_free_installments}' <> '6' THEN
    RAISE EXCEPTION 'Keep price, offer, shipping and installments: %',result;
  END IF;
  IF jsonb_array_length(result->'previous') <> 2
     OR result #>> '{previous,0,code}' IS DISTINCT FROM 'ERP-PREVIOUS'
     OR result #>> '{previous,1,code}' IS DISTINCT FROM 'SHOPIFY' THEN
    RAISE EXCEPTION 'Previous includes ERP and Shopify, excludes stopped/old/expired: %',result;
  END IF;
  IF overlay_shown_products(fixed) IS DISTINCT FROM result THEN
    RAISE EXCEPTION 'Fixed token must return the same newest live';
  END IF;
  IF overlay_shown_products(gen_random_uuid())->>'error' IS DISTINCT FROM 'invalid_token' THEN
    RAISE EXCEPTION 'Invalid token must not expose products';
  END IF;
  UPDATE live_shown_products SET stopped_at=now() WHERE code='ERP-CURRENT';
  IF overlay_shown_products(token)->'current' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'Stopped current must remain hidden';
  END IF;
  RAISE NOTICE 'PASS: ERP current/previous, Shopify, offers, stop, time windows and both token paths';
END $$;
ROLLBACK;