INSERT INTO public._backup_function_defs(name, saved_at, def)
SELECT p.proname||'@2026-12-11-disparo-item2', now(), pg_get_functiondef(p.oid) FROM pg_proc p
WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('wa_conv_on_insert','refresh_dispatch_counts');
INSERT INTO public._backup_function_defs(name, saved_at, def)
SELECT 'trigger:'||t.tgname||'@2026-12-11-disparo-item2', now(), pg_get_triggerdef(t.oid) FROM pg_trigger t
WHERE t.tgrelid='public.whatsapp_messages'::regclass AND t.tgname IN ('trg_wa_conv_on_insert','trg_auto_reopen_finished_conversation_on_message','trg_auto_unarchive_conversation','trg_mark_orders_unread_on_incoming');
ANALYZE public.dispatch_recipients;
CREATE OR REPLACE FUNCTION public.wa_conv_on_insert_mass_batch()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.whatsapp_conversations AS c (
    phone, instance_key, whatsapp_number_id, is_group, channel, sender_name,
    last_message_id, last_message, last_message_at, last_direction, last_status, last_is_mass_dispatch,
    nm_last_message_id, nm_last_message, nm_last_message_at, nm_last_direction, nm_last_status,
    unread_count, last_incoming_at, last_outgoing_at, nm_last_outgoing_at, updated_at
  )
  SELECT w.phone, w.ik, w.whatsapp_number_id, w.any_group, w.channel, NULL,
         w.id, w.message, w.created_at, w.direction, w.status, true,
         NULL, NULL, NULL, NULL, NULL,
         0, NULL, w.created_at, NULL, now()
  FROM (
    SELECT DISTINCT ON (s.phone, s.ik) s.*, bool_or(s.is_group) OVER (PARTITION BY s.phone, s.ik) AS any_group
    FROM (
      SELECT n.phone::text AS phone,
             COALESCE(n.whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid) AS ik,
             n.whatsapp_number_id, COALESCE(n.is_group, false) AS is_group, n.channel,
             n.id, n.message, n.created_at, n.direction::text AS direction, n.status::text AS status,
             row_number() OVER () AS rn
      FROM new_rows n
      WHERE n.phone IS NOT NULL AND n.is_mass_dispatch IS TRUE AND n.direction::text = 'outgoing'
    ) s
    ORDER BY s.phone, s.ik, s.created_at DESC, s.rn DESC
  ) w
  ON CONFLICT (phone, instance_key) DO UPDATE SET
    is_group = c.is_group OR EXCLUDED.is_group,
    channel = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.channel ELSE c.channel END,
    last_message_id = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message_id ELSE c.last_message_id END,
    last_message = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message ELSE c.last_message END,
    last_direction = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_direction ELSE c.last_direction END,
    last_status = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_status ELSE c.last_status END,
    last_is_mass_dispatch = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_is_mass_dispatch ELSE c.last_is_mass_dispatch END,
    last_message_at = GREATEST(c.last_message_at, EXCLUDED.last_message_at),
    last_outgoing_at = GREATEST(c.last_outgoing_at, EXCLUDED.last_outgoing_at),
    updated_at = now();
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'wa_conv_on_insert_mass_batch failed: %', SQLERRM;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.wa_conv_on_insert_mass_batch() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.dispatch_counts_bump(p_dispatch_id uuid, p_ids uuid[], p_worker_id text)
 RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public'
AS $function$
  UPDATE public.dispatch_history h
  SET sent_count = COALESCE(h.sent_count, 0) + a.s,
      failed_count = COALESCE(h.failed_count, 0) + a.f
  FROM (
    SELECT count(*) FILTER (WHERE status IN ('sent','delivered','read'))::int AS s,
           count(*) FILTER (WHERE status = 'failed')::int AS f
    FROM public.dispatch_recipients
    WHERE id = ANY(p_ids) AND dispatch_id = p_dispatch_id
      AND worker_id IS NOT DISTINCT FROM p_worker_id
  ) a
  WHERE h.id = p_dispatch_id AND (a.s > 0 OR a.f > 0);
$function$;
REVOKE ALL ON FUNCTION public.dispatch_counts_bump(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_counts_bump(uuid, uuid[], text) TO service_role;
DO $proof$
DECLARE
  A uuid := 'e3e971ee-cd93-4420-8b2e-c80ecfc1a48d';
  B uuid := 'adaa3859-3123-47d6-9e98-47a9ae616c8c';
  t0 timestamptz := '2026-12-11 22:00:00+00';
  snap_old jsonb; snap_new jsonb; att_old jsonb; att_new jsonb;
  ms_old numeric; ms_new numeric; t timestamptz;
  d_on int; d_no int; a_on int; a_no int;
  v_disp uuid; v_ids uuid[]; r record; res text := '';
BEGIN
  SET LOCAL lock_timeout = '3s';
  FOR scen IN 1..2 LOOP
    BEGIN
      IF scen = 2 THEN
        DROP TRIGGER trg_wa_conv_on_insert ON public.whatsapp_messages;
        CREATE TRIGGER trg_wa_conv_on_insert AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
          WHEN (NOT (COALESCE(new.is_mass_dispatch, false) AND (new.direction)::text = 'outgoing'))
          EXECUTE FUNCTION wa_conv_on_insert();
        CREATE TRIGGER trg_wa_conv_on_insert_mass AFTER INSERT ON public.whatsapp_messages
          REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION wa_conv_on_insert_mass_batch();
      END IF;
      -- conversas pré-existentes
      INSERT INTO public.whatsapp_conversations (phone, instance_key, whatsapp_number_id, sender_name, last_message_id, last_message, last_message_at, last_direction, last_status, last_is_mass_dispatch,
        nm_last_message_id, nm_last_message, nm_last_message_at, nm_last_direction, nm_last_status, unread_count, last_incoming_at, last_outgoing_at, nm_last_outgoing_at, channel)
      VALUES
       ('000000000011', A, A, 'Cliente Teste', gen_random_uuid(), 'oi', t0 - interval '1 day', 'incoming', 'received', false, gen_random_uuid(), 'oi', t0 - interval '1 day', 'incoming', 'received', 2, t0 - interval '1 day', t0 - interval '2 day', t0 - interval '2 day', 'whatsapp'),
       ('000000000012', A, A, NULL, gen_random_uuid(), 'promo antiga', t0 - interval '3 day', 'outgoing', 'read', true, NULL, NULL, NULL, NULL, NULL, 0, NULL, t0 - interval '3 day', NULL, NULL),
       ('000000000017', A, A, NULL, gen_random_uuid(), 'futura', t0 + interval '1 day', 'incoming', 'received', false, gen_random_uuid(), 'futura', t0 + interval '1 day', 'incoming', 'received', 1, t0 + interval '1 day', NULL, NULL, 'whatsapp');
      UPDATE public.whatsapp_conversations SET last_message_id = '00000000-0000-0000-0000-0000000000a1', nm_last_message_id = CASE WHEN nm_last_message_id IS NULL THEN NULL ELSE '00000000-0000-0000-0000-0000000000b1'::uuid END WHERE phone LIKE '0000000000%';
      t := clock_timestamp();
      INSERT INTO public.whatsapp_messages (id, phone, message, direction, message_id, status, whatsapp_number_id, is_mass_dispatch, source, created_at) VALUES
       ('00000000-0000-0000-0000-000000000101','000000000011','PROMO 1','outgoing','wamid.t1','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000102','000000000012','PROMO 1','outgoing','wamid.t2','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000103','000000000013','PROMO 1','outgoing','wamid.t3','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000104','000000000014','PROMO 1','outgoing','wamid.t4','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000105','000000000014','PROMO 1 B','outgoing','wamid.t5','sent',B,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000106','000000000015','PROMO tarde','outgoing','wamid.t6','sent',A,true,'broadcast',t0 + interval '5 s'),
       ('00000000-0000-0000-0000-000000000107','000000000015','PROMO cedo','outgoing','wamid.t7','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000108','000000000016','EMPATE 1','outgoing','wamid.t8','sent',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000109','000000000016','EMPATE 2','outgoing','wamid.t9','delivered',A,true,'broadcast',t0),
       ('00000000-0000-0000-0000-000000000110','000000000017','PROMO 1','outgoing','wamid.t10','sent',A,true,'broadcast',t0);
      IF scen = 1 THEN ms_old := extract(epoch from clock_timestamp()-t)*1000; ELSE ms_new := extract(epoch from clock_timestamp()-t)*1000; END IF;
      IF scen = 1 THEN SELECT jsonb_agg(to_jsonb(c) ORDER BY phone, instance_key) INTO snap_old FROM public.whatsapp_conversations c WHERE phone LIKE '0000000000%';
      ELSE SELECT jsonb_agg(to_jsonb(c) ORDER BY phone, instance_key) INTO snap_new FROM public.whatsapp_conversations c WHERE phone LIKE '0000000000%'; END IF;
      -- atendimento (fora do disparo) continua no caminho por linha
      INSERT INTO public.whatsapp_messages (id, phone, message, direction, message_id, status, whatsapp_number_id, is_mass_dispatch, created_at)
        VALUES ('00000000-0000-0000-0000-000000000201','000000000011','resposta vendedora','outgoing','wamid.a1','sent',A,false,t0 + interval '1 min');
      INSERT INTO public.whatsapp_messages (id, phone, message, direction, message_id, status, whatsapp_number_id, is_mass_dispatch, created_at, sender_name)
        VALUES ('00000000-0000-0000-0000-000000000202','000000000018','quero','incoming','wamid.a2','received',A,false,t0 + interval '2 min','Fulana');
      IF scen = 1 THEN SELECT jsonb_agg(to_jsonb(c) ORDER BY phone, instance_key) INTO att_old FROM public.whatsapp_conversations c WHERE phone LIKE '0000000000%';
      ELSE SELECT jsonb_agg(to_jsonb(c) ORDER BY phone, instance_key) INTO att_new FROM public.whatsapp_conversations c WHERE phone LIKE '0000000000%'; END IF;
      RAISE EXCEPTION 'rollback_scen';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'rollback_scen' THEN RAISE; END IF;
    END;
  END LOOP;

  SELECT count(*) INTO d_on FROM (SELECT jsonb_array_elements(snap_old) EXCEPT ALL SELECT jsonb_array_elements(snap_new)) x;
  SELECT count(*) INTO d_no FROM (SELECT jsonb_array_elements(snap_new) EXCEPT ALL SELECT jsonb_array_elements(snap_old)) x;
  SELECT count(*) INTO a_on FROM (SELECT jsonb_array_elements(att_old) EXCEPT ALL SELECT jsonb_array_elements(att_new)) x;
  SELECT count(*) INTO a_no FROM (SELECT jsonb_array_elements(att_new) EXCEPT ALL SELECT jsonb_array_elements(att_old)) x;
  INSERT INTO public._perf_equiv_check (checked_at,label,rows_old,rows_new,old_minus_new,new_minus_old,ms_old,ms_new,note)
  VALUES (now(),'disparo_item2_lote',jsonb_array_length(snap_old),jsonb_array_length(snap_new),d_on,d_no,ms_old,ms_new,snap_new::text),
         (now(),'disparo_item2_atendimento',jsonb_array_length(att_old),jsonb_array_length(att_new),a_on,a_no,NULL,NULL,NULL);

  -- contadores
  BEGIN
    INSERT INTO public.dispatch_history (template_name, status, total_recipients, sent_count, failed_count, campaign_name)
      VALUES ('TESTE_PROVA_ITEM2','sending',7,0,0,'TESTE PROVA') RETURNING id INTO v_disp;
    INSERT INTO public.dispatch_recipients (dispatch_id, phone, created_at)
      SELECT v_disp, '0000000000'||(20+g)::text, now() + make_interval(secs => g) FROM generate_series(1,7) g;
    SELECT array_agg(id) INTO v_ids FROM public.claim_dispatch_jobs(v_disp,'w1',6,60);
    -- lote 1: 3 enviadas, 1 falha terminal, 1 volta p/ fila, 1 bloqueado
    PERFORM public.mark_dispatch_sent(v_ids[1:3], ARRAY['w1','w2','w3']);
    UPDATE public.dispatch_recipients SET status='failed', lease_until=NULL WHERE id = v_ids[4];
    UPDATE public.dispatch_recipients SET status='pending', lease_until=NULL WHERE id = v_ids[5];
    UPDATE public.dispatch_recipients SET status='blocked', lease_until=NULL WHERE id = v_ids[6];
    PERFORM public.dispatch_counts_bump(v_disp, v_ids[1:5], 'w1');
    res := res || 'lote1(parcial,falhas)=' || (SELECT sent_count||'/'||failed_count FROM public.dispatch_history WHERE id=v_disp)
           || ' recontagem=' || (SELECT count(*) FILTER (WHERE status IN ('sent','delivered','read'))||'/'||count(*) FILTER (WHERE status='failed') FROM public.dispatch_recipients WHERE dispatch_id=v_disp);
    -- lote 2 (w2): pega a que voltou e a 7ª; 7ª simula lease perdido p/ w3
    SELECT array_agg(id) INTO v_ids FROM public.claim_dispatch_jobs(v_disp,'w2',6,60);
    UPDATE public.dispatch_recipients SET worker_id='w3' WHERE id = v_ids[2];
    PERFORM public.mark_dispatch_sent(v_ids, ARRAY['x1','x2']);
    PERFORM public.dispatch_counts_bump(v_disp, v_ids, 'w2');
    PERFORM public.dispatch_counts_bump(v_disp, v_ids[2:2], 'w3');
    res := res || ' | lote2(lease disputado)=' || (SELECT sent_count||'/'||failed_count FROM public.dispatch_history WHERE id=v_disp)
           || ' recontagem=' || (SELECT count(*) FILTER (WHERE status IN ('sent','delivered','read'))||'/'||count(*) FILTER (WHERE status='failed') FROM public.dispatch_recipients WHERE dispatch_id=v_disp);
    PERFORM public.refresh_dispatch_counts(v_disp);
    res := res || ' | fim_worker=' || (SELECT sent_count||'/'||failed_count FROM public.dispatch_history WHERE id=v_disp);
    PERFORM public.finalize_completed_dispatches();
    res := res || ' | finalizado=' || (SELECT status||' '||sent_count||'/'||failed_count FROM public.dispatch_history WHERE id=v_disp);
    RAISE EXCEPTION 'rollback_counts';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'rollback_counts' THEN RAISE; END IF;
  END;
  INSERT INTO public._perf_equiv_check (checked_at,label,note) VALUES (now(),'disparo_item2_contadores',res);
END
$proof$;
