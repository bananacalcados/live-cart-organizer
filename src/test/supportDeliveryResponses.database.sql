-- Banco descartável, sem conexão externa, triggers de envio ou clientes reais.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE TABLE pos_sales(id uuid PRIMARY KEY,source_order_id uuid,external_order_id text,tiny_order_number text,created_at timestamptz DEFAULT now(),sales_channel text DEFAULT 'site',shipped_at timestamptz);
CREATE TABLE shipment_simulations(id uuid DEFAULT gen_random_uuid(),sale_id uuid,order_reference text,created_at timestamptz DEFAULT now(),merged_into_id uuid,delivered_at timestamptz,delivered_source text,real_carrier text,real_tracking_code text,posted_at timestamptz);
CREATE TABLE support_settings(id boolean DEFAULT true,exchange_window_days int DEFAULT 7,return_window_days int DEFAULT 7,defect_window_days int DEFAULT 90,late_exchange_max_days int DEFAULT 14,late_exchange_fee numeric DEFAULT 30,auto_reply_mode text DEFAULT 'auto',auto_reply_instance_ids uuid[],central_public_enabled boolean DEFAULT true,auto_reply_min_delay_s int DEFAULT 20,auto_reply_max_delay_s int DEFAULT 60);
CREATE TABLE orders(id uuid,shopify_order_id text,shopify_order_name text);
CREATE TABLE expedition_orders(shopify_order_id text,shopify_order_number text,shopify_order_name text,freight_tracking_code text,created_at timestamptz);
CREATE TABLE product_defect_reports(sale_id uuid,status text);
CREATE TABLE exchange_late_fees(sale_id uuid,fee_sale_id uuid,created_at timestamptz);
ALTER TABLE pos_sales ADD status text;
CREATE TABLE support_auto_suggestions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,whatsapp_number_id uuid,channel text DEFAULT 'whatsapp',status text DEFAULT 'nova',mode_at_creation text DEFAULT 'auto',decision text DEFAULT 'conversa',suggested_text text,intent text DEFAULT 'rastreio',reason text DEFAULT 'ia_conversando',sale_id uuid,link_type text,link_groups jsonb,return_flow_continuation boolean DEFAULT false,auto_send_after timestamptz,sent_link_id uuid,agent_actions jsonb DEFAULT '[]',tracking_info jsonb);
CREATE TABLE support_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone text,whatsapp_number_id uuid,text text,requested_by text DEFAULT 'assistant_auto',status text DEFAULT 'pending',sent_at timestamptz,available_at timestamptz DEFAULT now(),claimed_at timestamptz,created_at timestamptz DEFAULT now(),error text,suggestion_id uuid,link_id uuid,idempotency_key text UNIQUE);
CREATE FUNCTION pickup_delivery_guard(pos_sales) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"pickup":false}'::jsonb$$;
CREATE FUNCTION _erp_fold(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT lower(translate(coalesce($1,''),'áàâãéêíóôõúç','aaaaeeiooouc'))$$;
\ir fixtures/supportDeliveryCoreBefore.sql
CREATE FUNCTION check_exchange_eligibility(text,text,date DEFAULT NULL,text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$SELECT _check_exchange_eligibility_core($1,$2,$3,$4)$$;
CREATE FUNCTION _support_hold_to_team(uuid,text) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN UPDATE support_auto_suggestions SET decision='fila',reason=$2 WHERE id=$1; RETURN jsonb_build_object('queued',false,'reason',$2); END$$;
CREATE FUNCTION central_context(text,text) RETURNS jsonb LANGUAGE plpgsql AS $$DECLARE trusted boolean; s record; e jsonb; BEGIN
SELECT coalesce(delivered_source IN ('carrier','retirada') AND delivered_at<=now(),false) INTO trusted FROM shipment_simulations WHERE sale_id=s.id AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;
RETURN '{}'::jsonb; END$$;
CREATE FUNCTION create_support_link(text,text,text,text) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('id',gen_random_uuid(),'token','falso')$$;
CREATE FUNCTION create_support_group_link(uuid[],text,text,text) RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('id',gen_random_uuid(),'token','falso')$$;
CREATE OR REPLACE FUNCTION public.support_suggestion_auto_enqueue(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE s public.support_auto_suggestions%ROWTYPE; st public.support_settings%ROWTYPE; l jsonb; v_text text; v_url text; v_link uuid; v_id uuid; v_last timestamptz; v_base timestamptz; v_delay integer; v_available timestamptz; g_i integer; g_ids uuid[]; v_active boolean; v_prev record;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO st FROM public.support_settings WHERE id=true;
  SELECT * INTO s FROM public.support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'nova' OR s.mode_at_creation<>'auto' OR st.auto_reply_mode<>'auto' OR NOT(s.whatsapp_number_id=ANY(st.auto_reply_instance_ids)) THEN RETURN jsonb_build_object('queued',false,'reason','modo_ou_status'); END IF;
  IF s.decision NOT IN ('enviar_link','conversa') OR length(trim(coalesce(s.suggested_text,'')))<1 THEN RETURN jsonb_build_object('queued',false,'reason','decisao_sem_envio'); END IF;
  IF s.decision='enviar_link' AND (NOT st.central_public_enabled OR s.sale_id IS NULL OR s.link_type NOT IN ('troca','devolucao')) THEN RETURN jsonb_build_object('queued',false,'reason','central_fechada_ou_sem_pedido'); END IF;
  v_active := s.return_flow_continuation
    OR EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending')
    OR EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '2 hours');
  IF v_active THEN
    IF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending' AND o.claimed_at IS NOT NULL) THEN
      RETURN public._support_hold_to_team(s.id,'envio_anterior_em_andamento');
    END IF;
    WITH cancelled AS (
      UPDATE public.support_outbox SET status='cancelled',error='Substituída pela resposta mais recente da cliente'
      WHERE requested_by='assistant_auto' AND phone=s.phone AND whatsapp_number_id=s.whatsapp_number_id AND status='pending' AND claimed_at IS NULL
      RETURNING suggestion_id
    )
    UPDATE public.support_auto_suggestions SET status='ignorada',reason='substituida_por_continuidade'
    WHERE id IN (SELECT suggestion_id FROM cancelled WHERE suggestion_id IS NOT NULL) AND status='nova';
  ELSIF EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '24 hours') THEN
    SELECT p.decision,p.link_type,p.sale_id,p.link_groups INTO v_prev
      FROM public.support_outbox o JOIN public.support_auto_suggestions p ON p.id=o.suggestion_id
     WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '24 hours'
     ORDER BY o.sent_at DESC LIMIT 1;
    IF s.decision='enviar_link' THEN
      IF v_prev.decision='enviar_link' AND v_prev.link_type=s.link_type
         AND v_prev.sale_id IS NOT DISTINCT FROM s.sale_id
         AND coalesce(v_prev.link_groups,'null'::jsonb)=coalesce(s.link_groups,'null'::jsonb) THEN
        RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo');
      END IF;
    ELSE
      RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo');
    END IF;
  END IF;
  IF s.decision<>'enviar_link' AND EXISTS(SELECT 1 FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '7 days' AND trim(o.text)=trim(s.suggested_text)) THEN
    RETURN public._support_hold_to_team(s.id,'resposta_repetida');
  END IF;
  v_text:=trim(s.suggested_text);
  IF s.decision='enviar_link' THEN
    IF s.link_groups IS NOT NULL AND jsonb_typeof(s.link_groups)='array' AND jsonb_array_length(s.link_groups) BETWEEN 1 AND 4 THEN
      FOR g_i IN 0..jsonb_array_length(s.link_groups)-1 LOOP
        SELECT array_agg(x::uuid) INTO g_ids FROM jsonb_array_elements_text(s.link_groups->g_i) x;
        IF coalesce(array_length(g_ids,1),0)=0 THEN RETURN jsonb_build_object('queued',false,'reason','texto_ou_link_invalido'); END IF;
        l:=CASE WHEN array_length(g_ids,1)>1 THEN public.create_support_group_link(g_ids,s.link_type,'ai',s.phone) ELSE public.create_support_link(g_ids[1]::text,s.link_type,'ai',s.phone) END;
        IF g_i=0 THEN v_link:=(l->>'id')::uuid; END IF;
        v_url:='https://checkout.bananacalcados.com.br/central/'||s.link_type||'/'||(l->>'token');
        v_text:=replace(v_text,'{{link'||(g_i+1)::text||'}}',v_url);
        IF g_i=0 THEN v_text:=replace(v_text,'{{link}}',v_url); END IF;
      END LOOP;
    ELSE
      l:=public.create_support_link(s.sale_id::text,s.link_type,'ai',s.phone);
      v_link:=(l->>'id')::uuid;
      v_url:='https://checkout.bananacalcados.com.br/central/'||s.link_type||'/'||(l->>'token');
      v_text:=replace(v_text,'{{link}}',v_url);
    END IF;
  END IF;
  IF v_text ~ '\{\{[^}]+\}\}' OR char_length(v_text)<1 OR char_length(v_text)>1000 THEN RETURN jsonb_build_object('queued',false,'reason','texto_ou_link_invalido'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('support_auto_instance:'||s.whatsapp_number_id::text,0));
  SELECT max(o.available_at) FILTER (WHERE o.status='pending'),max(o.sent_at) FILTER (WHERE o.status='sent') INTO v_last,v_base FROM public.support_outbox o WHERE o.whatsapp_number_id=s.whatsapp_number_id AND o.requested_by='assistant_auto' AND (o.status='pending' OR o.status='sent' AND o.sent_at>=now()-interval '24 hours');
  v_base:=greatest(now(),coalesce(v_last,v_base,now()));
  v_delay:=floor(random()*(greatest(5,least(coalesce(st.auto_reply_max_delay_s,60),300))-greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300))+1)+greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300)))::integer;
  v_available:=v_base+make_interval(secs=>v_delay);
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,available_at,suggestion_id,link_id)
  VALUES(s.phone,s.whatsapp_number_id,v_text,'assistant_auto','assistant-'||s.id::text,v_available,s.id,v_link)
  ON CONFLICT(idempotency_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('queued',false,'reason','ja_na_fila'); END IF;
  UPDATE public.support_auto_suggestions SET auto_send_after=v_available,sent_link_id=v_link WHERE id=s.id;
  RETURN jsonb_build_object('queued',true,'outbox_id',v_id,'available_at',v_available,'delay_s',v_delay);
END $function$;

CREATE OR REPLACE FUNCTION public.support_outbox_claim(p_limit integer DEFAULT 30)
RETURNS SETOF public.support_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_left integer; r public.support_outbox%ROWTYPE; n record; c record; v_auto boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT auto_reply_mode='auto' INTO v_auto FROM public.support_settings WHERE id=true;
  PERFORM pg_advisory_xact_lock(81726351);
  SELECT 30-count(*) INTO v_left FROM public.support_outbox WHERE status='sent' AND sent_at>=now()-interval '1 hour';
  IF v_left<=0 THEN RETURN; END IF;
  FOR r IN SELECT o.* FROM public.support_outbox o
    WHERE o.status='pending' AND o.claimed_at IS NULL AND o.available_at<=now()
      AND (coalesce(v_auto,false) OR o.requested_by='central_auto')
      AND NOT EXISTS (SELECT 1 FROM public.support_channel_pauses p WHERE p.whatsapp_number_id=o.whatsapp_number_id AND p.paused_until>now())
      AND o.whatsapp_number_id IN ('0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c','ae453235-50e1-4ef6-8a87-8c8a77b2b440','1f715932-e118-4e88-8051-85a5c14f5a4b','c01d2777-df4c-4746-9433-d8c97c57d529','531883b0-b8bc-48b9-a094-edb04a7a0478')
    ORDER BY o.available_at,o.created_at,o.id FOR UPDATE OF o SKIP LOCKED LIMIT least(greatest(coalesce(p_limit,30),1),30,v_left)
  LOOP
    SELECT provider INTO n FROM public.whatsapp_numbers WHERE id=r.whatsapp_number_id AND is_active;
    IF NOT FOUND THEN
      UPDATE public.support_outbox SET status='failed',error='Instância inativa ou não permitida' WHERE id=r.id;
      IF r.suggestion_id IS NOT NULL THEN UPDATE public.support_auto_suggestions SET decision='fila',reason='erro_envio_automatico',auto_send_after=NULL WHERE id=r.suggestion_id AND status='nova'; END IF;
    ELSE
      IF r.suggestion_id IS NOT NULL THEN
        SELECT * INTO c FROM public.whatsapp_conversations
        WHERE phone=r.phone AND whatsapp_number_id=r.whatsapp_number_id
          AND channel=CASE WHEN n.provider='instagram' THEN 'instagram' ELSE 'whatsapp' END AND NOT is_group LIMIT 1;
        IF (n.provider<>'instagram' AND NOT FOUND) OR (FOUND AND coalesce(c.last_incoming_at,'epoch'::timestamptz)<=coalesce(c.nm_last_outgoing_at,c.last_outgoing_at,'epoch'::timestamptz)) THEN
          UPDATE public.support_outbox SET status='cancelled',error='Cliente já recebeu resposta antes do envio automático' WHERE id=r.id;
          UPDATE public.support_auto_suggestions SET status='ignorada',reason='respondida_antes_do_envio' WHERE id=r.suggestion_id AND status='nova';
          CONTINUE;
        END IF;
      END IF;
      IF n.provider IN ('meta','instagram') AND NOT EXISTS(
        SELECT 1 FROM public.whatsapp_messages m
        WHERE m.phone=r.phone AND m.whatsapp_number_id=r.whatsapp_number_id AND m.direction='incoming' AND m.created_at>=now()-interval '24 hours'
          AND (n.provider<>'instagram' OR (
            m.channel='instagram' AND coalesce(m.message,'') NOT LIKE '💬 Comentário%'
            AND NOT EXISTS(SELECT 1 FROM public.live_comments lc WHERE lc.comment_id=m.message_id)
            AND NOT EXISTS(SELECT 1 FROM public.ig_comment_moderation cm WHERE cm.comment_id=m.message_id)
          ))
      ) THEN
        UPDATE public.support_outbox SET claimed_at=now(),error='Fora da janela de 24 horas da Meta: é necessária uma mensagem recente da cliente' WHERE id=r.id RETURNING * INTO r;
        RETURN NEXT r;
        CONTINUE;
      END IF;
      UPDATE public.support_outbox SET claimed_at=now(),error=NULL WHERE id=r.id RETURNING * INTO r;
      RETURN NEXT r;
    END IF;
  END LOOP;
END $function$;

\ir ../../drizzle/migrations/0392_support_delivery_evidence_and_four_daily_replies.sql
DO $$
DECLARE wid uuid:=gen_random_uuid(); sid uuid; oldid uuid; r jsonb; sale uuid:=gen_random_uuid(); a jsonb; b jsonb;
BEGIN
INSERT INTO support_settings(auto_reply_instance_ids) VALUES(ARRAY[wid]);
INSERT INTO pos_sales(id,shipped_at) VALUES(sale,now()-interval '20 days');
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text) VALUES('5533999991111',wid,'primeira resposta') RETURNING id INTO sid;
r:=support_delivery_eligibility(sale,'troca',NULL,now()-interval '1 day','customer_informed',now()-interval '1 day',false,NULL);
IF r->>'eligible'<>'eligible' OR r->>'delivered_source'<>'customer_informed' THEN RAISE EXCEPTION 'relato válido não liberou %',r; END IF;
IF (SELECT delivery_evidence FROM support_auto_suggestions WHERE id=sid)<>'{}'::jsonb THEN RAISE EXCEPTION 'simulação gravou'; END IF;
r:=support_delivery_eligibility(sale,'troca',NULL,now()-interval '1 day','customer_informed',now()-interval '1 day',true,sid);
IF r->>'eligible'<>'eligible' THEN RAISE EXCEPTION 'persistência não liberou'; END IF;
r:=check_exchange_eligibility(sale::text,'troca');
IF r->>'delivered_source'<>'customer_informed' THEN RAISE EXCEPTION 'não leu de volta'; END IF;
r:=support_delivery_eligibility(sale,'troca',NULL,now(),'customer_informed',now(),true,sid);
IF (r->>'delivered_at')::timestamptz<>now()-interval '1 day' THEN RAISE EXCEPTION 'renovou prazo'; END IF;
r:=support_delivery_eligibility(sale,'troca',NULL,now()-interval '2 days','carrier',NULL,true,sid);
IF r->>'delivered_source'<>'carrier' THEN RAISE EXCEPTION 'evento não prevaleceu'; END IF;
IF EXISTS(SELECT 1 FROM shipment_simulations WHERE delivered_at IS NOT NULL) THEN RAISE EXCEPTION 'alterou rastreio'; END IF;
UPDATE pos_sales SET shipped_at=NULL WHERE id=sale;
BEGIN PERFORM support_delivery_eligibility(sale,'troca',NULL,now(),'customer_informed',now(),false,NULL); RAISE EXCEPTION 'aceitou sem envio'; EXCEPTION WHEN raise_exception THEN IF SQLERRM='aceitou sem envio' THEN RAISE; END IF; END;
a:=jsonb_build_object('intent','rastreio','sale_id',sale,'suggested_text','Veja seu rastreio: https://exemplo/rastreio/BC1111','tracking_info','{"url":"https://exemplo/rastreio/BC1111","etapa":"enviado"}'::jsonb);
b:=a||jsonb_build_object('suggested_text','Aqui está o acompanhamento da compra: https://exemplo/rastreio/BC1111');
IF NOT _support_response_equivalent(a,b) THEN RAISE EXCEPTION 'rastreio igual não travou'; END IF;
IF _support_response_equivalent(a,a||'{"tracking_info":{"url":"https://exemplo/rastreio/BC1111","etapa":"entregue"}}') THEN RAISE EXCEPTION 'novo dado travou'; END IF;
IF _support_response_equivalent(a,a||'{"intent":"reversa"}') THEN RAISE EXCEPTION 'mudança intenção travou'; END IF;
UPDATE support_auto_suggestions SET status='enviada',intent='devolucao',suggested_text='Primeira resposta de devolução' WHERE id=sid;
INSERT INTO support_outbox(phone,whatsapp_number_id,text,status,sent_at,suggestion_id,idempotency_key) VALUES('5533999991111',wid,'Primeira resposta de devolução','sent',now()-interval '3 hours',sid,'old');
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text,intent) VALUES('5533999991111',wid,'Aqui está o rastreio https://exemplo/BC1','rastreio') RETURNING id INTO oldid;
r:=support_suggestion_auto_enqueue(oldid);
IF r->>'queued'<>'true' THEN RAISE EXCEPTION 'pergunta nova travou %',r; END IF;
r:=support_suggestion_auto_enqueue(oldid);
IF r->>'reason'<>'ja_na_fila' THEN RAISE EXCEPTION 'idempotência quebrou'; END IF;
UPDATE support_outbox SET status='sent',sent_at=now() WHERE suggestion_id=oldid;
UPDATE support_auto_suggestions SET status='enviada' WHERE id=oldid;
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text,intent) VALUES('5533999991111',wid,'Aqui está o rastreio https://exemplo/BC1','rastreio') RETURNING id INTO oldid;
r:=support_suggestion_auto_enqueue(oldid);
IF r->>'reason'<>'trava_24h_cliente_escreveu_de_novo' THEN RAISE EXCEPTION 'resposta igual não travou %',r; END IF;
INSERT INTO support_outbox(phone,whatsapp_number_id,text,status,sent_at,idempotency_key) VALUES('5533999991111',gen_random_uuid(),'terceira','sent',now(),'third'),('553399991111',gen_random_uuid(),'quarta','sent',now(),'fourth');
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text,intent) VALUES('5533999991111',wid,'código de reversa novo 12345','reversa') RETURNING id INTO oldid;
r:=support_suggestion_auto_enqueue(oldid);
IF r->>'reason'<>'limite_4_respostas_dia' THEN RAISE EXCEPTION 'quinta resposta liberada %',r; END IF;
IF _support_auto_customer_key('5533999991111')<>_support_auto_customer_key('553399991111') THEN RAISE EXCEPTION '9 extra não normalizou'; END IF;
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text,reason) VALUES('5533998882222',wid,'Vou chamar a equipe','pediu_humano') RETURNING id INTO oldid;
r:=support_suggestion_auto_enqueue(oldid);
IF r->>'reason'<>'pediu_humano' THEN RAISE EXCEPTION 'pedido de atendente não escalou'; END IF;
RAISE NOTICE 'TESTE_OK: 15 regras do suporte, persistência e leitura sem rastreio/envio real';
END$$;

CREATE TABLE whatsapp_numbers(id uuid,provider text,is_active boolean);
CREATE TABLE support_channel_pauses(whatsapp_number_id uuid,paused_until timestamptz);
CREATE TABLE whatsapp_conversations(phone text,whatsapp_number_id uuid,channel text,is_group boolean,last_incoming_at timestamptz,nm_last_outgoing_at timestamptz,last_outgoing_at timestamptz);
CREATE TABLE whatsapp_messages(phone text,whatsapp_number_id uuid,direction text,created_at timestamptz,channel text,message text,message_id text);
CREATE TABLE live_comments(comment_id text);
CREATE TABLE ig_comment_moderation(comment_id text);
DO $$
DECLARE wid uuid:='0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c'; sid uuid; r jsonb; fourth uuid; fifth uuid;
BEGIN
INSERT INTO whatsapp_numbers VALUES(wid,'uazapi',true);
UPDATE support_settings SET auto_reply_instance_ids=array_append(auto_reply_instance_ids,wid);
INSERT INTO whatsapp_conversations VALUES('5533998883333',wid,'whatsapp',false,now(),NULL,now()-interval '1 day');
INSERT INTO support_outbox(phone,whatsapp_number_id,text,status,sent_at,idempotency_key)
SELECT '5533998883333',wid,'já enviada','sent',now(),'worker-'||g FROM generate_series(1,3) g;
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text) VALUES('5533998883333',wid,'quarta com rastreio novo') RETURNING id INTO sid;
r:=support_suggestion_auto_enqueue(sid); fourth:=(r->>'outbox_id')::uuid;
IF r->>'queued'<>'true' THEN RAISE EXCEPTION 'quarta não entrou'; END IF;
UPDATE support_outbox SET available_at=now() WHERE id=fourth;
PERFORM support_outbox_claim(30);
IF (SELECT claimed_at FROM support_outbox WHERE id=fourth) IS NULL THEN RAISE EXCEPTION 'quarta não foi reservada'; END IF;
INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text) VALUES('5533998883333',wid,'quinta') RETURNING id INTO sid;
INSERT INTO support_outbox(phone,whatsapp_number_id,text,available_at,suggestion_id,idempotency_key) VALUES('5533998883333',wid,'quinta',now(),sid,'worker-fifth') RETURNING id INTO fifth;
PERFORM support_outbox_claim(30);
IF (SELECT status FROM support_outbox WHERE id=fifth)<>'cancelled' OR (SELECT reason FROM support_auto_suggestions WHERE id=sid)<>'limite_4_respostas_dia' THEN RAISE EXCEPTION 'worker permitiu a quinta'; END IF;
RAISE NOTICE 'TESTE_OK: worker existente reserva a quarta e bloqueia a quinta sem envio';
END$$;
DO $$
DECLARE a jsonb; b jsonb; wid uuid:='0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c'; sid uuid; r jsonb;
BEGIN
 a:=jsonb_build_object('intent','reversa','suggested_text','Seu código válido é AP111111111BR, validade 14/12/2026',
   'agent_actions','[{"acao":"consultar_reversa_mais_recente","pedido":{},"resultado":{"decisao":"valid","tem_codigo":true}}]'::jsonb);
 b:=a||jsonb_build_object('suggested_text','Seu código válido é AP222222222BR, validade 14/12/2026');
 IF _support_response_equivalent(a,b) THEN RAISE EXCEPTION 'código válido diferente foi tratado como repetição'; END IF;
 INSERT INTO support_outbox(phone,whatsapp_number_id,text,status,sent_at,idempotency_key)
 SELECT '5533998884444',wid,'resposta de ontem','sent',(date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')-interval '1 hour','yesterday-'||g FROM generate_series(1,4) g;
 INSERT INTO support_auto_suggestions(phone,whatsapp_number_id,suggested_text) VALUES('5533998884444',wid,'Hoje há um novo link https://exemplo/BC2') RETURNING id INTO sid;
 r:=support_suggestion_auto_enqueue(sid);
 IF r->>'queued'<>'true' THEN RAISE EXCEPTION 'quatro respostas de ontem consumiram o teto de hoje'; END IF;
 RAISE NOTICE 'TESTE_OK: código novo e teto pelo dia de São Paulo';
END$$;
