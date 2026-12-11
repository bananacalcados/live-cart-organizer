CREATE OR REPLACE FUNCTION public.wa_conv_on_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_unread integer;
  v_new_unread integer;
  v_delta integer;
BEGIN
  -- Mudanças estruturais (telefone/instância/data/direção/mass): recalcula do zero.
  IF NEW.phone IS DISTINCT FROM OLD.phone
     OR NEW.whatsapp_number_id IS DISTINCT FROM OLD.whatsapp_number_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.direction IS DISTINCT FROM OLD.direction
     OR NEW.is_mass_dispatch IS DISTINCT FROM OLD.is_mass_dispatch THEN
    PERFORM public.wa_conv_rebuild(OLD.phone::text, OLD.whatsapp_number_id);
    IF NEW.phone IS DISTINCT FROM OLD.phone OR NEW.whatsapp_number_id IS DISTINCT FROM OLD.whatsapp_number_id THEN
      PERFORM public.wa_conv_rebuild(NEW.phone::text, NEW.whatsapp_number_id);
    END IF;
    RETURN NEW;
  END IF;

  v_old_unread := CASE WHEN OLD.direction::text = 'incoming' AND (OLD.status IS NULL OR OLD.status::text <> 'read') THEN 1 ELSE 0 END;
  v_new_unread := CASE WHEN NEW.direction::text = 'incoming' AND (NEW.status IS NULL OR NEW.status::text <> 'read') THEN 1 ELSE 0 END;
  v_delta := v_new_unread - v_old_unread;

  IF v_delta <> 0
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.message IS DISTINCT FROM OLD.message THEN
    UPDATE public.whatsapp_conversations c SET
      unread_count = GREATEST(0, c.unread_count + v_delta),
      last_status = CASE WHEN c.last_message_id = NEW.id THEN NEW.status::text ELSE c.last_status END,
      last_message = CASE WHEN c.last_message_id = NEW.id THEN NEW.message ELSE c.last_message END,
      nm_last_status = CASE WHEN c.nm_last_message_id = NEW.id THEN NEW.status::text ELSE c.nm_last_status END,
      nm_last_message = CASE WHEN c.nm_last_message_id = NEW.id THEN NEW.message ELSE c.nm_last_message END,
      updated_at = now()
    WHERE c.phone = NEW.phone::text
      AND c.instance_key = COALESCE(NEW.whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid)
      -- Só grava quando muda não lida ou a mensagem é a última da conversa (etapa 1, 11/12/2026).
      AND (v_delta <> 0 OR c.last_message_id = NEW.id OR c.nm_last_message_id = NEW.id);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'wa_conv_on_update failed: %', SQLERRM;
  RETURN NEW;
END;
$function$

;
CREATE OR REPLACE FUNCTION public.wa_conv_reconcile(p_since interval DEFAULT '14 days'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
BEGIN
  WITH m AS MATERIALIZED (
    SELECT wm.id, wm.phone::text AS phone, wm.whatsapp_number_id,
           COALESCE(wm.whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid) AS k,
           wm.message, wm.created_at, wm.direction::text AS direction, wm.status::text AS status,
           COALESCE(wm.is_mass_dispatch, false) AS mass, wm.channel, COALESCE(wm.is_group, false) AS is_group,
           wm.sender_name
    FROM public.whatsapp_messages wm
    WHERE wm.created_at > now() - p_since
  ),
  la AS (
    SELECT DISTINCT ON (phone, k) phone, k, whatsapp_number_id, id, message, created_at, direction, status, mass, channel
    FROM m ORDER BY phone, k, created_at DESC, id DESC
  ),
  ln AS (
    SELECT DISTINCT ON (phone, k) phone, k, id AS nm_id, message AS nm_message, created_at AS nm_at,
           direction AS nm_direction, status AS nm_status
    FROM m WHERE NOT mass ORDER BY phone, k, created_at DESC, id DESC
  ),
  ag AS (
    SELECT phone, k,
           bool_or(is_group) AS is_group,
           COUNT(*) FILTER (WHERE direction = 'incoming' AND (status IS NULL OR status <> 'read')
                              AND created_at > now() - interval '14 days')::int AS unread,
           MAX(created_at) FILTER (WHERE direction = 'incoming') AS last_in,
           MAX(created_at) FILTER (WHERE direction = 'outgoing') AS last_out,
           MAX(created_at) FILTER (WHERE direction = 'outgoing' AND NOT mass) AS nm_last_out
    FROM m GROUP BY phone, k
  ),
  sn AS (
    SELECT DISTINCT ON (phone, k) phone, k, sender_name
    FROM m WHERE direction = 'incoming' AND NULLIF(sender_name, '') IS NOT NULL
    ORDER BY phone, k, created_at DESC
  ),
  ins AS (
    INSERT INTO public.whatsapp_conversations AS c (
      phone, instance_key, whatsapp_number_id, is_group, channel, sender_name,
      last_message_id, last_message, last_message_at, last_direction, last_status, last_is_mass_dispatch,
      nm_last_message_id, nm_last_message, nm_last_message_at, nm_last_direction, nm_last_status,
      unread_count, last_incoming_at, last_outgoing_at, nm_last_outgoing_at, updated_at
    )
    SELECT la.phone, la.k, la.whatsapp_number_id, COALESCE(ag.is_group, false), la.channel, sn.sender_name,
           la.id, la.message, la.created_at, la.direction, la.status, la.mass,
           ln.nm_id, ln.nm_message, ln.nm_at, ln.nm_direction, ln.nm_status,
           COALESCE(ag.unread, 0), ag.last_in, ag.last_out, ag.nm_last_out, now()
    FROM la
    JOIN ag ON ag.phone = la.phone AND ag.k = la.k
    LEFT JOIN ln ON ln.phone = la.phone AND ln.k = la.k
    LEFT JOIN sn ON sn.phone = la.phone AND sn.k = la.k
    ON CONFLICT (phone, instance_key) DO UPDATE SET
      is_group = c.is_group OR EXCLUDED.is_group,
      channel = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.channel ELSE c.channel END,
      sender_name = COALESCE(EXCLUDED.sender_name, c.sender_name),
      last_message_id = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message_id ELSE c.last_message_id END,
      last_message = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message ELSE c.last_message END,
      last_direction = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_direction ELSE c.last_direction END,
      last_status = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_status ELSE c.last_status END,
      last_is_mass_dispatch = CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_is_mass_dispatch ELSE c.last_is_mass_dispatch END,
      last_message_at = GREATEST(c.last_message_at, EXCLUDED.last_message_at),
      nm_last_message_id = CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_message_id ELSE c.nm_last_message_id END,
      nm_last_message = CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_message ELSE c.nm_last_message END,
      nm_last_direction = CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_direction ELSE c.nm_last_direction END,
      nm_last_status = CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_status ELSE c.nm_last_status END,
      nm_last_message_at = GREATEST(c.nm_last_message_at, EXCLUDED.nm_last_message_at),
      unread_count = EXCLUDED.unread_count,
      last_incoming_at = GREATEST(c.last_incoming_at, EXCLUDED.last_incoming_at),
      last_outgoing_at = GREATEST(c.last_outgoing_at, EXCLUDED.last_outgoing_at),
      nm_last_outgoing_at = GREATEST(c.nm_last_outgoing_at, EXCLUDED.nm_last_outgoing_at),
      updated_at = now()
    WHERE (c.is_group,
        c.channel,
        c.sender_name,
        c.last_message_id,
        c.last_message,
        c.last_direction,
        c.last_status,
        c.last_is_mass_dispatch,
        c.last_message_at,
        c.nm_last_message_id,
        c.nm_last_message,
        c.nm_last_direction,
        c.nm_last_status,
        c.nm_last_message_at,
        c.unread_count,
        c.last_incoming_at,
        c.last_outgoing_at,
        c.nm_last_outgoing_at)
      IS DISTINCT FROM
      (c.is_group OR EXCLUDED.is_group,
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.channel ELSE c.channel END,
        COALESCE(EXCLUDED.sender_name, c.sender_name),
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message_id ELSE c.last_message_id END,
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_message ELSE c.last_message END,
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_direction ELSE c.last_direction END,
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_status ELSE c.last_status END,
        CASE WHEN EXCLUDED.last_message_at >= c.last_message_at THEN EXCLUDED.last_is_mass_dispatch ELSE c.last_is_mass_dispatch END,
        GREATEST(c.last_message_at, EXCLUDED.last_message_at),
        CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_message_id ELSE c.nm_last_message_id END,
        CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_message ELSE c.nm_last_message END,
        CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_direction ELSE c.nm_last_direction END,
        CASE WHEN EXCLUDED.nm_last_message_at IS NOT NULL AND EXCLUDED.nm_last_message_at >= COALESCE(c.nm_last_message_at, '-infinity'::timestamptz) THEN EXCLUDED.nm_last_status ELSE c.nm_last_status END,
        GREATEST(c.nm_last_message_at, EXCLUDED.nm_last_message_at),
        EXCLUDED.unread_count,
        GREATEST(c.last_incoming_at, EXCLUDED.last_incoming_at),
        GREATEST(c.last_outgoing_at, EXCLUDED.last_outgoing_at),
        GREATEST(c.nm_last_outgoing_at, EXCLUDED.nm_last_outgoing_at))
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_count FROM ins;
  RETURN v_count;
END;
$function$

;
