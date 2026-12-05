ALTER TABLE public.support_outbox
  ADD COLUMN IF NOT EXISTS fallback_from_instance_id uuid REFERENCES public.whatsapp_numbers(id),
  ADD COLUMN IF NOT EXISTS fallback_to_instance_id uuid REFERENCES public.whatsapp_numbers(id),
  ADD COLUMN IF NOT EXISTS fallback_reason text;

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

CREATE OR REPLACE FUNCTION public._support_hold_to_team(p_id uuid, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE s record; moved boolean:=false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO s FROM support_auto_suggestions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',false,'reason',p_reason); END IF;
  IF s.channel IN ('whatsapp','instagram') THEN moved:=coalesce(public._support_move_to_support_line(s.phone,s.whatsapp_number_id,NULL),false); END IF;
  UPDATE support_auto_suggestions SET decision='fila',auto_send_after=NULL,reason=p_reason,would_route_support=true,routed_at=coalesce(routed_at,CASE WHEN moved THEN now() END),routed_auto=CASE WHEN moved THEN true ELSE routed_auto END,
    handoff_summary=left(coalesce(handoff_summary||' | ','')||CASE p_reason WHEN 'resposta_repetida' THEN 'A IA ia repetir a mesma resposta; cliente precisa de atendimento humano.'
      WHEN 'envio_anterior_em_andamento' THEN 'Cliente escreveu enquanto a resposta anterior da IA estava saindo; confira a conversa.'
      ELSE 'Cliente escreveu de novo e a trava de 1 resposta automática/24h segurou a IA.' END,1000)
  WHERE id=p_id;
  RETURN jsonb_build_object('queued',false,'reason',p_reason,'em_suporte',moved);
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
REVOKE ALL ON FUNCTION public.support_outbox_claim(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.support_outbox_claim(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.support_outbox_official_fallback(p_failed_id uuid,p_reason text,p_text text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE r public.support_outbox%ROWTYPE; st public.support_settings%ROWTYPE; n record; v_candidate uuid; v_route text; v_id uuid; v_last timestamptz; v_base timestamptz; v_delay integer; v_available timestamptz; v_key text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.support_outbox WHERE id=p_failed_id AND status='failed' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',false,'reason','envio_original_nao_confirmado'); END IF;
  SELECT provider INTO n FROM public.whatsapp_numbers WHERE id=r.whatsapp_number_id;
  IF n.provider<>'meta' THEN RETURN jsonb_build_object('queued',false,'reason','provedor_sem_reserva'); END IF;
  IF char_length(coalesce(p_text,''))<1 OR char_length(p_text)>1000 OR p_text NOT LIKE 'Aqui é o atendimento da Banana Calçados%' THEN RETURN jsonb_build_object('queued',false,'reason','texto_reserva_invalido'); END IF;
  SELECT * INTO st FROM public.support_settings WHERE id=true;
  v_key:='support-fallback-'||r.id::text;
  SELECT id INTO v_id FROM public.support_outbox WHERE idempotency_key=v_key;
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('queued',true,'outbox_id',v_id,'idempotent',true); END IF;
  SELECT w.id INTO v_candidate
    FROM public.whatsapp_messages m JOIN public.whatsapp_numbers w ON w.id=m.whatsapp_number_id
   WHERE m.phone=r.phone AND w.provider='uazapi' AND w.is_active
     AND w.id IN ('0833dc6c-6bd4-4b2f-8cb2-1889a5993e9c','1f715932-e118-4e88-8051-85a5c14f5a4b')
   GROUP BY w.id ORDER BY max(m.created_at) DESC LIMIT 1;
  v_route:='conversa_anterior_uazapi';
  IF v_candidate IS NULL THEN
    SELECT w.id INTO v_candidate FROM public.whatsapp_numbers w
     WHERE w.provider='uazapi' AND w.is_active AND w.id=ANY(st.auto_reply_instance_ids)
     ORDER BY array_position(st.auto_reply_instance_ids,w.id) LIMIT 1;
    v_route:='uazapi_suporte_padrao';
  END IF;
  IF v_candidate IS NULL THEN RETURN jsonb_build_object('queued',false,'reason','sem_uazapi_ativa'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('support_auto_instance:'||v_candidate::text,0));
  SELECT max(o.available_at) FILTER (WHERE o.status='pending'),max(o.sent_at) FILTER (WHERE o.status='sent') INTO v_last,v_base FROM public.support_outbox o WHERE o.whatsapp_number_id=v_candidate AND o.requested_by='assistant_auto' AND (o.status='pending' OR o.status='sent' AND o.sent_at>=now()-interval '24 hours');
  v_base:=greatest(now(),coalesce(v_last,v_base,now()));
  v_delay:=floor(random()*(greatest(5,least(coalesce(st.auto_reply_max_delay_s,60),300))-greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300))+1)+greatest(5,least(coalesce(st.auto_reply_min_delay_s,20),300)))::integer;
  v_available:=v_base+make_interval(secs=>v_delay);
  INSERT INTO public.support_outbox(phone,whatsapp_number_id,text,requested_by,idempotency_key,available_at,suggestion_id,link_id,fallback_from_instance_id,fallback_reason)
  VALUES(r.phone,v_candidate,p_text,r.requested_by,v_key,v_available,r.suggestion_id,r.link_id,r.whatsapp_number_id,left(coalesce(nullif(p_reason,''),'erro_oficial')||':'||v_route,300))
  ON CONFLICT(idempotency_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM public.support_outbox WHERE idempotency_key=v_key; END IF;
  UPDATE public.support_outbox SET fallback_to_instance_id=v_candidate,fallback_reason=left(coalesce(nullif(p_reason,''),'erro_oficial')||':'||v_route,300) WHERE id=r.id;
  RETURN jsonb_build_object('queued',true,'outbox_id',v_id,'instance_id',v_candidate,'route',v_route,'available_at',v_available);
END $function$;
REVOKE ALL ON FUNCTION public.support_outbox_official_fallback(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.support_outbox_official_fallback(uuid,text,text) TO service_role;
