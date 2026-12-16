-- Disparo item 4 / FASE 1: arquivo de destinatários (vazio) + leituras principal+arquivo.
-- NÃO move nenhuma linha. Desfazer: docs/desempenho/backup/disparo_item4_DESFAZER.sql

-- 0) Guarda as definições anteriores
INSERT INTO public._backup_function_defs(name, saved_at, def)
SELECT p.proname || '@2026-12-16-disparo-item4', now(), pg_get_functiondef(p.oid)
FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  AND p.proname IN ('recalculate_lead_temperature','simulate_classificacao_disparo','dispatch_tracking_funnel','dispatch_clicked_not_bought','shadow_report_period');
INSERT INTO public._backup_function_defs(name, saved_at, def)
SELECT 'view:' || c.relname || '@2026-12-16-disparo-item4', now(),
       'CREATE OR REPLACE VIEW public.' || c.relname || coalesce(' WITH (' || array_to_string(c.reloptions, ', ') || ')', '') || ' AS ' || pg_get_viewdef(c.oid, true)
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
  AND c.relname IN ('campaign_shadow_report_v','marketing_envios_globais','shadow_report_period');

-- 1) Tabela de arquivo: mesmas colunas, só service_role, sem gatilhos, fora do realtime
CREATE TABLE public.dispatch_recipients_archive (LIKE public.dispatch_recipients INCLUDING DEFAULTS);
ALTER TABLE public.dispatch_recipients_archive
  ADD CONSTRAINT dispatch_recipients_archive_pkey PRIMARY KEY (id),
  ADD CONSTRAINT dispatch_recipients_archive_dispatch_id_fkey FOREIGN KEY (dispatch_id) REFERENCES public.dispatch_history(id) ON DELETE CASCADE;
CREATE INDEX idx_dispatch_recipients_archive_dispatch ON public.dispatch_recipients_archive (dispatch_id, created_at, id);
CREATE INDEX idx_dispatch_recipients_archive_suffix ON public.dispatch_recipients_archive ((right(regexp_replace(phone, '\D', '', 'g'), 8)), (COALESCE(sent_at, created_at)) DESC);
REVOKE ALL ON public.dispatch_recipients_archive FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.dispatch_recipients_archive TO service_role;
ALTER TABLE public.dispatch_recipients_archive ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.dispatch_recipients_archive IS
  'Arquivo de dispatch_recipients (disparos encerrados há mais de 90 dias). Só service_role; telas leem pelas funções dispatch_recipients_page/_count/_by_suffix. Uma linha vive na principal OU no arquivo, nunca nas duas (movimento em uma única transação).';

-- 2) Visão interna principal + arquivo (sem acesso para usuário; usada só por funções/visões do servidor)
CREATE VIEW public.dispatch_recipients_all WITH (security_invoker = on) AS
SELECT id, dispatch_id, phone, recipient_name, status, message_wamid, created_at, lease_until, worker_id, attempts, last_error, sent_at, unified_customer_id, override_reason, template_category_at_send, unit_cost_at_send, provider_at_send, shadow_mode, error_code, fallback_provider, fallback_at, tracking_code FROM public.dispatch_recipients
UNION ALL
SELECT id, dispatch_id, phone, recipient_name, status, message_wamid, created_at, lease_until, worker_id, attempts, last_error, sent_at, unified_customer_id, override_reason, template_category_at_send, unit_cost_at_send, provider_at_send, shadow_mode, error_code, fallback_provider, fallback_at, tracking_code FROM public.dispatch_recipients_archive;
REVOKE ALL ON public.dispatch_recipients_all FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dispatch_recipients_all TO service_role;
COMMENT ON VIEW public.dispatch_recipients_all IS 'Leitura interna de destinatários: principal + arquivo. Sem grant para anon/authenticated.';

-- 3) Quem pode ler disparo antigo: equipe, service_role ou sessão direta do servidor (cron)
CREATE FUNCTION public._dispatch_archive_can_read() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
  SELECT auth.role() IS NULL OR auth.role() = 'service_role' OR public.is_team_member(auth.uid())
$fn$;
REVOKE ALL ON FUNCTION public._dispatch_archive_can_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dispatch_archive_can_read() TO authenticated, service_role;

-- 4) Leituras para as telas e rotinas (principal + arquivo, sem duplicar)
CREATE FUNCTION public.dispatch_recipients_page(
  p_dispatch_id uuid, p_after_created_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 1000, p_statuses text[] DEFAULT NULL)
RETURNS TABLE(id uuid, dispatch_id uuid, phone text, recipient_name text, status text, message_wamid text,
              created_at timestamptz, sent_at timestamptz, last_error text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
#variable_conflict use_column
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 1000), 1), 1000);
  v_aid uuid := coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid);
BEGIN
  IF NOT public._dispatch_archive_can_read() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT u.id, u.dispatch_id, u.phone, u.recipient_name, u.status, u.message_wamid, u.created_at, u.sent_at, u.last_error
  FROM (
    (SELECT m.id, m.dispatch_id, m.phone, m.recipient_name, m.status, m.message_wamid, m.created_at, m.sent_at, m.last_error
       FROM public.dispatch_recipients m
      WHERE m.dispatch_id = p_dispatch_id
        AND (p_statuses IS NULL OR m.status = ANY (p_statuses))
        AND (p_after_created_at IS NULL OR (m.created_at, m.id) > (p_after_created_at, v_aid))
      ORDER BY m.created_at, m.id LIMIT v_lim)
    UNION ALL
    (SELECT a.id, a.dispatch_id, a.phone, a.recipient_name, a.status, a.message_wamid, a.created_at, a.sent_at, a.last_error
       FROM public.dispatch_recipients_archive a
      WHERE a.dispatch_id = p_dispatch_id
        AND (p_statuses IS NULL OR a.status = ANY (p_statuses))
        AND (p_after_created_at IS NULL OR (a.created_at, a.id) > (p_after_created_at, v_aid))
        AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients m2 WHERE m2.id = a.id)
      ORDER BY a.created_at, a.id LIMIT v_lim)
  ) u
  ORDER BY u.created_at, u.id LIMIT v_lim;
END $fn$;

CREATE FUNCTION public.dispatch_recipients_count(p_dispatch_id uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF NOT public._dispatch_archive_can_read() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT count(*) FROM public.dispatch_recipients m WHERE m.dispatch_id = p_dispatch_id)
       + (SELECT count(*) FROM public.dispatch_recipients_archive a WHERE a.dispatch_id = p_dispatch_id
            AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients m2 WHERE m2.id = a.id));
END $fn$;

CREATE FUNCTION public.dispatch_recipients_by_suffix(p_suffix8 text, p_limit integer DEFAULT 1000, p_offset integer DEFAULT 0)
RETURNS TABLE(dispatch_id uuid, status text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
#variable_conflict use_column
BEGIN
  IF NOT public._dispatch_archive_can_read() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF p_suffix8 IS NULL OR p_suffix8 !~ '^[0-9]{8}$' THEN RETURN; END IF;
  RETURN QUERY
  SELECT u.dispatch_id, u.status, u.created_at
  FROM (
    SELECT m.id, m.dispatch_id, m.status, m.created_at
      FROM public.dispatch_recipients m
     WHERE m.phone ILIKE '%' || p_suffix8
    UNION ALL
    SELECT a.id, a.dispatch_id, a.status, a.created_at
      FROM public.dispatch_recipients_archive a
     WHERE right(regexp_replace(a.phone, '\D', '', 'g'), 8) = p_suffix8
       AND a.phone ILIKE '%' || p_suffix8
       AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients m2 WHERE m2.id = a.id)
  ) u
  ORDER BY u.created_at DESC, u.id
  LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000) OFFSET greatest(coalesce(p_offset, 0), 0);
END $fn$;

-- Parte arquivada dos envios, para a visão marketing_envios_globais (que roda com a permissão de quem lê)
CREATE FUNCTION public.dispatch_recipients_archive_sent()
RETURNS TABLE(dispatch_id uuid, phone text, enviado_em timestamptz, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $fn$
  SELECT a.dispatch_id, a.phone, COALESCE(a.sent_at, a.created_at), a.status
  FROM public.dispatch_recipients_archive a
  WHERE a.status = ANY (ARRAY['sent','delivered','read'])
    AND public._dispatch_archive_can_read()
$fn$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.dispatch_recipients_page(uuid, timestamptz, uuid, integer, text[])',
    'public.dispatch_recipients_count(uuid)',
    'public.dispatch_recipients_by_suffix(text, integer, integer)',
    'public.dispatch_recipients_archive_sent()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $g$;

-- 5) Classificação (365 dias), funil e relatórios passam a ler principal + arquivo

CREATE OR REPLACE FUNCTION public.recalculate_lead_temperature()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_updated integer := 0;
  v_started timestamptz := clock_timestamp();
  v_counts jsonb;
  v_counts_disp jsonb;
  v_silence_threshold integer;
BEGIN
  SELECT COALESCE(silencio_threshold_ignorados, 4) INTO v_silence_threshold
  FROM public.dispatch_touch_limits WHERE classificacao = 'silencio';
  IF v_silence_threshold IS NULL THEN v_silence_threshold := 4; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _lead_sig (
    suffix8 text PRIMARY KEY,
    last_reply_at timestamptz,
    last_read_at timestamptz,
    dispatch_total integer,
    dispatch_reacted integer,
    funnel_last_at timestamptz,
    consecutive_ignored integer
  ) ON COMMIT DROP;
  TRUNCATE _lead_sig;

  INSERT INTO _lead_sig (suffix8, last_reply_at)
  SELECT right(regexp_replace(phone,'\D','','g'),8), max(created_at)
  FROM whatsapp_messages
  WHERE direction='incoming' AND created_at > now() - interval '180 days' AND phone IS NOT NULL
  GROUP BY 1
  ON CONFLICT (suffix8) DO UPDATE SET last_reply_at = EXCLUDED.last_reply_at;

  INSERT INTO _lead_sig (suffix8, last_read_at, dispatch_total, dispatch_reacted)
  SELECT right(regexp_replace(phone,'\D','','g'),8),
    max(sent_at) FILTER (WHERE status='read'),
    count(*) FILTER (WHERE status IN ('sent','delivered','read','failed')),
    count(*) FILTER (WHERE status='read')
  FROM dispatch_recipients_all
  WHERE phone IS NOT NULL AND COALESCE(sent_at, created_at) > now() - interval '365 days'
  GROUP BY 1
  ON CONFLICT (suffix8) DO UPDATE SET
    last_read_at=EXCLUDED.last_read_at,
    dispatch_total=EXCLUDED.dispatch_total,
    dispatch_reacted=EXCLUDED.dispatch_reacted;

  INSERT INTO _lead_sig (suffix8, funnel_last_at)
  SELECT suffix8, max(created_at) FROM (
    SELECT right(regexp_replace(phone,'\D','','g'),8) suffix8, created_at FROM lp_leads    WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
    UNION ALL
    SELECT right(regexp_replace(phone,'\D','','g'),8), created_at         FROM event_leads WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
    UNION ALL
    SELECT right(regexp_replace(phone,'\D','','g'),8), created_at         FROM ad_leads    WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
  ) f GROUP BY 1
  ON CONFLICT (suffix8) DO UPDATE SET funnel_last_at=EXCLUDED.funnel_last_at;

  WITH anchors AS (
    SELECT cu.phone_suffix8 AS suffix8,
      GREATEST(
        COALESCE(s.last_reply_at,'epoch'::timestamptz),
        COALESCE(s.last_read_at,'epoch'::timestamptz),
        COALESCE(cu.last_purchase_at,'epoch'::timestamptz)
      ) AS anchor_at
    FROM customers_unified cu
    LEFT JOIN _lead_sig s ON s.suffix8=cu.phone_suffix8
    WHERE cu.phone_suffix8 IS NOT NULL AND cu.merged_into_id IS NULL
  ),
  streak AS (
    SELECT right(regexp_replace(dr.phone,'\D','','g'),8) AS suffix8, count(*) AS ignored_after
    FROM dispatch_recipients_all dr
    JOIN anchors a ON a.suffix8=right(regexp_replace(dr.phone,'\D','','g'),8)
    WHERE dr.phone IS NOT NULL AND dr.status IN ('sent','delivered')
      AND COALESCE(dr.sent_at,dr.created_at) > a.anchor_at
      AND COALESCE(dr.sent_at,dr.created_at) > now() - interval '365 days'
    GROUP BY 1
  )
  UPDATE _lead_sig ls SET consecutive_ignored=st.ignored_after
  FROM streak st WHERE ls.suffix8=st.suffix8;

  WITH calc AS (
    SELECT cu.id, cu.tags AS old_tags, cu.total_orders, cu.last_purchase_at,
      s.last_reply_at, s.last_read_at,
      COALESCE(s.dispatch_total,0)   AS d_total,
      COALESCE(s.dispatch_reacted,0) AS d_reacted,
      COALESCE(s.consecutive_ignored,0) AS d_ign_streak,
      s.funnel_last_at,
      GREATEST(s.last_reply_at, s.last_read_at) AS last_eng_at,
      CASE
        WHEN s.last_reply_at IS NOT NULL AND (s.last_read_at IS NULL OR s.last_reply_at >= s.last_read_at) THEN 'replied'
        WHEN s.last_read_at  IS NOT NULL THEN 'read'
        WHEN COALESCE(s.dispatch_total,0) > 0 THEN 'delivered'
        ELSE 'none'
      END AS last_eng_type
    FROM customers_unified cu
    LEFT JOIN _lead_sig s ON s.suffix8=cu.phone_suffix8
    WHERE cu.phone_suffix8 IS NOT NULL AND cu.merged_into_id IS NULL
  ),
  scored AS (
    SELECT c.*, GREATEST(0, d_total - d_reacted) AS d_ignored,
      CASE
        WHEN last_reply_at >= now() - interval '15 days' OR funnel_last_at >= now() - interval '7 days' THEN 'muito_quente'
        WHEN last_reply_at >= now() - interval '45 days' OR last_read_at >= now() - interval '30 days' OR funnel_last_at >= now() - interval '30 days' THEN 'quente'
        WHEN last_read_at  >= now() - interval '90 days' OR last_reply_at >= now() - interval '90 days' THEN 'morno'
        WHEN d_total >= 3 AND d_reacted = 0 THEN 'inerte'
        WHEN d_total > 0 THEN 'frio'
        ELSE 'frio'
      END AS temp,
      CASE
        WHEN last_purchase_at >= now() - interval '90 days'
             OR last_reply_at >= now() - interval '30 days'
          THEN 'quente'
        WHEN (last_purchase_at >= now() - interval '180 days' AND last_purchase_at < now() - interval '90 days')
             OR (COALESCE(total_orders,0) = 0 AND funnel_last_at >= now() - interval '60 days')
             OR (last_read_at >= now() - interval '30 days'
                 AND (last_purchase_at IS NULL OR last_purchase_at < now() - interval '90 days'))
          THEN 'morno'
        WHEN d_ign_streak >= v_silence_threshold
             AND (last_purchase_at IS NULL OR last_purchase_at < now() - interval '180 days')
             AND (last_reply_at    IS NULL OR last_reply_at    < now() - interval '90 days')
          THEN CASE
                 WHEN COALESCE(total_orders,0) > 0 OR last_purchase_at IS NOT NULL
                   THEN 'silencio_reativavel'
                 ELSE 'silencio_puro'
               END
        ELSE 'frio'
      END AS disp
    FROM calc c
  ),
  tagged AS (
    SELECT id, last_eng_at, last_eng_type, d_total, d_reacted, d_ignored, d_ign_streak, temp, disp,
      (
        COALESCE(ARRAY(
          SELECT t FROM unnest(COALESCE(old_tags, ARRAY[]::text[])) t
          WHERE t NOT LIKE 'engaja:%' AND t NOT LIKE 'lead:%' AND t NOT LIKE 'cliente:%'
            AND t NOT LIKE 'convertido:%' AND t <> 'bloqueou'
        ), ARRAY[]::text[])
        ||
        ARRAY[
          CASE last_eng_type
            WHEN 'replied' THEN 'engaja:responde'
            WHEN 'read'    THEN 'engaja:le'
            WHEN 'delivered' THEN 'engaja:ignora'
            ELSE NULL END,
          CASE
            WHEN total_orders > 0 AND temp IN ('muito_quente','quente') THEN 'cliente:ativo'
            WHEN total_orders > 0 AND temp = 'morno' THEN 'cliente:em_risco'
            WHEN total_orders > 0 AND temp IN ('frio','inerte') THEN 'cliente:perdido'
            WHEN total_orders = 0 AND temp IN ('muito_quente','quente') THEN 'lead:reativo'
            WHEN total_orders = 0 THEN 'lead:novo'
            ELSE NULL END
        ]::text[]
      ) AS new_tags
    FROM scored
  )
  UPDATE customers_unified cu SET
    lead_temperature = t.temp,
    last_engagement_at = t.last_eng_at,
    last_engagement_type = t.last_eng_type,
    dispatch_total_count = t.d_total,
    dispatch_reacted_count = t.d_reacted,
    dispatch_ignored_count = t.d_ignored,
    temperature_updated_at = now(),
    tags = ARRAY(SELECT DISTINCT x FROM unnest(t.new_tags) x WHERE x IS NOT NULL),
    classificacao_disparo = t.disp,
    classificacao_disparo_updated_at = now(),
    dispatch_consecutive_ignored = t.d_ign_streak
  FROM tagged t WHERE cu.id = t.id AND cu.merged_into_id IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  SELECT jsonb_object_agg(lead_temperature, cnt) INTO v_counts FROM (
    SELECT lead_temperature, count(*) cnt FROM customers_unified WHERE lead_temperature IS NOT NULL AND merged_into_id IS NULL GROUP BY 1
  ) x;
  SELECT jsonb_object_agg(classificacao_disparo, cnt) INTO v_counts_disp FROM (
    SELECT classificacao_disparo, count(*) cnt FROM customers_unified WHERE classificacao_disparo IS NOT NULL AND merged_into_id IS NULL GROUP BY 1
  ) y;

  RETURN jsonb_build_object(
    'updated', v_updated,
    'segments', COALESCE(v_counts,'{}'::jsonb),
    'classificacao_disparo', COALESCE(v_counts_disp,'{}'::jsonb),
    'silence_threshold', v_silence_threshold,
    'duration_ms', extract(millisecond FROM clock_timestamp() - v_started)::int
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.simulate_classificacao_disparo()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_result jsonb;
  v_silence_threshold integer;
BEGIN
  SELECT COALESCE(silencio_threshold_ignorados, 4) INTO v_silence_threshold
  FROM public.dispatch_touch_limits WHERE classificacao='silencio';
  IF v_silence_threshold IS NULL THEN v_silence_threshold := 4; END IF;

  WITH sig AS (
    SELECT right(regexp_replace(phone,'\D','','g'),8) AS suffix8, max(created_at) AS last_reply_at
    FROM whatsapp_messages WHERE direction='incoming' AND phone IS NOT NULL AND created_at > now() - interval '180 days'
    GROUP BY 1
  ),
  reads AS (
    SELECT right(regexp_replace(phone,'\D','','g'),8) AS suffix8,
      max(sent_at) FILTER (WHERE status='read') AS last_read_at
    FROM dispatch_recipients_all WHERE phone IS NOT NULL AND COALESCE(sent_at,created_at) > now() - interval '365 days'
    GROUP BY 1
  ),
  funnel AS (
    SELECT suffix8, max(created_at) AS funnel_last_at FROM (
      SELECT right(regexp_replace(phone,'\D','','g'),8) suffix8, created_at FROM lp_leads    WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
      UNION ALL
      SELECT right(regexp_replace(phone,'\D','','g'),8), created_at         FROM event_leads WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
      UNION ALL
      SELECT right(regexp_replace(phone,'\D','','g'),8), created_at         FROM ad_leads    WHERE phone IS NOT NULL AND created_at > now() - interval '90 days'
    ) f GROUP BY 1
  ),
  anchors AS (
    SELECT cu.id, cu.phone_suffix8 AS suffix8, cu.total_orders, cu.last_purchase_at,
      sig.last_reply_at, reads.last_read_at, funnel.funnel_last_at,
      GREATEST(
        COALESCE(sig.last_reply_at,'epoch'::timestamptz),
        COALESCE(reads.last_read_at,'epoch'::timestamptz),
        COALESCE(cu.last_purchase_at,'epoch'::timestamptz)
      ) AS anchor_at
    FROM customers_unified cu
    LEFT JOIN sig    ON sig.suffix8=cu.phone_suffix8
    LEFT JOIN reads  ON reads.suffix8=cu.phone_suffix8
    LEFT JOIN funnel ON funnel.suffix8=cu.phone_suffix8
    WHERE cu.phone_suffix8 IS NOT NULL
  ),
  streaks AS (
    SELECT a.id, count(dr.id) AS d_ign_streak
    FROM anchors a
    LEFT JOIN dispatch_recipients_all dr
      ON dr.phone IS NOT NULL
     AND right(regexp_replace(dr.phone,'\D','','g'),8)=a.suffix8
     AND dr.status IN ('sent','delivered')
     AND COALESCE(dr.sent_at,dr.created_at) > a.anchor_at
     AND COALESCE(dr.sent_at,dr.created_at) > now() - interval '365 days'
    GROUP BY a.id
  ),
  classed AS (
    SELECT a.id,
      CASE
        WHEN COALESCE(s.d_ign_streak,0) >= v_silence_threshold
             AND (a.last_purchase_at IS NULL OR a.last_purchase_at < now() - interval '180 days')
             AND (a.last_reply_at    IS NULL OR a.last_reply_at    < now() - interval '90 days')
          THEN 'silencio'
        WHEN a.last_purchase_at >= now() - interval '90 days'
             OR a.last_reply_at  >= now() - interval '30 days'
          THEN 'quente'
        WHEN (a.last_purchase_at >= now() - interval '180 days' AND a.last_purchase_at < now() - interval '90 days')
             OR (COALESCE(a.total_orders,0)=0 AND a.funnel_last_at >= now() - interval '60 days')
             OR (a.last_read_at >= now() - interval '30 days'
                 AND (a.last_purchase_at IS NULL OR a.last_purchase_at < now() - interval '90 days'))
          THEN 'morno'
        ELSE 'frio'
      END AS disp
    FROM anchors a
    LEFT JOIN streaks s ON s.id=a.id
  )
  SELECT jsonb_build_object(
    'silence_threshold', v_silence_threshold,
    'total', (SELECT count(*) FROM classed),
    'por_classe', COALESCE(
      (SELECT jsonb_object_agg(disp,cnt) FROM (SELECT disp, count(*) cnt FROM classed GROUP BY 1) x),
      '{}'::jsonb),
    'gerado_em', now()
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_tracking_funnel(p_dispatch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v jsonb;
BEGIN
  IF NOT _dispatch_can_read() THEN RAISE EXCEPTION 'forbidden'; END IF;
  WITH acc AS (
    SELECT id, registered_at, order_ids FROM live_selfservice_accesses WHERE metadata->>'dispatch_id' = p_dispatch_id::text
  ), ord AS (
    SELECT o.id, o.is_paid, o.stage, bc_order_total(o.products, o.discount_type, o.discount_value) - coalesce(o.cashback_amount, 0) AS net
    FROM orders o WHERE o.dispatch_id = p_dispatch_id
       OR o.id IN (SELECT unnest(order_ids) FROM acc)
  )
  SELECT jsonb_build_object(
    'tracked', (SELECT count(*) FROM dispatch_recipients_all WHERE dispatch_id = p_dispatch_id AND tracking_code IS NOT NULL),
    'sent', (SELECT count(*) FROM dispatch_recipients_all WHERE dispatch_id = p_dispatch_id AND status IN ('sent','delivered','read')),
    'delivered', (SELECT count(*) FROM dispatch_recipients_all WHERE dispatch_id = p_dispatch_id AND status IN ('delivered','read')),
    'clicks_total', (SELECT count(*) FROM dispatch_link_clicks WHERE dispatch_id = p_dispatch_id),
    'clicks_unique', (SELECT count(DISTINCT recipient_id) FROM dispatch_link_clicks WHERE dispatch_id = p_dispatch_id),
    'registrations', (SELECT count(*) FROM acc WHERE registered_at IS NOT NULL),
    'orders', (SELECT count(*) FROM ord WHERE stage IS DISTINCT FROM 'cancelled'),
    'paid', (SELECT count(*) FROM ord WHERE is_paid),
    'revenue', (SELECT coalesce(round(sum(greatest(net,0)), 2), 0) FROM ord WHERE is_paid)
  ) INTO v;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.dispatch_clicked_not_bought(p_dispatch_id uuid, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
 RETURNS TABLE(phone text, recipient_name text, first_clicked_at timestamp with time zone, clicks bigint, registered boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT _dispatch_can_read() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
  WITH c AS (
    SELECT recipient_id, min(clicked_at) AS first_at, count(*) AS n FROM dispatch_link_clicks WHERE dispatch_id = p_dispatch_id GROUP BY recipient_id
  ), acc AS (
    SELECT (metadata->>'dispatch_recipient_id')::uuid AS rid, bool_or(registered_at IS NOT NULL) AS reg, array_agg(DISTINCT oid) FILTER (WHERE oid IS NOT NULL) AS oids
    FROM live_selfservice_accesses LEFT JOIN LATERAL unnest(order_ids) oid ON true
    WHERE metadata->>'dispatch_id' = p_dispatch_id::text GROUP BY 1
  ), paid AS (
    SELECT DISTINCT coalesce(o.dispatch_recipient_id, acc.rid) AS rid FROM orders o
    LEFT JOIN acc ON o.id = ANY(acc.oids)
    WHERE o.is_paid AND (o.dispatch_id = p_dispatch_id OR acc.rid IS NOT NULL)
  )
  SELECT dr.phone, dr.recipient_name, c.first_at, c.n, coalesce(acc.reg, false)
  FROM c JOIN dispatch_recipients_all dr ON dr.id = c.recipient_id
  LEFT JOIN acc ON acc.rid = c.recipient_id
  WHERE c.recipient_id NOT IN (SELECT rid FROM paid WHERE rid IS NOT NULL)
  ORDER BY c.first_at
  LIMIT least(greatest(coalesce(p_limit, 200), 1), 200) OFFSET greatest(coalesce(p_offset, 0), 0);
END $function$;

CREATE OR REPLACE FUNCTION public.shadow_report_period(p_since timestamp with time zone DEFAULT (now() - '7 days'::interval), p_until timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_out jsonb;
BEGIN
  WITH per_queue AS (
    SELECT 'campanha_envios'::text AS queue, ce.shadow_mode, ce.unit_cost_at_send AS cost, ce.created_at AS at_ts
    FROM public.campanha_envios ce WHERE ce.created_at BETWEEN p_since AND p_until
    UNION ALL
    SELECT 'live_campaign_dispatches', lcd.shadow_mode, lcd.unit_cost_at_send, lcd.created_at
    FROM public.live_campaign_dispatches lcd WHERE lcd.created_at BETWEEN p_since AND p_until
    UNION ALL
    SELECT 'mass_dispatch_targets', mdt.shadow_mode, mdt.unit_cost_at_send, mdt.created_at
    FROM public.mass_dispatch_targets mdt WHERE mdt.created_at BETWEEN p_since AND p_until
    UNION ALL
    SELECT 'automation_dispatch_sent', ads.shadow_mode, ads.unit_cost_at_send, ads.sent_at
    FROM public.automation_dispatch_sent ads WHERE ads.sent_at BETWEEN p_since AND p_until
    UNION ALL
    SELECT 'dispatch_recipients', dr.shadow_mode, dr.unit_cost_at_send, dr.created_at
    FROM public.dispatch_recipients_all dr WHERE dr.created_at BETWEEN p_since AND p_until
  )
  SELECT jsonb_build_object(
    'since', p_since, 'until', p_until,
    'by_queue', COALESCE(jsonb_agg(row_to_json(x)), '[]'::jsonb)
  ) INTO v_out
  FROM (
    SELECT
      queue,
      count(*)::int AS total,
      count(*) FILTER (WHERE shadow_mode)::int AS in_shadow,
      count(*) FILTER (WHERE NOT shadow_mode)::int AS in_enforcement,
      COALESCE(sum(cost), 0)::numeric(14,4) AS cost_brl
    FROM per_queue GROUP BY queue
    ORDER BY queue
  ) x;
  RETURN v_out;
END;
$function$;

CREATE OR REPLACE VIEW public.campaign_shadow_report_v AS
 WITH per_queue AS (
         SELECT 'campanha_envios'::text AS queue,
            ce.shadow_mode,
            ce.provider_at_send AS provider,
            ce.template_category_at_send AS category,
            ce.unit_cost_at_send AS cost,
            ce.created_at AS at_ts,
            ce.phone_suffix8
           FROM campanha_envios ce
        UNION ALL
         SELECT 'live_campaign_dispatches'::text,
            lcd.shadow_mode,
            lcd.provider_at_send,
            lcd.template_category_at_send,
            lcd.unit_cost_at_send,
            lcd.created_at,
            "right"(regexp_replace(lcd.phone, '\D'::text, ''::text, 'g'::text), 8) AS "right"
           FROM live_campaign_dispatches lcd
        UNION ALL
         SELECT 'mass_dispatch_targets'::text,
            mdt.shadow_mode,
            mdt.provider_at_send,
            mdt.template_category_at_send,
            mdt.unit_cost_at_send,
            mdt.created_at,
            mdt.phone_suffix8
           FROM mass_dispatch_targets mdt
        UNION ALL
         SELECT 'automation_dispatch_sent'::text,
            ads.shadow_mode,
            ads.provider_at_send,
            ads.template_category_at_send,
            ads.unit_cost_at_send,
            ads.sent_at,
            "right"(regexp_replace(ads.phone, '\D'::text, ''::text, 'g'::text), 8) AS "right"
           FROM automation_dispatch_sent ads
        UNION ALL
         SELECT 'dispatch_recipients'::text,
            dr.shadow_mode,
            dr.provider_at_send,
            dr.template_category_at_send,
            dr.unit_cost_at_send,
            dr.created_at,
            "right"(regexp_replace(dr.phone, '\D'::text, ''::text, 'g'::text), 8) AS "right"
           FROM dispatch_recipients_all dr
        )
 SELECT queue,
    provider,
    category,
    shadow_mode,
    (count(*))::integer AS total_inserted,
    (count(*) FILTER (WHERE shadow_mode))::integer AS in_shadow,
    (count(*) FILTER (WHERE (NOT shadow_mode)))::integer AS in_enforcement,
    (COALESCE(sum(cost), (0)::numeric))::numeric(14,4) AS cost_total_brl,
    min(at_ts) AS first_at,
    max(at_ts) AS last_at
   FROM per_queue
  GROUP BY queue, provider, category, shadow_mode;

CREATE OR REPLACE VIEW public.shadow_report_period AS
 WITH cycle AS (
         SELECT shadow_cycle_state.id AS cycle_id,
            shadow_cycle_state.started_at
           FROM shadow_cycle_state
          WHERE (shadow_cycle_state.closed_at IS NULL)
          ORDER BY shadow_cycle_state.started_at DESC
         LIMIT 1
        ), sends AS (
         SELECT 'dispatch_recipients'::text AS fila,
            dr.shadow_mode,
            dr.status,
            (dr.status = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text])) AS delivered,
            dr.sent_at AS at_ts
           FROM dispatch_recipients_all dr,
            cycle
          WHERE (dr.created_at >= cycle.started_at)
        UNION ALL
         SELECT 'campanha_envios'::text,
            ce.shadow_mode,
            ce.status,
            (ce.status = ANY (ARRAY['enviado'::text, 'entregue'::text, 'lido'::text])),
            ce.enviado_em
           FROM campanha_envios ce,
            cycle
          WHERE (ce.created_at >= cycle.started_at)
        UNION ALL
         SELECT 'live_campaign_dispatches'::text,
            lcd.shadow_mode,
            lcd.status,
            (lcd.status = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text])),
            lcd.sent_at
           FROM live_campaign_dispatches lcd,
            cycle
          WHERE (lcd.created_at >= cycle.started_at)
        UNION ALL
         SELECT 'mass_dispatch_targets'::text,
            mdt.shadow_mode,
            mdt.status,
            (mdt.status = 'sent'::text),
            mdt.sent_at
           FROM mass_dispatch_targets mdt,
            cycle
          WHERE (mdt.created_at >= cycle.started_at)
        )
 SELECT fila,
    count(*) FILTER (WHERE shadow_mode) AS shadow_inserted,
    count(*) FILTER (WHERE (shadow_mode AND delivered)) AS shadow_delivered,
    count(*) FILTER (WHERE (NOT shadow_mode)) AS enforced_inserted,
    count(*) FILTER (WHERE ((NOT shadow_mode) AND delivered)) AS enforced_delivered,
    min(at_ts) AS first_send,
    max(at_ts) AS last_send
   FROM sends
  GROUP BY fila;

CREATE OR REPLACE VIEW public.marketing_envios_globais WITH (security_invoker = on) AS
 SELECT 'campanha_carrossel'::text AS origem,
    (ce.campanha_id)::text AS origem_id,
    ce.phone,
    "right"(regexp_replace(COALESCE(ce.phone, ''::text), '\D'::text, ''::text, 'g'::text), 8) AS phone_suffix8,
    ce.enviado_em,
    ce.status
   FROM campanha_envios ce
  WHERE (ce.status = ANY (ARRAY['enviado'::text, 'entregue'::text, 'lido'::text]))
UNION ALL
 SELECT 'dispatch_recipients'::text AS origem,
    (dr.dispatch_id)::text AS origem_id,
    dr.phone,
    "right"(regexp_replace(COALESCE(dr.phone, ''::text), '\D'::text, ''::text, 'g'::text), 8) AS phone_suffix8,
    COALESCE(dr.sent_at, dr.created_at) AS enviado_em,
    dr.status
   FROM dispatch_recipients dr
  WHERE (dr.status = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text]))
UNION ALL
 SELECT 'dispatch_recipients'::text AS origem,
    (da.dispatch_id)::text AS origem_id,
    da.phone,
    "right"(regexp_replace(COALESCE(da.phone, ''::text), '\D'::text, ''::text, 'g'::text), 8) AS phone_suffix8,
    da.enviado_em,
    da.status
   FROM dispatch_recipients_archive_sent() da(dispatch_id, phone, enviado_em, status)
UNION ALL
 SELECT 'automation_dispatch_sent'::text AS origem,
    (ads.flow_id)::text AS origem_id,
    ads.phone,
    "right"(regexp_replace(COALESCE(ads.phone, ''::text), '\D'::text, ''::text, 'g'::text), 8) AS phone_suffix8,
    ads.sent_at AS enviado_em,
    'sent'::text AS status
   FROM automation_dispatch_sent ads;
