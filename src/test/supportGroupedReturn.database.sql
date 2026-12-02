-- Simulação (sempre desfeita no fim): trava 24h/repetição → Em suporte; link agrupado do pacote da Hayslana (4 pedidos, mesmo envio).
DO $$
DECLARE wid uuid:='0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c'; sid uuid; r jsonb; l jsonb; ctx jsonb; g uuid[]; failed boolean:=false;
BEGIN
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  -- 1) trava 24h segurou e a cliente escreveu de novo → Em suporte (nada novo na fila)
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,status,sent_at) VALUES('5500999000001',wid,'qual destes produtos você quer devolver?','assistant_auto','teste-grp-1','sent',now()-interval '2 hours');
  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text)
  VALUES('5500999000001',wid,'whatsapp','devolucao','conversa','perguntou_qual_produto','auto','nova','qual destes produtos você quer devolver?') RETURNING id INTO sid;
  r:=public.support_suggestion_auto_enqueue(sid);
  IF r->>'reason'<>'trava_24h_cliente_escreveu_de_novo' THEN RAISE EXCEPTION 'FALHOU: trava 24h não mandou para equipe %', r; END IF;
  IF NOT (SELECT would_route_support FROM public.support_auto_suggestions WHERE id=sid) THEN RAISE EXCEPTION 'FALHOU: sugestão não marcada para Em suporte'; END IF;
  IF EXISTS(SELECT 1 FROM public.support_outbox WHERE phone='5500999000001' AND status='pending') THEN RAISE EXCEPTION 'FALHOU: entrou na fila'; END IF;
  -- 2) mesma resposta já enviada (fora das 24h) → não repete, Em suporte
  UPDATE public.support_outbox SET sent_at=now()-interval '2 days' WHERE idempotency_key='teste-grp-1';
  UPDATE public.support_auto_suggestions SET status='ignorada' WHERE id=sid; -- só uma ativa por telefone
  INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,channel,intent,decision,reason,mode_at_creation,status,suggested_text)
  VALUES('5500999000001',wid,'whatsapp','devolucao','conversa','perguntou_qual_produto','auto','nova','qual destes produtos você quer devolver?') RETURNING id INTO sid;
  r:=public.support_suggestion_auto_enqueue(sid);
  IF r->>'reason'<>'resposta_repetida' THEN RAISE EXCEPTION 'FALHOU: repetição não foi para equipe %', r; END IF;
  -- 3) pacote AP774331635BR: 4 pedidos no mesmo envio, um link só com os 4 itens, dentro dos 7 dias da entrega
  g:=public.support_shipment_group('ac5a3d96-ae8c-42b8-8a69-127acaf01d23');
  IF coalesce(array_length(g,1),0)<>4 THEN RAISE EXCEPTION 'FALHOU: pacote com % pedidos', array_length(g,1); END IF;
  l:=public.create_support_group_link(g,'devolucao','system','5573982391512');
  ctx:=public.central_context(encode(extensions.digest(l->>'token','sha256'),'hex'),'devolucao');
  IF NOT (ctx->>'group')::boolean OR jsonb_array_length(ctx->'items')<>4 OR ctx->>'eligibility'<>'eligible' THEN RAISE EXCEPTION 'FALHOU: contexto agrupado %', ctx; END IF;
  -- 4) pedido de outro envio não entra no mesmo link
  BEGIN
    PERFORM public.create_support_group_link(ARRAY['ac5a3d96-ae8c-42b8-8a69-127acaf01d23'::uuid,(SELECT id FROM public.pos_sales WHERE phone_suffix8<>'82391512' AND expedition_group_id IS NOT NULL LIMIT 1)],'devolucao','system',NULL);
    failed:=true;
  EXCEPTION WHEN OTHERS THEN NULL; END;
  IF failed THEN RAISE EXCEPTION 'FALHOU: aceitou pedidos de envios diferentes'; END IF;
  RAISE EXCEPTION 'TESTE_OK (tudo desfeito)';
END $$;
