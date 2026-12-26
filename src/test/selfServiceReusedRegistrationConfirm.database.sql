-- Cadastro reaproveitado: a frase "já fiz meu cadastro nesta live #CODE" precisa confirmar igual à frase antiga.
-- Roda dentro de transação desfeita: nada é gravado e nenhuma mensagem sai.
BEGIN;
DO $$
DECLARE e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); l uuid:=gen_random_uuid(); m uuid;
BEGIN
  INSERT INTO public.events(id,name,operation_mode,is_active,automation_enabled) VALUES(e,'Teste cadastro reaproveitado','whatsapp_autoatendimento',false,false);
  INSERT INTO public.event_leads(id,event_id,name,phone,source) VALUES(l,e,'Teste Reuso','5533991238771','live_whatsapp_link');
  INSERT INTO public.live_selfservice_accesses(id,event_id,entered_phone,phone_key,confirm_code,lead_id,metadata) VALUES(a,e,'5533991238771','3991238771','Q7R2A',l,'{}');
  INSERT INTO public.whatsapp_messages(phone,message,direction,status) VALUES('5533991238771','Oii, já fiz meu cadastro nesta live #Q7R2A. Pode confirmar e enviar os links dos meus carrinhos?','incoming','received') RETURNING id INTO m;
  IF NOT EXISTS(SELECT 1 FROM public.live_selfservice_accesses WHERE id=a AND whatsapp_confirmed_at IS NOT NULL AND confirm_message_id=m AND confirmed_phone='5533991238771') THEN RAISE EXCEPTION 'reused registration phrase not confirmed'; END IF;
  -- Frase antiga continua valendo.
  INSERT INTO public.live_selfservice_accesses(id,event_id,entered_phone,phone_key,confirm_code,lead_id,metadata) VALUES(b,e,'5533991238771','3991238771','Q7R2B',l,'{}');
  INSERT INTO public.whatsapp_messages(phone,message,direction,status) VALUES('5533991238771','Oii, aqui é a Teste, já preenchi meu cadastro #Q7R2B.','incoming','received') RETURNING id INTO m;
  IF NOT EXISTS(SELECT 1 FROM public.live_selfservice_accesses WHERE id=b AND confirm_message_id=m) THEN RAISE EXCEPTION 'original phrase stopped confirming'; END IF;
  -- Código desconhecido ou mensagem enviada pela loja não confirmam nada.
  UPDATE public.live_selfservice_accesses SET whatsapp_confirmed_at=NULL,confirm_message_id=NULL,confirm_code='Q7R2C' WHERE id=b;
  INSERT INTO public.whatsapp_messages(phone,message,direction,status) VALUES('5533991238771','já fiz meu cadastro nesta live #ZZZZ9','incoming','received');
  INSERT INTO public.whatsapp_messages(phone,message,direction,status) VALUES('5533991238771','já fiz meu cadastro nesta live #Q7R2C','outgoing','sent');
  IF EXISTS(SELECT 1 FROM public.live_selfservice_accesses WHERE id=b AND whatsapp_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'unknown code or outgoing message confirmed a registration'; END IF;
END $$;
ROLLBACK;
