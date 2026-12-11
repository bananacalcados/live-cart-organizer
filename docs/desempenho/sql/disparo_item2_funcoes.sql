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
