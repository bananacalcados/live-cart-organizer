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
       FROM meta_message_queue WHERE status='pending' AND scheduled_at<cut)
    ),
    'heartbeats', coalesce((SELECT jsonb_agg(jsonb_build_object('worker',worker,'last_run_at',last_run_at,'last_ok_at',last_ok_at,'last_error',last_error,'last_duration_ms',last_duration_ms)) FROM queue_heartbeats),'[]'::jsonb),
    'instances', coalesce((SELECT jsonb_agg(jsonb_build_object('instance',whatsapp_number_id,'paused',paused,'consecutive_errors',consecutive_errors,'reason',reason)) FROM live_followup_instances WHERE paused OR consecutive_errors>=2),'[]'::jsonb),
    'open_incident', (SELECT jsonb_build_object('opened_at',opened_at,'last_notified_at',last_notified_at,'notify_count',notify_count,'summary',summary) FROM queue_alert_incidents WHERE closed_at IS NULL)
  ) INTO r;
  RETURN r;
END $function$;
