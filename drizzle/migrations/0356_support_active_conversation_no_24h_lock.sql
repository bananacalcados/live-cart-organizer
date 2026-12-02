CREATE OR REPLACE FUNCTION public.support_suggestion_auto_enqueue(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE s public.support_auto_suggestions%ROWTYPE; st public.support_settings%ROWTYPE; l jsonb; v_text text; v_url text; v_link uuid; v_id uuid; v_last timestamptz; v_base timestamptz; v_delay integer; v_available timestamptz; g_i integer; g_ids uuid[]; v_active boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO st FROM public.support_settings WHERE id=true;
  SELECT * INTO s FROM public.support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'nova' OR s.mode_at_creation<>'auto' OR st.auto_reply_mode<>'auto' OR NOT(s.whatsapp_number_id=ANY(st.auto_reply_instance_ids)) THEN RETURN jsonb_build_object('queued',false,'reason','modo_ou_status'); END IF;
  IF s.decision NOT IN ('enviar_link','conversa') OR length(trim(coalesce(s.suggested_text,'')))<1 THEN RETURN jsonb_build_object('queued',false,'reason','decisao_sem_envio'); END IF;
  IF s.decision='enviar_link' AND (NOT st.central_public_enabled OR s.sale_id IS NULL OR s.link_type NOT IN ('troca','devolucao')) THEN RETURN jsonb_build_object('queued',false,'reason','central_fechada_ou_sem_pedido'); END IF;
  -- Conversa em andamento com a IA: a trava de 24h não vale; a resposta nova substitui a que ainda não saiu.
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
    RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo');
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

CREATE OR REPLACE FUNCTION public._support_hold_to_team(p_id uuid, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE s record; moved boolean:=false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO s FROM support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',false,'reason',p_reason); END IF;
  IF s.channel IN ('whatsapp','instagram') THEN moved:=coalesce(public._support_move_to_support_line(s.phone,s.whatsapp_number_id,NULL),false); END IF;
  UPDATE support_auto_suggestions SET reason=p_reason,would_route_support=true,routed_at=coalesce(routed_at,CASE WHEN moved THEN now() END),routed_auto=CASE WHEN moved THEN true ELSE routed_auto END,
    handoff_summary=left(coalesce(handoff_summary||' | ','')||CASE p_reason WHEN 'resposta_repetida' THEN 'A IA ia repetir a mesma resposta; cliente precisa de atendimento humano.'
      WHEN 'envio_anterior_em_andamento' THEN 'Cliente escreveu enquanto a resposta anterior da IA estava saindo; confira a conversa.'
      ELSE 'Cliente escreveu de novo e a trava de 1 resposta automática/24h segurou a IA.' END,1000)
  WHERE id=p_id;
  RETURN jsonb_build_object('queued',false,'reason',p_reason,'em_suporte',moved);
END $function$;