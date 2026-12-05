-- Simulação transacional: nenhuma mensagem é enviada; termina em rollback.
DO $$
DECLARE
  meta uuid:='ae453235-50e1-4ef6-8a87-8c8a77b2b440';
  uaz uuid:='0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c';
  sale1 uuid:='a9f33399-be23-459f-95b1-45ac9abc0264';
  sale2 uuid:='def98e50-5d44-4367-93fd-b86c0a455866';
  old_id uuid; sid uuid; r jsonb; out_id uuid; claimed record;
BEGIN
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  UPDATE public.support_settings SET auto_reply_mode='auto',central_public_enabled=true WHERE id=true;

  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text,sale_id,link_type)
  VALUES('5500998777701',meta,'whatsapp','troca','enviar_link','teste','auto','enviada','link antigo',sale1,'troca') RETURNING id INTO old_id;
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,status,sent_at,suggestion_id)
  VALUES('5500998777701',meta,'link antigo','assistant_auto','teste-lock-old','sent',now()-interval '3 hours',old_id);

  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text,sale_id,link_type)
  VALUES('5500998777701',meta,'whatsapp','troca','enviar_link','teste','auto','nova','mesmo {{link}}',sale1,'troca') RETURNING id INTO sid;
  r:=public.support_suggestion_auto_enqueue(sid);
  IF r->>'reason'<>'trava_24h_cliente_escreveu_de_novo' THEN RAISE EXCEPTION 'mesmo tipo/pedido não travou: %',r; END IF;
  IF (SELECT decision FROM public.support_auto_suggestions WHERE id=sid)<>'fila' THEN RAISE EXCEPTION 'bloqueio não ficou visível para a equipe'; END IF;
  UPDATE public.support_auto_suggestions SET status='ignorada' WHERE id=sid;

  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text,sale_id,link_type)
  VALUES('5500998777701',meta,'whatsapp','devolucao','enviar_link','teste','auto','nova','novo {{link}}',sale1,'devolucao') RETURNING id INTO sid;
  r:=public.support_suggestion_auto_enqueue(sid);
  IF r->>'queued'<> 'true' THEN RAISE EXCEPTION 'mudança de tipo não foi liberada: %',r; END IF;
  UPDATE public.support_auto_suggestions SET status='ignorada' WHERE id=sid;
  UPDATE public.support_outbox SET status='cancelled' WHERE suggestion_id=sid AND status='pending';

  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text,sale_id,link_type)
  VALUES('5500998777701',meta,'whatsapp','troca','enviar_link','teste','auto','nova','outro {{link}}',sale2,'troca') RETURNING id INTO sid;
  r:=public.support_suggestion_auto_enqueue(sid);
  IF r->>'queued'<> 'true' THEN RAISE EXCEPTION 'mudança de pedido não foi liberada: %',r; END IF;

  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,status,error)
  VALUES('5500998777702',meta,'mensagem original','assistant_auto','teste-fallback-original','failed','131047') RETURNING id INTO out_id;
  r:=public.support_outbox_official_fallback(out_id,'janela_24h_fechada','Aqui é o atendimento da Banana Calçados 😊'||E'\n\nmensagem original');
  IF r->>'queued'<>'true' OR (r->>'instance_id')::uuid<>uaz THEN RAISE EXCEPTION 'reserva padrão não usou Whats Pérola: %',r; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.support_outbox WHERE id=(r->>'outbox_id')::uuid AND fallback_from_instance_id=meta AND fallback_reason LIKE 'janela_24h_fechada:%') THEN RAISE EXCEPTION 'reserva sem auditoria'; END IF;

  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,available_at)
  VALUES('5500998777703',meta,'sem janela','assistant_auto','teste-claim-window',now());
  SELECT * INTO claimed FROM public.support_outbox_claim(30) WHERE id=(SELECT id FROM public.support_outbox WHERE idempotency_key='teste-claim-window');
  IF claimed.error NOT LIKE 'Fora da janela de 24 horas%' OR claimed.claimed_at IS NULL THEN RAISE EXCEPTION 'janela fechada não foi encaminhada para reserva'; END IF;

  RAISE EXCEPTION 'TESTE_OK (tudo desfeito)';
END $$;
