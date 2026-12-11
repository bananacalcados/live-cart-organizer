CREATE OR REPLACE FUNCTION public.get_conversations_since(p_number_id uuid DEFAULT NULL::uuid, p_dispatch_only boolean DEFAULT NULL::boolean, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(phone text, last_message text, last_message_at timestamp with time zone, unread_count bigint, direction text, is_group boolean, whatsapp_number_id uuid, sender_name text, status text, has_outgoing boolean, is_dispatch_only boolean, channel text, has_incoming boolean, last_is_mass_dispatch boolean, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_src text;
BEGIN
  -- Ramos separados + EXECUTE USING: planejado com o valor real de p_since,
  -- então o incremental usa idx_wa_conv_updated_at (antes: plano genérico = seq scan).
  IF p_since IS NULL THEN
    v_src := 'SELECT c.* FROM public.whatsapp_conversations c
              WHERE c.last_message_at > now() - interval ''14 days''
                AND ($1 IS NULL OR c.whatsapp_number_id = $1)';
  ELSE
    v_src := 'SELECT c.* FROM public.whatsapp_conversations c
              WHERE c.updated_at > $3
                AND c.last_message_at > now() - interval ''14 days''
                AND ($1 IS NULL OR c.whatsapp_number_id = $1)';
  END IF;
  RETURN QUERY EXECUTE
  'WITH src AS (' || v_src || '),
  base AS (
    SELECT s.*, (now() - interval ''14 days'') AS cutoff FROM src s
    WHERE NOT s.is_group OR public.wa_group_chat_state(s.phone, s.whatsapp_number_id) = ''normal''
  ),
  r AS (
    SELECT b.phone,
      CASE WHEN $2 = false THEN b.nm_last_message ELSE b.last_message END AS last_message,
      CASE WHEN $2 = false THEN b.nm_last_message_at ELSE b.last_message_at END AS last_message_at,
      b.unread_count::bigint AS unread_count,
      CASE WHEN $2 = false THEN b.nm_last_direction ELSE b.last_direction END AS direction,
      b.is_group, b.whatsapp_number_id, b.sender_name,
      CASE WHEN $2 = false THEN b.nm_last_status ELSE b.last_status END AS status,
      COALESCE(CASE WHEN $2 = false THEN b.nm_last_outgoing_at > b.cutoff ELSE b.last_outgoing_at > b.cutoff END, false) AS has_outgoing,
      COALESCE(b.last_incoming_at > b.cutoff, false) AS has_incoming,
      b.channel,
      CASE WHEN $2 = false THEN false ELSE b.last_is_mass_dispatch END AS last_is_mass_dispatch,
      b.updated_at
    FROM base b
    WHERE $2 IS DISTINCT FROM false OR b.nm_last_message_at > b.cutoff
  ),
  r2 AS (
    SELECT r.*, ((r.last_is_mass_dispatch AND r.direction = ''outgoing'')
        OR (r.direction = ''outgoing'' AND NOT r.has_incoming AND (r.channel IS NULL OR r.channel NOT IN (''instagram'', ''messenger'')))) AS is_dispatch_only
    FROM r
  )
  SELECT r2.phone, r2.last_message, r2.last_message_at, r2.unread_count, r2.direction, r2.is_group, r2.whatsapp_number_id,
         r2.sender_name, r2.status, r2.has_outgoing, r2.is_dispatch_only, r2.channel, r2.has_incoming, r2.last_is_mass_dispatch, r2.updated_at
  FROM r2
  WHERE CASE WHEN $2 = true THEN r2.is_dispatch_only WHEN $2 = false THEN NOT r2.is_dispatch_only ELSE true END
  ORDER BY r2.last_message_at DESC, r2.phone, r2.whatsapp_number_id
  LIMIT 5000'
  USING p_number_id, p_dispatch_only, p_since;
END;
$function$;

DROP FUNCTION IF EXISTS public.get_conversations_since_v2(uuid,boolean,timestamptz);