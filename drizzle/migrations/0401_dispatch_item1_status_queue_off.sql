-- Item 1 (retornos de disparo em lote) — CONSTRUÍDO DESLIGADO. Sem a linha app_settings.dispatch_status_mode='batch' nada entra na fila.
INSERT INTO public._backup_function_defs(name, saved_at, def)
SELECT p.proname||'@2026-12-11-disparo-item1', now(), pg_get_functiondef(p.oid) FROM pg_proc p
WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('queue_health');

CREATE TABLE IF NOT EXISTS public.wa_status_queue (
  id bigserial PRIMARY KEY,
  wamid text NOT NULL,
  status text NOT NULL,
  error_code text,
  error_message text,
  provider_ts timestamptz,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wa_status_queue_wamid ON public.wa_status_queue (wamid);
ALTER TABLE public.wa_status_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_status_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.wa_status_queue TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.wa_status_queue_id_seq TO service_role;
COMMENT ON TABLE public.wa_status_queue IS 'Fila leve de retornos (sent/delivered/read) de mensagens de disparo em massa; só service_role. failed nunca entra (vai pelo caminho direto).';

-- Aplica em lote. Equivale a aplicar, um a um e na ordem, os status pelo caminho direto do meta-whatsapp-webhook:
-- whatsapp_messages: guard (wa_message_status_guard) => maior rank vence; dispatch_recipients/campanha_envios: só quando o
-- status passaria no filtro do webhook (rank webhook failed0 sent1 delivered2 read3, outro=-1) contra o status atual da mensagem.
CREATE OR REPLACE FUNCTION public.wa_status_queue_apply(p_limit integer DEFAULT 5000, p_wamids text[] DEFAULT NULL, p_max_age_minutes integer DEFAULT 10)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE n_picked int; n_found int; n_msg int; n_rec int; n_ce int; n_expired int; n_waiting int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _wsq_pick (id bigint, wamid text, status text, received_at timestamptz) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _wsq_red (wamid text, m text, oldest timestamptz, msg_id uuid, c text, ce_id uuid) ON COMMIT DROP;
  TRUNCATE _wsq_pick; TRUNCATE _wsq_red;

  IF p_wamids IS NULL THEN
    INSERT INTO _wsq_pick SELECT q.id, q.wamid, q.status, q.received_at FROM wa_status_queue q
      ORDER BY q.id LIMIT greatest(1, least(coalesce(p_limit,5000), 5000)) FOR UPDATE SKIP LOCKED;
  ELSE
    INSERT INTO _wsq_pick SELECT q.id, q.wamid, q.status, q.received_at FROM wa_status_queue q
      WHERE q.wamid = ANY(p_wamids) ORDER BY q.id FOR UPDATE;
  END IF;
  GET DIAGNOSTICS n_picked = ROW_COUNT;
  IF n_picked = 0 THEN RETURN jsonb_build_object('picked',0); END IF;

  -- maior status por wamid (só sent/delivered/read entram na fila)
  INSERT INTO _wsq_red (wamid, m, oldest)
  SELECT DISTINCT ON (p.wamid) p.wamid, p.status, min(p.received_at) OVER (PARTITION BY p.wamid)
  FROM _wsq_pick p ORDER BY p.wamid, wa_status_rank(p.status) DESC;

  -- mensagem: exatamente 1 linha com esse message_id (o webhook usa maybeSingle); trava a linha e guarda o status atual
  UPDATE _wsq_red r SET msg_id = x.id, c = x.status
  FROM (SELECT w.message_id, min(w.id::text)::uuid id, min(w.status) status, count(*) n
        FROM whatsapp_messages w WHERE w.message_id IN (SELECT wamid FROM _wsq_red) GROUP BY w.message_id) x
  WHERE x.message_id = r.wamid AND x.n = 1;
  PERFORM 1 FROM whatsapp_messages w JOIN _wsq_red r ON r.msg_id = w.id ORDER BY w.id FOR UPDATE OF w;
  UPDATE _wsq_red r SET c = w.status FROM whatsapp_messages w WHERE w.id = r.msg_id;
  SELECT count(*) INTO n_found FROM _wsq_red WHERE msg_id IS NOT NULL;

  UPDATE _wsq_red r SET ce_id = x.id
  FROM (SELECT e.message_wamid, min(e.id::text)::uuid id, count(*) n FROM campanha_envios e
        WHERE e.message_wamid IN (SELECT wamid FROM _wsq_red WHERE msg_id IS NOT NULL) GROUP BY 1) x
  WHERE x.message_wamid = r.wamid AND x.n = 1 AND r.msg_id IS NOT NULL;

  -- 1) whatsapp_messages: um UPDATE; o guard e os triggers por linha (conversa) rodam como no caminho direto
  UPDATE whatsapp_messages w SET status = r.m
  FROM _wsq_red r
  WHERE w.id = r.msg_id
    AND (CASE r.m WHEN 'failed' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END)
      > (CASE r.c WHEN 'failed' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END);
  GET DIAGNOSTICS n_msg = ROW_COUNT;

  -- 2) dispatch_recipients: um UPDATE (mesmas listas de "status menores" do webhook)
  UPDATE dispatch_recipients d SET status = r.m
  FROM _wsq_red r
  WHERE r.msg_id IS NOT NULL AND r.m IN ('delivered','read') AND d.message_wamid = r.wamid
    AND (CASE r.m WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 END)
      > (CASE r.c WHEN 'failed' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END)
    AND d.status = ANY(CASE r.m WHEN 'read' THEN ARRAY['pending','queued','leased','sent','delivered']
                                ELSE ARRAY['pending','queued','leased','sent'] END);
  GET DIAGNOSTICS n_rec = ROW_COUNT;

  -- 3) campanha_envios: um UPDATE (entregue/lido, protegido por rank como no webhook)
  UPDATE campanha_envios e SET status = CASE r.m WHEN 'read' THEN 'lido' ELSE 'entregue' END
  FROM _wsq_red r
  WHERE e.id = r.ce_id AND r.m IN ('delivered','read')
    AND (CASE r.m WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 END)
      > (CASE r.c WHEN 'failed' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END)
    AND (CASE r.m WHEN 'read' THEN 3 ELSE 2 END) > coalesce(CASE e.status WHEN 'enviado' THEN 1 WHEN 'entregue' THEN 2 WHEN 'lido' THEN 3 END, 0);
  GET DIAGNOSTICS n_ce = ROW_COUNT;

  -- 4) apaga o que foi aplicado + os sem mensagem há mais de N min (o caminho direto também descartaria)
  SELECT count(*) INTO n_expired FROM _wsq_red WHERE msg_id IS NULL AND oldest < now() - make_interval(mins => p_max_age_minutes);
  SELECT count(*) INTO n_waiting FROM _wsq_red WHERE msg_id IS NULL AND oldest >= now() - make_interval(mins => p_max_age_minutes);
  DELETE FROM wa_status_queue q USING _wsq_pick p, _wsq_red r
  WHERE q.id = p.id AND r.wamid = p.wamid
    AND (r.msg_id IS NOT NULL OR r.oldest < now() - make_interval(mins => p_max_age_minutes));
  IF n_expired > 0 THEN RAISE LOG 'wa_status_queue_apply: % wamid(s) descartados sem mensagem após % min', n_expired, p_max_age_minutes; END IF;

  RETURN jsonb_build_object('picked',n_picked,'wamids_found',n_found,'msg_updated',n_msg,'recipients_updated',n_rec,
                            'campanha_updated',n_ce,'expired_without_message',n_expired,'waiting_message',n_waiting);
END $function$;
REVOKE EXECUTE ON FUNCTION public.wa_status_queue_apply(integer, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_status_queue_apply(integer, text[], integer) TO service_role;

-- Alarme: fila de retornos com item > 5 min ou > 20 mil itens (mesmo queue-health de sempre)
CREATE OR REPLACE FUNCTION public.queue_health(p_overdue_minutes integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s queue_alert_settings; m integer; cut timestamptz; r jsonb;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' AND NOT public.has_role(auth.uid(),'admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO s FROM queue_alert_settings WHERE id;
  m := greatest(1, least(coalesce(p_overdue_minutes, s.overdue_minutes, 10), 1440));
  cut := now() - make_interval(mins => m);
  SELECT jsonb_build_object(
    'generated_at', now(),
    'overdue_minutes', m,
    'heartbeat_minutes', coalesce(s.heartbeat_minutes,5),
    'followup_enabled', coalesce((SELECT (value->>'enabled')::boolean FROM live_followup_settings WHERE id),false),
    'followup_sender', (SELECT sender FROM live_followup_settings WHERE id),
    'queues', jsonb_build_array(
      (SELECT jsonb_build_object('queue','live_followup_jobs','alarm',true,
         'overdue',count(*),'oldest_due_at',min(scheduled_at),
         'by_instance',coalesce((SELECT jsonb_agg(jsonb_build_object('instance',x.whatsapp_number_id,'overdue',x.c,'oldest_due_at',x.o)) FROM (SELECT whatsapp_number_id,count(*) c,min(scheduled_at) o FROM live_followup_jobs WHERE status='pending' AND scheduled_at<cut GROUP BY 1) x),'[]'::jsonb),
         'stuck_processing',(SELECT count(*) FROM live_followup_jobs WHERE status='processing' AND claimed_at<now()-interval '5 minutes'),
         'uncertain',(SELECT count(*) FROM live_followup_jobs WHERE status='uncertain'))
       FROM live_followup_jobs WHERE status='pending' AND scheduled_at<cut),
      (SELECT jsonb_build_object('queue','selfservice_message_queue','alarm',true,
         'overdue',count(*),'oldest_due_at',min(next_attempt_at),
         'by_instance',coalesce((SELECT jsonb_agg(jsonb_build_object('instance',x.whatsapp_number_id,'overdue',x.c,'oldest_due_at',x.o)) FROM (SELECT whatsapp_number_id,count(*) c,min(next_attempt_at) o FROM selfservice_message_queue WHERE status='pending' AND next_attempt_at<cut GROUP BY 1) x),'[]'::jsonb),
         'stuck_processing',(SELECT count(*) FROM selfservice_message_queue WHERE status IN ('sending','claimed') AND sent_at IS NULL AND claimed_at<now()-interval '5 minutes'))
       FROM selfservice_message_queue WHERE status='pending' AND next_attempt_at<cut),
      (SELECT jsonb_build_object('queue','support_outbox','alarm',true,'overdue',count(*),'oldest_due_at',min(coalesce(available_at,created_at)))
       FROM support_outbox WHERE status='pending' AND coalesce(available_at,created_at)<cut AND created_at>now()-interval '24 hours'),
      (SELECT jsonb_build_object('queue','automation_message_queue','alarm',true,'overdue',count(*),'oldest_due_at',min(scheduled_at))
       FROM automation_message_queue WHERE status='pending' AND scheduled_at<cut AND created_at>now()-interval '24 hours'),
      (SELECT jsonb_build_object('queue','meta_message_queue','alarm',false,'overdue',count(*),'oldest_due_at',min(scheduled_at))
       FROM meta_message_queue WHERE status='pending' AND scheduled_at<cut),
      (SELECT jsonb_build_object('queue','wa_status_queue','alarm',true,
         'overdue', CASE WHEN count(*) > 20000 THEN count(*) ELSE count(*) FILTER (WHERE received_at < now()-interval '5 minutes') END,
         'oldest_due_at', CASE WHEN count(*) > 20000 THEN min(received_at) ELSE min(received_at) FILTER (WHERE received_at < now()-interval '5 minutes') END,
         'total', count(*))
       FROM wa_status_queue)
    ),
    'heartbeats', coalesce((SELECT jsonb_agg(jsonb_build_object('worker',worker,'last_run_at',last_run_at,'last_ok_at',last_ok_at,'last_error',last_error,'last_duration_ms',last_duration_ms)) FROM queue_heartbeats),'[]'::jsonb),
    'instances', coalesce((SELECT jsonb_agg(jsonb_build_object('instance',whatsapp_number_id,'paused',paused,'consecutive_errors',consecutive_errors,'reason',reason)) FROM live_followup_instances WHERE paused OR consecutive_errors>=2),'[]'::jsonb),
    'open_incident', (SELECT jsonb_build_object('opened_at',opened_at,'last_notified_at',last_notified_at,'notify_count',notify_count,'summary',summary) FROM queue_alert_incidents WHERE closed_at IS NULL)
  ) INTO r;
  RETURN r;
END $function$;
