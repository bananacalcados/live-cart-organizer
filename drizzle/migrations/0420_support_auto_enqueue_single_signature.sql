-- Causa do silêncio desde 10/12 01:17 UTC: a migração 0393 criou support_suggestion_auto_enqueue(uuid, timestamptz DEFAULT NULL)
-- sem remover a versão (uuid). A chamada do agente só com p_id ficou ambígua (PGRST203) e nenhuma resposta entrou em support_outbox.
DROP FUNCTION IF EXISTS public.support_suggestion_auto_enqueue(uuid);
REVOKE EXECUTE ON FUNCTION public.support_suggestion_auto_enqueue(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_suggestion_auto_enqueue(uuid, timestamptz) TO service_role;

-- Prova com cliente fictício, desfeita no final (nada enviado, nada gravado).
DO $do$
DECLARE sid uuid; r jsonb; n integer; v_after timestamptz; v_inst uuid;
BEGIN
  SELECT count(*) INTO n FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='support_suggestion_auto_enqueue';
  IF n<>1 THEN RAISE EXCEPTION 'prova: esperava 1 versão da função, achei %', n; END IF;
  BEGIN
    PERFORM set_config('request.jwt.claim.role','service_role',true);
    PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
    SELECT auto_reply_instance_ids[1] INTO v_inst FROM public.support_settings WHERE id=true AND auto_reply_mode='auto';
    IF v_inst IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0998', MESSAGE='modo automático desligado: prova pulada'; END IF;
    INSERT INTO public.support_auto_suggestions(phone,whatsapp_number_id,intent,decision,reason,mode_at_creation,status,suggested_text)
    VALUES('5500900000001',v_inst,'devolucao','conversa','prova_fila_unica','auto','nova','TESTE FICTICIO - nao enviar') RETURNING id INTO sid;
    -- mesma chamada do agente: só p_id
    r:=public.support_suggestion_auto_enqueue(p_id => sid);
    IF coalesce((r->>'queued')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'prova: resposta não entrou na fila: %', r; END IF;
    SELECT count(*) INTO n FROM public.support_outbox WHERE suggestion_id=sid AND status='pending' AND requested_by='assistant_auto';
    IF n<>1 THEN RAISE EXCEPTION 'prova: esperava 1 linha na fila, achei %', n; END IF;
    SELECT auto_send_after INTO v_after FROM public.support_auto_suggestions WHERE id=sid;
    IF v_after IS NULL OR v_after < now()+interval '5 seconds' THEN RAISE EXCEPTION 'prova: horário de envio não respeita o ritmo: %', v_after; END IF;
    -- segunda chamada não duplica
    r:=public.support_suggestion_auto_enqueue(p_id => sid);
    IF (r->>'reason') IS DISTINCT FROM 'ja_na_fila' THEN RAISE EXCEPTION 'prova: segunda chamada deveria recusar: %', r; END IF;
    RAISE EXCEPTION USING ERRCODE='P0999', MESSAGE='desfaz prova';
  EXCEPTION WHEN SQLSTATE 'P0999' OR SQLSTATE 'P0998' THEN NULL;
  END;
  SELECT count(*) INTO n FROM public.support_auto_suggestions WHERE phone='5500900000001';
  IF n<>0 THEN RAISE EXCEPTION 'prova: sobrou dado fictício'; END IF;
END $do$;

NOTIFY pgrst, 'reload schema';