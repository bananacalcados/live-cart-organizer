-- Socket-only isolated regression: never production.
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role',true),''),'authenticated') $$;
CREATE TABLE public.user_roles(user_id uuid,role text);
CREATE TABLE public.profiles(user_id uuid,display_name text);
CREATE FUNCTION public.is_team_member(p uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=p) $$;
CREATE FUNCTION public.has_role(p uuid,r text) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=p AND role=r) $$;
CREATE TABLE public.customer_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_id uuid,full_name text,cpf text,email text,whatsapp text,cep text,address text,address_number text,complement text,neighborhood text,city text,state text,shopify_draft_order_id text,shopify_draft_order_name text,status text,created_at timestamp with time zone,updated_at timestamp with time zone,customer_id uuid,fbp text,fbc text,client_user_agent text,client_ip text,event_source_url text,selfservice_advertising_consent_id uuid,selfservice_advertising_snapshot jsonb);
CREATE TABLE public.customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),instagram_handle text,whatsapp text,is_banned boolean,ban_reason text,created_at timestamp with time zone,updated_at timestamp with time zone,tags text[],live_cancellation_count integer,full_name text,phone_last4 text,phone_last4_updated_at timestamp with time zone);
CREATE TABLE public.customers_unified(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),customer_code text,tenant_id uuid,name text,cpf text,email text,birth_date date,gender text,phone_e164 text,phone_suffix8 text,previous_phones text[],instagram_handle text,instagram_user_id text,cep text,address text,address_number text,complement text,neighborhood text,city text,state text,shoe_size text,preferred_style text,age_range text,has_children boolean,children_age_range text,total_orders integer,total_spent numeric,avg_ticket numeric,total_items integer,first_purchase_at timestamp with time zone,last_purchase_at timestamp with time zone,rfm_segment text,rfm_r integer,rfm_f integer,rfm_m integer,rfm_total integer,region_type text,ddd text,tags text[],is_banned boolean,ban_reason text,live_cancellation_count integer,source_origins jsonb,metadata jsonb,created_at timestamp with time zone,updated_at timestamp with time zone,last_seen_at timestamp with time zone,cashback_balance numeric,cashback_expires_at timestamp with time zone,loyalty_points integer,loyalty_lifetime_points integer,legacy_orders integer,legacy_spent numeric,legacy_first_purchase_at timestamp with time zone,legacy_last_purchase_at timestamp with time zone,merged_into_id uuid,is_archived boolean,opt_out_mass_dispatch boolean,purchased_brands text[],purchased_categories text[],purchased_sizes text[],purchased_stores text[],payment_methods text[],lead_temperature text,temperature_updated_at timestamp with time zone,last_engagement_at timestamp with time zone,last_engagement_type text,dispatch_total_count integer,dispatch_reacted_count integer,dispatch_ignored_count integer,classificacao_disparo text,classificacao_disparo_updated_at timestamp with time zone,dispatch_consecutive_ignored integer,purchased_channels text[]);
CREATE TABLE public.live_selfservice_accesses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,entered_phone text,phone_key text,instagram text,order_ids uuid[],lead_id uuid,viewed_product_at timestamp with time zone,registered_at timestamp with time zone,paid_at timestamp with time zone,user_agent text,created_at timestamp with time zone,updated_at timestamp with time zone,confirm_code text,whatsapp_confirmed_at timestamp with time zone,confirmed_phone text,confirmed_phone_key text,confirmed_number_id uuid,confirm_message_id uuid,metadata jsonb,form_draft jsonb,advertising_consent_id uuid,advertising_snapshot jsonb,advertising_signals jsonb,live_followup_phone_at timestamp with time zone);
CREATE TABLE public.live_viewers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),session_id uuid,name text,phone text,joined_at timestamp with time zone,last_seen_at timestamp with time zone,is_online boolean,cart_value numeric,messages_count integer,is_banned boolean,ban_reason text,cart_items jsonb,checkout_completed boolean,checkout_completed_at timestamp with time zone,checkout_url text,payment_platform text,payment_method text);
CREATE TABLE public.orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_id uuid,customer_id uuid,cart_link text,checkout_token text,notes text,stage text,products jsonb,has_unread_messages boolean,last_customer_message_at timestamp with time zone,last_sent_message_at timestamp with time zone,is_paid boolean DEFAULT false,paid_at timestamp with time zone,created_at timestamp with time zone,updated_at timestamp with time zone,discount_type text,discount_value numeric,free_shipping boolean,has_gift boolean,coupon_code text,paid_externally boolean DEFAULT false,checkout_started_at timestamp with time zone,eligible_for_prize boolean,pos_sale_id uuid,pagarme_order_id text,vindi_transaction_id text,appmax_order_id text,mercadopago_payment_id text,shipping_cost numeric,custom_shipping_cost numeric,pickup_store_id uuid,is_pickup boolean,is_delivery boolean,ai_paused boolean,ai_paused_at timestamp with time zone,shopify_order_name text,delivery_method text,stage_atendimento text,mp_account_id uuid,max_installments_override smallint,meta_capi_purchase_sent_at timestamp with time zone,shopify_order_id text,customer_unified_id uuid,payment_method_label text,installments integer,shipping_info jsonb,merged_into_order_id uuid,merged_at timestamp with time zone,merged_by uuid,payment_confirmed_source text,gift_description text,payment_on_delivery boolean,expected_payment_method text,release_to_expedition boolean,customer_confirmed_at timestamp with time zone,payment_window_expires_at timestamp with time zone,confirmed_items_signature text,pos_routing_claimed_at timestamp with time zone,pickup_date date,pickup_pay_at_store boolean,paid_on_site boolean,is_sedex boolean,phone_last4 text,link_status text,shipping_type text,austpay_transaction_id text,cashback_id uuid,cashback_amount numeric,preselected_installments smallint,registered_at timestamp with time zone,selfservice_cart_sent_at timestamp with time zone,selfservice_cart_message_id text,selfservice_cashback_receipt jsonb,dispatch_id uuid,dispatch_recipient_id uuid,dispatch_clicked_at timestamp with time zone,attribution jsonb,origin text,payment_review_required boolean,gateway_amount numeric,gateway_snapshot jsonb,live_followup_first_item_at timestamp with time zone,live_followup_cart_sent_at timestamp with time zone,checkout_installment_config jsonb,voucher_id uuid,voucher_amount numeric);
CREATE TABLE public.pos_customers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,email text,whatsapp text,cpf text,address text,city text,state text,cep text,neighborhood text,address_number text,complement text,age_range text,preferred_style text,notes text,created_at timestamp with time zone,updated_at timestamp with time zone,shoe_size text,gender text,has_children boolean,children_age_range text,previous_whatsapp_numbers text[]);
CREATE TABLE public.pos_sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid,seller_id uuid,customer_id uuid,tiny_order_id text,tiny_invoice_id text,invoice_number text,invoice_pdf_url text,subtotal numeric,discount numeric,total numeric,payment_method text,payment_details jsonb,status text,cash_register_id uuid,notes text,created_at timestamp with time zone,updated_at timestamp with time zone,nfce_number text,nfce_key text,nfce_pdf_url text,tiny_order_number text,source_order_id uuid,sale_type text,payment_link text,payment_gateway text,stock_source_store_id uuid,payment_method_detail text,crediario_status text,crediario_due_date date,crediario_paid_at timestamp with time zone,crediario_paid_method text,crediario_paid_amount numeric,expedition_status text,tracking_code text,shipped_at timestamp with time zone,shipping_address jsonb,shipping_notes text,customer_name text,customer_phone text,checkout_step smallint,paid_at timestamp with time zone,pagarme_order_id text,vindi_transaction_id text,appmax_order_id text,mercadopago_payment_id text,mp_account_id uuid,revenue_attribution text,external_order_id text,external_source text,shipping_cost numeric,event_id uuid,crediario_gateway text,customer_email text,customer_cpf text,customer_city text,customer_state text,customer_cep text,customer_unified_id uuid,is_conditional boolean,conditional_status text,conditional_signed_at timestamp with time zone,status_cancelamento text,motivo_cancelamento text,tracking_carrier text,expedition_stage text,expedition_group_id uuid,shipping_carrier text,courier_name text,pickup_store_id uuid,expedition_finished_at timestamp with time zone,tracking_url text,delivery_days text,has_gift boolean,gift_description text,gift_added_at timestamp with time zone,gift_after_completion boolean,payment_on_delivery boolean,expected_payment_method text,delivery_payment_received_at timestamp with time zone,delivery_payment_method text,expedition_deleted_by uuid,expedition_deleted_at timestamp with time zone,expedition_deleted_by_email text,sale_released_at timestamp with time zone,utm_source text,utm_medium text,utm_campaign text,utm_content text,utm_term text,lp_click_id text,link_page_id uuid,link_page_item_id uuid,link_page_catalog_product_id uuid,attribution_source text,pickup_date date,is_store_pickup boolean,phone_suffix8 text,is_sedex boolean,sales_channel text,shipping_type text,expedition_waiting_products boolean,austpay_transaction_id text,payment_review_required boolean,gateway_amount numeric,gateway_snapshot jsonb,shipped_source text,voucher_id uuid,voucher_amount numeric,cashback_id uuid,cashback_amount numeric,expedition_stock_missing boolean,expedition_stock_missing_at timestamp with time zone,expedition_stock_missing_note text);
CREATE TABLE public.whatsapp_group_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),group_id text,instance_id text,phone text,jid text,status text,is_admin boolean,is_internal boolean,internal_kind text,customer_id uuid,display_name text,joined_at timestamp with time zone,left_at timestamp with time zone,last_event_at timestamp with time zone,created_at timestamp with time zone,updated_at timestamp with time zone,group_jid_base text);
CREATE TABLE public.whatsapp_groups(group_jid_base text,instance_id text,is_vip boolean,name text);
CREATE TABLE public.events(id uuid,name text);
CREATE TABLE public.pos_stores(id uuid,name text);
CREATE TABLE public.instagram_user_links(id uuid DEFAULT gen_random_uuid(),username text,ig_user_id text,previous_ig_user_ids text[]);
CREATE TABLE public.pos_sale_items(id uuid DEFAULT gen_random_uuid(),sale_id uuid,quantity numeric,unit_price numeric);
CREATE TABLE public.trocas_devolucoes(id uuid DEFAULT gen_random_uuid(),pedido_original_id uuid,pedido_novo_id uuid,diferenca_venda_id uuid,status text,tipo text,valor_reposicao numeric,valor_devolvido numeric);
CREATE TABLE public.payment_splits(id uuid DEFAULT gen_random_uuid(),order_id uuid,sale_id uuid);
CREATE TABLE public.point_payment_intents(id uuid DEFAULT gen_random_uuid(),sale_id uuid);
CREATE TABLE public.paypal_payments(id uuid DEFAULT gen_random_uuid(),order_id uuid);
CREATE TABLE public.pos_checkout_attempts(sale_id text,status text,customer_phone text);
CREATE TABLE public.internal_cashback(id uuid DEFAULT gen_random_uuid(),customer_phone text,is_used boolean DEFAULT false,used_sale_id uuid);
CREATE TABLE public.vouchers(id uuid DEFAULT gen_random_uuid(),saldo numeric,used_sale_id uuid,used_order_id uuid,used_exchange_id uuid);
CREATE FUNCTION public.orders_block_banned_customer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER old_ban_guard BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION public.orders_block_banned_customer();
CREATE FUNCTION public.pay_order_with_voucher(p_order_id uuid) RETURNS void LANGUAGE plpgsql AS $$ declare v_order public.orders%rowtype; begin select * into v_order from orders where id=p_order_id; if v_order.stage = 'cancelled' then raise exception 'cancelled'; end if; update orders set is_paid=true where id=p_order_id; end $$;
\ir ../../drizzle/migrations/0357_global_purchase_ban_identity.sql
\ir ../../drizzle/migrations/0358_global_purchase_ban_commercial_guards.sql
\ir ../../drizzle/migrations/0359_global_purchase_ban_inheritance_credit.sql
\ir ../../drizzle/migrations/0360_global_purchase_ban_preserve_postsale.sql
\ir ../../drizzle/migrations/0361_global_purchase_ban_identity_fix.sql
\ir ../../drizzle/migrations/0365_purchase_ban_open_work_page.sql
\ir ../../drizzle/migrations/0366_purchase_ban_marketing_batch.sql
-- ===== Chargeback Mercado Pago (Parte 1) =====
CREATE FUNCTION public.automation_phone_key(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT right(regexp_replace(coalesce(t,''),'\D','','g'),10) $$;
CREATE FUNCTION public.normalize_address_key(a text,b text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT coalesce(a,'')||'|'||coalesce(b,'') $$;
CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at:=now(); RETURN NEW; END $$;
CREATE TABLE public.chargebacks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),source text NOT NULL,source_order_id text,source_order_name text,customer_name text NOT NULL,customer_email text,customer_phone text,customer_cpf text,address_cep text,address_number text,address_street text,address_neighborhood text,address_city text,address_state text,address_complement text,address_key text,amount numeric,chargeback_date date,reason text,status text NOT NULL DEFAULT 'open',contact_notes text,created_by uuid,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),pos_sale_id uuid,order_id uuid,customer_unified_id uuid,phone_key text,cpf_digits text,blocked boolean NOT NULL DEFAULT false,blocked_at timestamptz,blocked_by uuid,
  CONSTRAINT chargebacks_source_check CHECK (source = ANY (ARRAY['shopify','pos','expedition_beta','manual'])));
CREATE TABLE public.chargeback_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),chargeback_id uuid,action text NOT NULL,from_value text,to_value text,note text,customer_name_snapshot text,order_name_snapshot text,actor_id uuid,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.payment_splits ADD COLUMN gateway_tx_id text;
ALTER TABLE public.pos_checkout_attempts ADD COLUMN transaction_id text, ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE public.gateway_refunds(id uuid DEFAULT gen_random_uuid(),payment_id text,source text,source_id uuid);
\ir ../../drizzle/migrations/0455_mp_chargeback_parte1.sql
\ir ../../drizzle/migrations/0456_mp_chargeback_adota_manual.sql
\ir ../../drizzle/migrations/0457_chargeback_painel.sql
CREATE TRIGGER trg_chargebacks_normalize BEFORE INSERT OR UPDATE ON public.chargebacks FOR EACH ROW EXECUTE FUNCTION chargebacks_normalize();
CREATE TRIGGER trg_log_chargeback_event BEFORE INSERT OR DELETE OR UPDATE ON public.chargebacks FOR EACH ROW EXECUTE FUNCTION log_chargeback_event();
GRANT ALL ON public.chargebacks, public.chargeback_events TO authenticated;
SELECT set_config('request.jwt.claim.role','service_role',false);

-- Fixtures sintéticos
INSERT INTO customers_unified(id,name,cpf,phone_e164) VALUES('aaaaaaaa-0000-0000-0000-000000000001','Cliente Venda','11122233344','5533999990001');
INSERT INTO pos_sales(id,customer_unified_id,customer_name,customer_phone,customer_cpf,mercadopago_payment_id,status,total) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Cliente Venda','5533999990001','11122233344','9001','completed',200);
INSERT INTO orders(id,mercadopago_payment_id,stage) VALUES('cccccccc-0000-0000-0000-000000000002','9002','paid');
INSERT INTO customer_registrations(order_id,full_name,cpf,email,whatsapp,cep,address,address_number,city,state) VALUES
 ('cccccccc-0000-0000-0000-000000000002','Cliente Pedido','55566677788','pedido@example.com','5533999990002','35000000','Rua A','10','GV','MG');
INSERT INTO pos_sales(id,source_order_id,customer_name,customer_phone,status,total) VALUES('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002','Cliente Pedido','5533999990002','completed',150);
INSERT INTO pos_sales(id,customer_name,customer_phone,status,total) VALUES('bbbbbbbb-0000-0000-0000-000000000003','Cliente Split','5533999990003','completed',90);
INSERT INTO payment_splits(id,sale_id,gateway_tx_id) VALUES('dddddddd-0000-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000003','9003');
INSERT INTO pos_sales(id,customer_name,customer_phone,status,total) VALUES('bbbbbbbb-0000-0000-0000-000000000004','Cliente Tentativa','5533999990004','completed',80);
INSERT INTO pos_checkout_attempts(sale_id,status,transaction_id) VALUES('bbbbbbbb-0000-0000-0000-000000000004','success','9004');
INSERT INTO pos_sales(id,customer_name,customer_phone,status,total) VALUES('bbbbbbbb-0000-0000-0000-000000000005','Cliente Estorno','5533999990005','completed',70);
INSERT INTO gateway_refunds(payment_id,source,source_id) VALUES('9005','pos_sale','bbbbbbbb-0000-0000-0000-000000000005');
INSERT INTO orders(id,stage) VALUES('cccccccc-0000-0000-0000-000000000006','paid');
INSERT INTO customer_registrations(order_id,full_name,whatsapp) VALUES('cccccccc-0000-0000-0000-000000000006','Cliente Ref','5533999990006');

DO $$
DECLARE r jsonb; r2 jsonb; n int; c record;
BEGIN
  -- 1) venda pelo id do pagamento: casa, grava e bloqueia
  r := mp_chargeback_register('{"case_id":"233000061680860001","payment_id":"9001","amount":200,"date":"2026-12-10T10:00:00-03:00","mp_status":"in_process","documentation_status":"pending","documentation_deadline":"2026-12-20T23:59:59-03:00","coverage_eligible":true,"coverage_applied":null,"mp_reason":"unauthorized","payload":{"chargeback":{"id":"233000061680860001"}}}');
  ASSERT r->>'match_status'='matched' AND r->>'matched_via'='pos_sales' AND (r->>'banned')::boolean, 'venda: '||r;
  SELECT * INTO c FROM chargebacks WHERE id=(r->>'id')::uuid;
  ASSERT c.blocked AND c.auto_ban_id IS NOT NULL AND c.pos_sale_id='bbbbbbbb-0000-0000-0000-000000000001' AND c.customer_unified_id='aaaaaaaa-0000-0000-0000-000000000001' AND c.customer_cpf='11122233344' AND c.source='mercadopago' AND c.chargeback_date='2026-12-10', 'linha venda';
  ASSERT (SELECT reason_category='chargeback' AND origin='chargeback_auto' AND banned_by_name='Sistema' AND reason LIKE 'Chargeback automático Mercado Pago — caso 233000061680860001, pagamento 9001, R$ 200,00' FROM customer_purchase_bans WHERE id=c.auto_ban_id), 'ban';
  ASSERT purchase_ban_blocked('{}'::jsonb,NULL,'bbbbbbbb-0000-0000-0000-000000000001'), 'cliente bloqueado';
  ASSERT (SELECT count(*)=1 FROM chargeback_events WHERE chargeback_id=c.id AND action='created' AND note='Mercado Pago'), 'evento created';
  -- 2) notificação repetida: nada muda
  SELECT count(*) INTO n FROM chargeback_events;
  r2 := mp_chargeback_register('{"case_id":"233000061680860001","payment_id":"9001","amount":200,"mp_status":"in_process","documentation_status":"pending","documentation_deadline":"2026-12-20T23:59:59-03:00","coverage_eligible":true,"coverage_applied":null,"mp_reason":"unauthorized"}');
  ASSERT r2->>'id'=r->>'id' AND NOT (r2->>'created')::boolean AND NOT (r2->>'changed')::boolean AND NOT (r2->>'banned')::boolean, 'repetida: '||r2;
  ASSERT (SELECT count(*) FROM chargeback_events)=n AND (SELECT count(*) FROM chargebacks)=1 AND (SELECT updated_at=c.updated_at FROM chargebacks WHERE id=c.id), 'repetida não regrava';
  -- 3) status mudou: atualiza e registra evento, sem novo bloqueio
  r2 := mp_chargeback_register('{"case_id":"233000061680860001","payment_id":"9001","mp_status":"settled","documentation_status":"review_pending","coverage_applied":false}');
  ASSERT (r2->>'changed')::boolean AND (SELECT mp_status='settled' AND coverage_applied=false AND documentation_deadline IS NOT NULL FROM chargebacks WHERE id=c.id), 'status mudou';
  ASSERT (SELECT count(*)=1 FROM chargeback_events WHERE chargeback_id=c.id AND action='status_changed' AND note='Mercado Pago' AND from_value='in_process / pending' AND to_value='settled / review_pending'), 'evento status';
  ASSERT (SELECT count(*)=1 FROM customer_purchase_bans), 'um ban só';
  -- 4) pedido pelo id do pagamento: usa a ficha e o vínculo com a venda
  r := mp_chargeback_register('{"payment_id":"9002","amount":150,"mp_status":"charged_back"}');
  SELECT * INTO c FROM chargebacks WHERE id=(r->>'id')::uuid;
  ASSERT r->>'matched_via'='orders' AND c.order_id='cccccccc-0000-0000-0000-000000000002' AND c.pos_sale_id='bbbbbbbb-0000-0000-0000-000000000002' AND c.customer_name='Cliente Pedido' AND c.customer_email='pedido@example.com' AND c.address_cep='35000000' AND c.mp_case_id IS NULL AND c.blocked, 'pedido: '||r;
  -- 4b) depois chega o caso do mesmo pagamento: completa a mesma linha
  r2 := mp_chargeback_register('{"case_id":"777","payment_id":"9002","mp_status":"charged_back"}');
  ASSERT r2->>'id'=r->>'id' AND (SELECT mp_case_id='777' FROM chargebacks WHERE id=c.id) AND NOT (r2->>'banned')::boolean, 'caso completa a linha';
  -- 5) parte de pagamento dividido, tentativa de checkout, estorno e external_reference
  ASSERT mp_chargeback_register('{"payment_id":"9003"}')->>'matched_via'='payment_splits', 'split';
  ASSERT mp_chargeback_register('{"payment_id":"9004"}')->>'matched_via'='pos_checkout_attempts', 'tentativa';
  ASSERT mp_chargeback_register('{"payment_id":"9005"}')->>'matched_via'='gateway_refunds', 'estorno';
  ASSERT mp_chargeback_register('{"payment_id":"9006","external_reference":"cccccccc-0000-0000-0000-000000000006"}')->>'matched_via'='external_reference', 'ref pedido';
  ASSERT mp_chargeback_register('{"payment_id":"9007","external_reference":"split:dddddddd-0000-0000-0000-000000000003"}')->>'matched_via'='external_reference', 'ref split';
  -- 6) sem venda: grava com dados do pagador e NÃO bloqueia
  SELECT count(*) INTO n FROM customer_purchase_bans;
  r := mp_chargeback_register('{"case_id":"888","payment_id":"9999","amount":50,"external_reference":"boleto:dddddddd-0000-0000-0000-000000000009","payer":{"name":"Titular Cartão","email":"x@example.com","cpf":"99988877766","phone":"33988887777"}}');
  SELECT * INTO c FROM chargebacks WHERE id=(r->>'id')::uuid;
  ASSERT r->>'match_status'='unmatched' AND NOT (r->>'banned')::boolean AND NOT c.blocked AND c.auto_ban_id IS NULL AND c.customer_name='Titular Cartão' AND c.customer_cpf='99988877766' AND c.order_id IS NULL AND c.pos_sale_id IS NULL, 'sem vínculo: '||r;
  ASSERT (SELECT count(*) FROM customer_purchase_bans)=n AND NOT purchase_ban_blocked('{"cpf":"99988877766"}'::jsonb), 'sem vínculo não bane';
  -- 6b) a venda aparece depois: casa e bloqueia na próxima sincronização
  INSERT INTO pos_sales(id,customer_name,customer_phone,mercadopago_payment_id,status,total) VALUES('bbbbbbbb-0000-0000-0000-000000000009','Cliente Tardio','5533999990009','9999','completed',50);
  r2 := mp_chargeback_register('{"case_id":"888","payment_id":"9999"}');
  ASSERT r2->>'id'=r->>'id' AND r2->>'match_status'='matched' AND (r2->>'banned')::boolean AND (SELECT customer_name='Cliente Tardio' AND blocked FROM chargebacks WHERE id=c.id), 'casou depois: '||r2;
  -- 7) desbloqueio manual não é refeito por nova notificação
  UPDATE chargebacks SET blocked=false WHERE id=c.id;
  r2 := mp_chargeback_register('{"case_id":"888","payment_id":"9999","mp_status":"reimbursed"}');
  ASSERT NOT (r2->>'banned')::boolean AND (SELECT NOT blocked FROM chargebacks WHERE id=c.id), 'não rebloqueia';
END $$;

-- 7b) chargeback já lançado à mão para a venda: completa a mesma linha, não duplica nem mexe no bloqueio
INSERT INTO pos_sales(id,customer_name,customer_phone,mercadopago_payment_id,status,total) VALUES
 ('bbbbbbbb-0000-0000-0000-0000000000a1','Cliente Manual','5533999990021','9101','completed',300),
 ('bbbbbbbb-0000-0000-0000-0000000000a2','Cliente Livre','5533999990022','9102','completed',310);
INSERT INTO chargebacks(source,customer_name,customer_phone,amount,pos_sale_id,blocked) VALUES
 ('pos','Nome Digitado','5533999990021',300,'bbbbbbbb-0000-0000-0000-0000000000a1',true),
 ('pos','Sem Bloqueio','5533999990022',310,'bbbbbbbb-0000-0000-0000-0000000000a2',false);
DO $$ DECLARE r jsonb; r2 jsonb; n int; c chargebacks%ROWTYPE; BEGIN
  SELECT count(*) INTO n FROM customer_purchase_bans;
  r := mp_chargeback_register('{"case_id":"901","payment_id":"9101","amount":300,"mp_status":"charged_back"}');
  SELECT * INTO c FROM chargebacks WHERE id=(r->>'id')::uuid;
  ASSERT (r->>'adopted_manual')::boolean AND NOT (r->>'created')::boolean AND NOT (r->>'banned')::boolean, 'adota manual: '||r;
  ASSERT c.source='pos' AND c.customer_name='Nome Digitado' AND c.mp_payment_id='9101' AND c.mp_case_id='901' AND c.match_status='matched' AND c.blocked AND c.auto_ban_id IS NULL, 'linha manual completada';
  ASSERT (SELECT count(*) FROM chargebacks WHERE pos_sale_id='bbbbbbbb-0000-0000-0000-0000000000a1')=1, 'uma linha só por venda';
  r2 := mp_chargeback_register('{"case_id":"901","payment_id":"9101","mp_status":"reimbursed"}');
  ASSERT r2->>'id'=r->>'id' AND (SELECT count(*) FROM chargebacks WHERE pos_sale_id='bbbbbbbb-0000-0000-0000-0000000000a1')=1, 'repetição segue na mesma linha';
  r := mp_chargeback_register('{"payment_id":"9102","amount":310}');
  ASSERT (r->>'adopted_manual')::boolean AND NOT (r->>'banned')::boolean AND (SELECT NOT blocked AND auto_ban_id IS NULL FROM chargebacks WHERE id=(r->>'id')::uuid), 'manual sem bloqueio continua sem bloqueio';
  ASSERT (SELECT count(*) FROM customer_purchase_bans)=n, 'adoção não cria bloqueio';
END $$;

-- 7c) tela: situação, vínculo manual (bloqueia pela mesma regra) e união de duplicados sem perder histórico
INSERT INTO pos_sales(id,customer_name,customer_phone,customer_cpf,status,total) VALUES
 ('bbbbbbbb-0000-0000-0000-0000000000b1','Cliente Vinculada','5533999990031','12312312312','completed',120),
 ('bbbbbbbb-0000-0000-0000-0000000000b2','Cliente Dupla','5533999990032','32132132132','completed',130);
INSERT INTO chargebacks(source,customer_name,customer_cpf,amount,chargeback_date,pos_sale_id,blocked) VALUES
 ('pos','Dupla Manual','32132132132',130,current_date,'bbbbbbbb-0000-0000-0000-0000000000b2',true);
DO $$ DECLARE r jsonb; a uuid; b uuid; n int; c chargebacks%ROWTYPE; BEGIN
  -- situação
  r := mp_chargeback_register('{"payment_id":"9201","amount":120,"mp_status":"in_process","payer":{"name":"Titular","cpf":"12312312312"}}');
  a := (r->>'id')::uuid;
  ASSERT (SELECT situation='acao' AND match_status='unmatched' AND NOT blocked FROM chargebacks WHERE id=a), 'em andamento = precisa de ação';
  PERFORM mp_chargeback_register('{"case_id":"9201001","payment_id":"9201","mp_status":"in_process","documentation_status":"pending"}');
  ASSERT (SELECT situation='acao' FROM chargebacks WHERE id=a), 'documentação pendente = ação';
  PERFORM mp_chargeback_register('{"case_id":"9201001","payment_id":"9201","documentation_status":"review_pending"}');
  ASSERT (SELECT situation='enviada' FROM chargebacks WHERE id=a), 'em análise';
  PERFORM mp_chargeback_register('{"case_id":"9201001","payment_id":"9201","documentation_status":"valid","coverage_applied":true}');
  ASSERT (SELECT situation='ganho' FROM chargebacks WHERE id=a), 'ganho';
  PERFORM mp_chargeback_register('{"case_id":"9201001","payment_id":"9201","documentation_status":"invalid","coverage_applied":false,"mp_status":"settled"}');
  ASSERT (SELECT situation='perdido' FROM chargebacks WHERE id=a), 'perdido';
  ASSERT (SELECT situation='manual' FROM chargebacks WHERE customer_name='Dupla Manual'), 'lançamento à mão';
  -- vínculo manual: preenche os dados da venda e bloqueia pela mesma função
  r := mp_chargeback_register('{"case_id":"9201001","payment_id":"9201","force_sale_id":"bbbbbbbb-0000-0000-0000-0000000000b1"}');
  SELECT * INTO c FROM chargebacks WHERE id=a;
  ASSERT r->>'matched_via'='manual_link' AND (r->>'banned')::boolean AND c.match_status='matched' AND c.blocked AND c.auto_ban_id IS NOT NULL
     AND c.pos_sale_id='bbbbbbbb-0000-0000-0000-0000000000b1' AND c.customer_name='Cliente Vinculada', 'vínculo manual: '||r;
  BEGIN PERFORM mp_chargeback_register('{"payment_id":"9202","force_sale_id":"bbbbbbbb-0000-0000-0000-0000000000ff"}'); RAISE EXCEPTION 'deveria recusar venda inexistente';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Venda não encontrada' THEN RAISE; END IF; END;
  -- união: registro do MP sem vínculo + lançamento à mão viram um só, com todo o histórico
  r := mp_chargeback_register('{"case_id":"9203001","payment_id":"9203","amount":130,"mp_status":"in_process","documentation_status":"pending","payer":{"name":"DUPLA M","cpf":"32132132132"}}');
  b := (r->>'id')::uuid;
  SELECT id INTO a FROM chargebacks WHERE customer_name='Dupla Manual';
  SELECT count(*) INTO n FROM chargeback_events WHERE chargeback_id IN (a,b);
  PERFORM chargeback_merge_into(a, b, NULL);
  SELECT * INTO c FROM chargebacks WHERE id=a;
  ASSERT NOT EXISTS(SELECT 1 FROM chargebacks WHERE id=b) AND c.mp_case_id='9203001' AND c.mp_payment_id='9203' AND c.match_status='matched'
     AND c.customer_name='Dupla Manual' AND c.blocked AND c.auto_ban_id IS NULL AND c.situation='acao', 'união mantém o lançamento e ganha os dados do MP';
  ASSERT (SELECT count(*) FROM chargeback_events WHERE chargeback_id=a) = n + 2 AND NOT EXISTS(SELECT 1 FROM chargeback_events WHERE chargeback_id=b), 'histórico preservado';
  BEGIN PERFORM chargeback_merge_into(a, (SELECT id FROM chargebacks WHERE mp_case_id='9201001'), NULL); RAISE EXCEPTION 'deveria recusar casos diferentes';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Os registros são de casos%' THEN RAISE; END IF; END;
END $$;

-- 8) equipe: registro manual continua, campos do Mercado Pago recusados; chamada direta recusada
SELECT set_config('request.jwt.claim.role','authenticated',false);
SET ROLE authenticated;
INSERT INTO chargebacks(source,customer_name,customer_phone,reason) VALUES('manual','Manual','33911112222','teste');
UPDATE chargebacks SET status='contacted', blocked=true WHERE customer_name='Manual';
DO $$ BEGIN
  BEGIN INSERT INTO chargebacks(source,customer_name,mp_case_id) VALUES('manual','X','1'); RAISE EXCEPTION 'deveria recusar insert';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE chargebacks SET mp_status='x' WHERE customer_name='Manual'; RAISE EXCEPTION 'deveria recusar update';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE chargebacks SET match_status='unmatched' WHERE mp_case_id='888'; RAISE EXCEPTION 'deveria recusar vínculo direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE chargebacks SET dispute_status='sent', dispute_sent_at=now() WHERE mp_case_id='888'; RAISE EXCEPTION 'deveria recusar contestação direta';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM chargeback_merge_into((SELECT id FROM chargebacks WHERE mp_case_id='888'), (SELECT id FROM chargebacks WHERE mp_case_id='901'), NULL); RAISE EXCEPTION 'deveria recusar união';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM mp_chargeback_register('{"payment_id":"1"}'); RAISE EXCEPTION 'deveria recusar rpc';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
UPDATE chargebacks SET contact_notes='ok' WHERE mp_case_id='888';
UPDATE chargebacks SET status='contacted', blocked=false WHERE mp_case_id='901';
RESET ROLE;
SELECT 'mp chargeback OK' AS resultado, count(*) AS linhas, count(*) FILTER (WHERE match_status='matched') AS casados FROM chargebacks WHERE source='mercadopago';
