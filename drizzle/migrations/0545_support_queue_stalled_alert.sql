ALTER TABLE public.support_auto_suggestions ADD COLUMN IF NOT EXISTS queue_alert_at timestamptz;
ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS queue_alert_since timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.support_settings ADD COLUMN IF NOT EXISTS queue_alert_checked_at timestamptz;

CREATE OR REPLACE FUNCTION public.support_store_open_minutes(p_from timestamptz, p_to timestamptz)
RETURNS integer LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT coalesce(sum(greatest(0, extract(epoch FROM (least(p_to, w.c) - greatest(p_from, w.o))) / 60)), 0)::integer
  FROM (
    SELECT (g.d::date + time '09:00') AT TIME ZONE 'America/Sao_Paulo' AS o,
           (g.d::date + CASE extract(isodow FROM g.d) WHEN 6 THEN time '14:00' WHEN 7 THEN time '12:00' ELSE time '18:00' END) AT TIME ZONE 'America/Sao_Paulo' AS c
    FROM generate_series(
      (greatest(p_from, p_to - interval '15 days') AT TIME ZONE 'America/Sao_Paulo')::date::timestamp,
      (p_to AT TIME ZONE 'America/Sao_Paulo')::date::timestamp, interval '1 day') AS g(d)
  ) w
  WHERE p_to > p_from;
$$;
REVOKE ALL ON FUNCTION public.support_store_open_minutes(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_store_open_minutes(timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.support_queue_stalled_claim(p_limit integer DEFAULT 10)
RETURNS TABLE(id uuid, customer_name text, phone_last4 text, reason text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_since timestamptz; v_away jsonb; v_start timestamptz; v_end timestamptz; v_floor timestamptz; v_text text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  -- Uma verificação a cada 30 min, mesmo com a rotina rodando a cada minuto.
  UPDATE public.support_settings st SET queue_alert_checked_at = now()
   WHERE st.queue_alert_checked_at IS NULL OR st.queue_alert_checked_at < now() - interval '29 minutes'
   RETURNING st.queue_alert_since INTO v_since;
  IF v_since IS NULL THEN RETURN; END IF;

  SELECT a.value INTO v_away FROM public.app_settings a WHERE a.key = 'away_message';
  IF coalesce((v_away->>'enabled')::boolean, false) THEN
    BEGIN
      v_start := (v_away->>'starts_at')::timestamptz; v_end := (v_away->>'ends_at')::timestamptz;
    EXCEPTION WHEN others THEN v_start := NULL; v_end := NULL;
    END;
    -- Recesso em vigor: não alerta. Depois da volta, as 2h contam só a partir dela.
    IF v_start IS NOT NULL AND v_end IS NOT NULL AND now() >= v_start AND now() < v_end THEN RETURN; END IF;
    IF v_end IS NOT NULL AND v_end <= now() THEN v_floor := v_end; END IF;
    v_text := v_away->>'text';
  END IF;

  RETURN QUERY
  WITH c AS (
    SELECT s.id FROM public.support_auto_suggestions s
     WHERE s.status = 'nova' AND s.decision = 'fila' AND s.queue_alert_at IS NULL
       AND s.created_at >= greatest(v_since, now() - interval '7 days')
       AND s.created_at < now() - interval '2 hours'
       AND public.support_store_open_minutes(greatest(s.created_at, coalesce(v_floor, s.created_at)), now()) >= 120
       AND NOT EXISTS (
         SELECT 1 FROM public.whatsapp_messages m
          WHERE m.phone = s.phone AND m.whatsapp_number_id IS NOT DISTINCT FROM s.whatsapp_number_id
            AND m.created_at > s.created_at AND m.direction = 'outgoing'
            AND m.status IS DISTINCT FROM 'failed'
            AND (v_text IS NULL OR m.message IS DISTINCT FROM v_text))
     ORDER BY s.created_at
     LIMIT least(greatest(coalesce(p_limit, 10), 1), 20)
     FOR UPDATE OF s SKIP LOCKED)
  UPDATE public.support_auto_suggestions u SET queue_alert_at = now()
    FROM c WHERE u.id = c.id
  RETURNING u.id, u.customer_name, right(regexp_replace(u.phone, '\D', '', 'g'), 4), u.reason, u.created_at;
END $$;
REVOKE ALL ON FUNCTION public.support_queue_stalled_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_queue_stalled_claim(integer) TO service_role;