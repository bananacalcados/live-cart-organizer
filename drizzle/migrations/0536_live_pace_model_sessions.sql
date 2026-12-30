-- Ritmo da apresentação da live (30/12/2026): relógio por MODELO, avisos para a apresentadora, grade e cores por número.
-- Só acrescenta. Nada aqui roda sozinho: tudo é chamado pela tela nova. Marcação de produto, pedido, carrinho e overlay não mudam.

CREATE TABLE IF NOT EXISTS public.live_model_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL, -- sem chave estrangeira de propósito: criada com live no ar, não pode travar a tabela de eventos
  master_id uuid NOT NULL,
  model_name text,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  codes text[] NOT NULL DEFAULT '{}',
  alerts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.live_model_sessions IS 'Cada vez que a apresentadora fica num MODELO na live (da primeira cor até marcar cor de outro modelo), com os avisos de troca disparados. Gravada só por live_pace_sync/live_pace_alert.';
CREATE UNIQUE INDEX IF NOT EXISTS live_model_sessions_open_uq ON public.live_model_sessions (event_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS live_model_sessions_event_idx ON public.live_model_sessions (event_id, started_at);
REVOKE ALL ON public.live_model_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.live_model_sessions TO authenticated;
GRANT ALL ON public.live_model_sessions TO service_role;
ALTER TABLE public.live_model_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Equipe lê o ritmo da live" ON public.live_model_sessions;
CREATE POLICY "Equipe lê o ritmo da live" ON public.live_model_sessions
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

CREATE OR REPLACE FUNCTION public._live_pace_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  -- Sem usuário só chega aqui a chamada de serviço (anon não tem permissão de execução).
  SELECT auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager') OR public.has_module_access(auth.uid(), 'events')
$$;

-- Tempos gerais (admin). Vale em toda live sem ninguém ligar; "enabled" é só o desligar de emergência.
CREATE OR REPLACE FUNCTION public._live_pace_config() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT '{"enabled":true,"no_order_yellow":4,"no_order_red":6,"stalled_yellow":6,"stalled_red":10,"min_sizes":4,"sound":false}'::jsonb
    || COALESCE((SELECT a.value FROM public.app_settings a WHERE a.key = 'live_presenter_pace' AND jsonb_typeof(a.value) = 'object'), '{}'::jsonb)
$$;

-- Modelo inteiro: todas as cores com o código de cada uma e o estoque por número na loja de onde a live vende.
CREATE OR REPLACE FUNCTION public._live_model_info(p_event_id uuid, p_master uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH st AS (SELECT COALESCE((SELECT e.default_store_id FROM public.events e WHERE e.id = p_event_id), '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'::uuid) AS id),
  v AS (
    SELECT c.code, c.color, pv.size,
      COALESCE(
        CASE WHEN COALESCE(pv.gtin, '') <> '' THEN (SELECT sum(pp.stock) FROM public.pos_products pp, st WHERE pp.store_id = st.id AND pp.barcode = pv.gtin AND pp.barcode <> '') END,
        CASE WHEN COALESCE(pv.sku, '') <> '' THEN (SELECT sum(pp.stock) FROM public.pos_products pp, st WHERE pp.store_id = st.id AND pp.sku = pv.sku) END,
        0)::int AS stock
    FROM public.product_color_codes c
    JOIN public.product_variants pv ON pv.master_id = c.master_id AND lower(trim(COALESCE(pv.color, ''))) = lower(trim(COALESCE(c.color, '')))
    WHERE c.master_id = p_master AND pv.is_active AND pv.size IS NOT NULL
  ), per_code AS (
    SELECT c.code, c.color, COALESCE((SELECT jsonb_agg(jsonb_build_object('size', v.size, 'stock', GREATEST(v.stock, 0))
              ORDER BY CASE WHEN v.size ~ '^[0-9]+$' THEN v.size::int ELSE 999 END, v.size) FROM v WHERE v.code = c.code), '[]'::jsonb) AS sizes
    FROM public.product_color_codes c WHERE c.master_id = p_master
  )
  SELECT jsonb_build_object('master_id', m.id, 'name', m.name, 'shopify_product_id', NULLIF(regexp_replace(COALESCE(m.shopify_product_id, ''), '^.*/', ''), ''),
    'codes', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', p.code, 'color', p.color, 'sizes', p.sizes) ORDER BY p.code) FROM per_code p), '[]'::jsonb))
  FROM public.products_master m WHERE m.id = p_master
$$;

-- Sinal de pedido do modelo: comentário com CÓDIGO + TAMANHO (o mesmo que alimenta o "Por código") ou pedido criado com item do modelo.
CREATE OR REPLACE FUNCTION public._live_model_signals(p_event_id uuid, p_master uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE(at timestamptz, kind text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_codes text[]; v_shop text;
BEGIN
  SELECT array_agg(c.code) INTO v_codes FROM public.product_color_codes c WHERE c.master_id = p_master;
  SELECT NULLIF(regexp_replace(COALESCE(m.shopify_product_id, ''), '^.*/', ''), '') INTO v_shop FROM public.products_master m WHERE m.id = p_master;
  RETURN QUERY
  SELECT c.created_at, 'comentario'::text
    FROM public.live_comments c JOIN public.live_code_parse_log l ON l.comment_id = c.comment_id
   WHERE c.event_id = p_event_id AND c.created_at >= p_from AND (p_to IS NULL OR c.created_at < p_to)
     AND l.outcome IN ('created', 'updated') AND jsonb_typeof(l.parsed->'codes') = 'array' AND l.parsed->'codes' ?| COALESCE(v_codes, '{}'::text[])
     AND (jsonb_array_length(COALESCE(l.parsed->'sizes', '[]'::jsonb)) > 0 OR jsonb_array_length(COALESCE(l.parsed->'half_sizes', '[]'::jsonb)) > 0)
  UNION ALL
  SELECT o.created_at, 'pedido'::text
    FROM public.orders o
   WHERE o.event_id = p_event_id AND o.created_at >= p_from AND (p_to IS NULL OR o.created_at < p_to) AND jsonb_typeof(o.products) = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(o.products) it
                  WHERE it->>'erp_master_id' = p_master::text OR (v_shop IS NOT NULL AND it->>'id' LIKE 'gid://shopify/Product/' || v_shop || '-%'));
END $$;

-- Chamado a cada marcação (não por segundo): abre/fecha o período do MODELO e devolve o que a tela precisa para o relógio local.
-- O relógio começa na primeira cor do modelo e só zera quando entra cor de OUTRO modelo; outra cor do mesmo modelo só soma na lista.
CREATE OR REPLACE FUNCTION public.live_pace_sync(p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE cur record; o public.live_model_sessions%ROWTYPE; v_start timestamptz; v_codes text[]; v_now timestamptz := clock_timestamp(); v_sig jsonb := '[]'::jsonb;
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('live_pace:' || p_event_id::text, 0));
  SELECT l.code, l.shown_at, c.master_id INTO cur
    FROM public.live_shown_products l LEFT JOIN public.product_color_codes c ON c.code = l.code
   WHERE l.event_id = p_event_id AND l.is_current AND l.stopped_at IS NULL ORDER BY l.shown_at DESC LIMIT 1;
  SELECT * INTO o FROM public.live_model_sessions s WHERE s.event_id = p_event_id AND s.ended_at IS NULL;

  IF o.id IS NOT NULL AND (cur.master_id IS NULL OR cur.master_id <> o.master_id) THEN
    UPDATE public.live_model_sessions s
       SET ended_at = GREATEST(s.started_at, LEAST(v_now, COALESCE(cur.shown_at,
             (SELECT max(l.stopped_at) FROM public.live_shown_products l WHERE l.event_id = p_event_id AND l.stopped_at > o.started_at), v_now)))
     WHERE s.id = o.id;
    o := NULL;
  END IF;

  IF cur.master_id IS NOT NULL THEN
    IF o.id IS NULL THEN
      SELECT min(l.shown_at), array_agg(l.code ORDER BY l.shown_at) INTO v_start, v_codes
        FROM public.live_shown_products l JOIN public.product_color_codes c ON c.code = l.code
       WHERE l.event_id = p_event_id AND c.master_id = cur.master_id AND l.source = 'manual' AND l.shown_by IS DISTINCT FROM '__excluido__'
         AND l.shown_at > GREATEST(
           COALESCE((SELECT max(l2.shown_at) FROM public.live_shown_products l2 JOIN public.product_color_codes c2 ON c2.code = l2.code
                      WHERE l2.event_id = p_event_id AND l2.source = 'manual' AND c2.master_id <> cur.master_id), '-infinity'::timestamptz),
           COALESCE((SELECT max(s.ended_at) - interval '1 second' FROM public.live_model_sessions s WHERE s.event_id = p_event_id), '-infinity'::timestamptz));
      INSERT INTO public.live_model_sessions (event_id, master_id, model_name, started_at, codes)
      VALUES (p_event_id, cur.master_id, (SELECT m.name FROM public.products_master m WHERE m.id = cur.master_id),
              LEAST(v_now, COALESCE(v_start, cur.shown_at)), COALESCE(v_codes, ARRAY[cur.code]))
      ON CONFLICT DO NOTHING RETURNING * INTO o;
      IF o.id IS NULL THEN SELECT * INTO o FROM public.live_model_sessions s WHERE s.event_id = p_event_id AND s.ended_at IS NULL; END IF;
    ELSIF NOT (cur.code = ANY (o.codes)) THEN
      UPDATE public.live_model_sessions s SET codes = array_append(s.codes, cur.code) WHERE s.id = o.id RETURNING * INTO o;
    END IF;
  END IF;

  IF o.id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('at', g.at, 'kind', g.kind) ORDER BY g.at), '[]'::jsonb) INTO v_sig
      FROM (SELECT x.at, x.kind FROM public._live_model_signals(p_event_id, o.master_id, o.started_at, NULL) x ORDER BY x.at DESC LIMIT 300) g;
  END IF;
  RETURN jsonb_build_object('now', v_now, 'config', public._live_pace_config(), 'current_code', cur.code,
    'session', CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'master_id', o.master_id, 'started_at', o.started_at, 'codes', to_jsonb(o.codes), 'alerts', o.alerts) END,
    'model', CASE WHEN o.id IS NULL THEN NULL ELSE public._live_model_info(p_event_id, o.master_id) END,
    'signals', v_sig);
END $$;

-- Registro de cada aviso mostrado (para calibrar os tempos depois). Duas telas abertas não duplicam.
CREATE OR REPLACE FUNCTION public.live_pace_alert(p_session_id uuid, p_level text, p_kind text, p_minutes numeric, p_ref text DEFAULT '')
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n int;
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  IF p_level NOT IN ('amarelo', 'vermelho') OR p_kind NOT IN ('sem_pedido', 'parou') THEN RAISE EXCEPTION 'Aviso inválido.'; END IF;
  UPDATE public.live_model_sessions s
     SET alerts = s.alerts || jsonb_build_array(jsonb_build_object('level', p_level, 'kind', p_kind, 'at', clock_timestamp(),
           'minutes', round(LEAST(GREATEST(COALESCE(p_minutes, 0), 0), 600), 1), 'ref', left(COALESCE(p_ref, ''), 40)))
   WHERE s.id = p_session_id AND s.ended_at IS NULL AND jsonb_array_length(s.alerts) < 60
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.alerts) a
                      WHERE a->>'level' = p_level AND a->>'kind' = p_kind AND COALESCE(a->>'ref', '') = left(COALESCE(p_ref, ''), 40));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- "Cores no número" para outro modelo: acha pelo código da cor ou pelo nome.
CREATE OR REPLACE FUNCTION public.live_model_lookup(p_event_id uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_master uuid; v_q text := btrim(COALESCE(p_query, ''));
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  IF length(v_q) < 2 OR length(v_q) > 80 THEN RETURN NULL; END IF;
  SELECT c.master_id INTO v_master FROM public.product_color_codes c WHERE c.code = upper(regexp_replace(v_q, '[\s-]', '', 'g'));
  IF v_master IS NULL THEN
    SELECT c.master_id INTO v_master FROM public.search_product_code_keys(v_q, 1) k JOIN public.product_color_codes c ON c.code = k LIMIT 1;
  END IF;
  IF v_master IS NULL THEN RETURN NULL; END IF;
  RETURN public._live_model_info(p_event_id, v_master);
END $$;

-- Resumo no fim da live (só leitura): por modelo e os avisos disparados.
CREATE OR REPLACE FUNCTION public.live_pace_summary(p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  WITH s AS (
    SELECT x.id, x.master_id, x.model_name, x.started_at, COALESCE(x.ended_at, now()) AS fim, x.ended_at, x.codes, x.alerts,
           g.comentarios, g.pedidos_criados, g.primeiro,
           (SELECT min((a->>'at')::timestamptz) FROM jsonb_array_elements(x.alerts) a WHERE a->>'level' = 'vermelho') AS vermelho_em
      FROM (SELECT * FROM public.live_model_sessions z WHERE z.event_id = p_event_id ORDER BY z.started_at LIMIT 400) x
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE q.kind = 'comentario') AS comentarios, count(*) FILTER (WHERE q.kind = 'pedido') AS pedidos_criados, min(q.at) AS primeiro
          FROM public._live_model_signals(p_event_id, x.master_id, x.started_at, COALESCE(x.ended_at, now())) q) g
  ), per AS (
    SELECT s.*, GREATEST(s.comentarios, s.pedidos_criados) AS pedidos, EXTRACT(epoch FROM s.fim - s.started_at) / 60.0 AS minutos,
           CASE WHEN s.vermelho_em IS NULL THEN 0 ELSE GREATEST(EXTRACT(epoch FROM s.fim - s.vermelho_em) / 60.0, 0) END AS apos_vermelho
      FROM s
  )
  SELECT jsonb_build_object(
    'config', public._live_pace_config(),
    'totais', (SELECT jsonb_build_object('periodos', count(*), 'minutos', round(COALESCE(sum(p.minutos), 0)::numeric, 1),
        'minutos_sem_pedido', round(COALESCE(sum(p.minutos) FILTER (WHERE p.pedidos = 0), 0)::numeric, 1),
        'periodos_sem_pedido', count(*) FILTER (WHERE p.pedidos = 0), 'pedidos', COALESCE(sum(p.pedidos), 0),
        'minutos_apos_vermelho', round(COALESCE(sum(p.apos_vermelho), 0)::numeric, 1),
        'avisos_amarelos', COALESCE(sum((SELECT count(*) FROM jsonb_array_elements(p.alerts) a WHERE a->>'level' = 'amarelo')), 0),
        'avisos_vermelhos', COALESCE(sum((SELECT count(*) FROM jsonb_array_elements(p.alerts) a WHERE a->>'level' = 'vermelho')), 0)) FROM per p),
    'modelos', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.minutos DESC) FROM (
        SELECT p.master_id, max(p.model_name) AS modelo, count(*) AS vezes, round(sum(p.minutos)::numeric, 1) AS minutos,
               (SELECT count(DISTINCT c) FROM per p2, unnest(p2.codes) c WHERE p2.master_id = p.master_id) AS cores,
               sum(p.pedidos) AS pedidos,
               round(min(EXTRACT(epoch FROM p.primeiro - p.started_at) / 60.0)::numeric, 1) AS primeiro_pedido_min,
               round(sum(p.apos_vermelho)::numeric, 1) AS minutos_apos_vermelho
          FROM per p GROUP BY p.master_id) m), '[]'::jsonb),
    'avisos', COALESCE((SELECT jsonb_agg(jsonb_build_object('modelo', p.model_name, 'nivel', a->>'level', 'tipo', a->>'kind', 'em', a->>'at', 'minutos', (a->>'minutes')::numeric,
          'trocou', p.ended_at IS NOT NULL,
          'trocou_em_min', CASE WHEN p.ended_at IS NULL THEN NULL ELSE round((EXTRACT(epoch FROM p.ended_at - (a->>'at')::timestamptz) / 60.0)::numeric, 1) END)
          ORDER BY a->>'at') FROM per p, jsonb_array_elements(p.alerts) a), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public._live_pace_staff(), public._live_pace_config(), public._live_model_info(uuid, uuid), public._live_model_signals(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_pace_staff(), public._live_pace_config(), public._live_model_info(uuid, uuid), public._live_model_signals(uuid, uuid, timestamptz, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.live_pace_sync(uuid), public.live_pace_alert(uuid, text, text, numeric, text), public.live_model_lookup(uuid, text), public.live_pace_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_pace_sync(uuid), public.live_pace_alert(uuid, text, text, numeric, text), public.live_model_lookup(uuid, text), public.live_pace_summary(uuid) TO authenticated, service_role;
