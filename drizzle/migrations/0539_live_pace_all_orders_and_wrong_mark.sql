-- Ritmo da apresentação — correção de 30/12/2026 (noite). Só troca funções de leitura e acrescenta uma; não cria gatilho nem trava tabela de pedido/evento.
-- 1) total = todos os pedidos da live (do produto no ar x de outros/sem marcação), sem contar em dobro comentário + carrinho da mesma cliente/modelo;
-- 2) tolerância de troca (grace_after_switch); 3) produto sem numeração vale só com o código; 4) aviso de marcação errada.

CREATE OR REPLACE FUNCTION public._live_pace_config() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT '{"enabled":true,"no_order_yellow":4,"no_order_red":6,"stalled_yellow":6,"stalled_red":10,"min_sizes":4,"sound":false,"grace_after_switch":3,"mismatch_window":3,"mismatch_min":2}'::jsonb
    || COALESCE((SELECT a.value FROM public.app_settings a WHERE a.key = 'live_presenter_pace' AND jsonb_typeof(a.value) = 'object'), '{}'::jsonb)
$$;

-- Minutos de uma chave da configuração, sempre dentro de um intervalo seguro.
CREATE OR REPLACE FUNCTION public._live_pace_minutes(p_key text, p_default numeric, p_min numeric, p_max numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v numeric;
BEGIN
  BEGIN v := (public._live_pace_config()->>p_key)::numeric; EXCEPTION WHEN OTHERS THEN v := NULL; END;
  RETURN LEAST(GREATEST(COALESCE(v, p_default), p_min), p_max);
END $$;

-- Modelo com numeração (calçado) x sem numeração (bolsa, acessório, tamanho único).
CREATE OR REPLACE FUNCTION public._live_master_sized(p_master uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.master_id = p_master AND pv.is_active AND pv.size ~ '^\s*[0-9]{2}')
$$;

-- Todos os sinais de pedido da live no período, já com o modelo de cada um.
-- Comentário: código reconhecido + número; para modelo sem numeração basta o código. Pedido: item pelo cadastro do ERP, pelo código da cor (quando o item traz) ou pelo produto da Shopify.
CREATE OR REPLACE FUNCTION public._live_event_signals(p_event_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE(at timestamptz, kind text, master_id uuid, code text, who text, ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH cm AS (
    SELECT c.created_at AS at, c.comment_id, lower(regexp_replace(btrim(COALESCE(c.username, '')), '^@+', '')) AS who, l.parsed,
           (jsonb_array_length(COALESCE(l.parsed->'sizes', '[]'::jsonb)) > 0 OR jsonb_array_length(COALESCE(l.parsed->'half_sizes', '[]'::jsonb)) > 0) AS has_size
      FROM public.live_comments c JOIN public.live_code_parse_log l ON l.comment_id = c.comment_id
     WHERE c.event_id = p_event_id AND c.created_at >= p_from AND (p_to IS NULL OR c.created_at < p_to)
       AND l.outcome IN ('created', 'updated') AND jsonb_typeof(l.parsed->'codes') = 'array'
  ), cs AS (
    SELECT cm.at, cm.who, cm.comment_id, cm.has_size, pc.master_id, min(pc.code) AS code
      FROM cm CROSS JOIN LATERAL jsonb_array_elements_text(cm.parsed->'codes') k(code)
      JOIN public.product_color_codes pc ON pc.code = k.code
     GROUP BY cm.at, cm.who, cm.comment_id, cm.has_size, pc.master_id
  ), oi AS (
    SELECT o.id, o.created_at AS at, lower(regexp_replace(btrim(COALESCE(cu.instagram_handle, '')), '^@+', '')) AS who, it.value AS item
      FROM public.orders o LEFT JOIN public.customers cu ON cu.id = o.customer_id
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.products) = 'array' THEN o.products ELSE '[]'::jsonb END) it
     WHERE o.event_id = p_event_id AND o.created_at >= p_from AND (p_to IS NULL OR o.created_at < p_to)
  ), om AS (
    SELECT DISTINCT oi.id, oi.at, oi.who, x.master_id, x.code
      FROM oi LEFT JOIN LATERAL (
        SELECT pc.master_id, pc.code FROM public.product_color_codes pc
         WHERE pc.code = upper(COALESCE(NULLIF(oi.item->>'code', ''), NULLIF(oi.item->>'color_code', ''), NULLIF(oi.item->>'live_code', '')))
        UNION
        SELECT (oi.item->>'erp_master_id')::uuid, NULL::text
         WHERE oi.item->>'erp_master_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        UNION
        SELECT m.id, NULL::text FROM public.products_master m
         WHERE COALESCE(oi.item->>'erp_master_id', '') = '' AND oi.item->>'id' ~ '^gid://shopify/Product/[0-9]+-'
           AND m.shopify_product_id IN (substring(oi.item->>'id' FROM '^gid://shopify/Product/([0-9]+)-'), substring(oi.item->>'id' FROM '^(gid://shopify/Product/[0-9]+)-'))
      ) x ON true
  )
  SELECT cs.at, 'comentario'::text, cs.master_id, cs.code, cs.who, cs.comment_id FROM cs WHERE cs.has_size OR NOT public._live_master_sized(cs.master_id)
  UNION ALL
  SELECT om.at, 'pedido'::text, om.master_id, max(om.code), om.who, om.id::text FROM om GROUP BY om.at, om.master_id, om.who, om.id
$$;

-- Mantida para quem já chamava: sinais de UM modelo (agora pela mesma regra de cima).
CREATE OR REPLACE FUNCTION public._live_model_signals(p_event_id uuid, p_master uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE(at timestamptz, kind text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT g.at, g.kind FROM public._live_event_signals(p_event_id, p_from, p_to) g WHERE g.master_id = p_master
$$;

-- Grade do modelo, agora dizendo se ele tem numeração (a tela precisa disso para aceitar "só o código" em bolsa).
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
    'sized', public._live_master_sized(m.id),
    'codes', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', p.code, 'color', p.color, 'sizes', p.sizes) ORDER BY p.code) FROM per_code p), '[]'::jsonb))
  FROM public.products_master m WHERE m.id = p_master
$$;

-- Mesma abertura/fechamento de período de antes. Muda só a leitura devolvida: sinais com a cliente (para não contar em dobro)
-- e "mismatch": estão pedindo um modelo que NÃO é o marcado (2+ em poucos minutos) ou chegou pedido sem nada marcado.
CREATE OR REPLACE FUNCTION public.live_pace_sync(p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE cur record; o public.live_model_sessions%ROWTYPE; v_start timestamptz; v_codes text[]; v_now timestamptz := clock_timestamp(); v_sig jsonb := '[]'::jsonb;
  v_grace interval := public._live_pace_minutes('grace_after_switch', 3, 0, 30) * interval '1 minute';
  v_win interval := public._live_pace_minutes('mismatch_window', 3, 1, 30) * interval '1 minute';
  v_need int := public._live_pace_minutes('mismatch_min', 2, 1, 10)::int;
  mm record; v_mismatch jsonb;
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
    SELECT COALESCE(jsonb_agg(jsonb_build_object('at', g.at, 'kind', g.kind, 'who', g.unit) ORDER BY g.at), '[]'::jsonb) INTO v_sig
      FROM (SELECT x.at, x.kind, COALESCE(NULLIF(x.who, ''), x.kind || ':' || x.ref) AS unit
              FROM public._live_event_signals(p_event_id, o.started_at, NULL) x WHERE x.master_id = o.master_id ORDER BY x.at DESC LIMIT 300) g;
  END IF;

  -- Marcação errada: pedidos recentes de modelo que não é o marcado (fora os atrasados do modelo anterior, que a tolerância já cobre).
  SELECT q.master_id, q.n, q.last_at, q.code, q.nth INTO mm FROM (
    SELECT g.master_id, count(DISTINCT COALESCE(NULLIF(g.who, ''), g.kind || ':' || g.ref)) AS n, max(g.at) AS last_at,
           (array_agg(g.code ORDER BY g.at DESC) FILTER (WHERE g.code IS NOT NULL))[1] AS code,
           (array_agg(g.at ORDER BY g.at DESC))[CASE WHEN o.id IS NULL THEN 1 ELSE v_need END] AS nth
      FROM public._live_event_signals(p_event_id, v_now - v_win, NULL) g
     WHERE g.master_id IS NOT NULL AND (o.id IS NULL OR g.master_id <> o.master_id)
       AND NOT EXISTS (SELECT 1 FROM public.live_model_sessions s WHERE s.event_id = p_event_id AND s.master_id = g.master_id
                        AND s.ended_at IS NOT NULL AND g.at >= s.started_at AND g.at < s.ended_at + v_grace)
     GROUP BY g.master_id) q
   WHERE q.n >= CASE WHEN o.id IS NULL THEN 1 ELSE v_need END
   ORDER BY q.n DESC, q.last_at DESC LIMIT 1;
  IF mm.master_id IS NOT NULL THEN
    mm.code := COALESCE(mm.code,
      (SELECT l.code FROM public.live_shown_products l JOIN public.product_color_codes c ON c.code = l.code
        WHERE l.event_id = p_event_id AND c.master_id = mm.master_id ORDER BY l.shown_at DESC LIMIT 1),
      (SELECT min(c.code) FROM public.product_color_codes c WHERE c.master_id = mm.master_id));
    v_mismatch := jsonb_build_object('master_id', mm.master_id, 'name', (SELECT m.name FROM public.products_master m WHERE m.id = mm.master_id),
      'code', mm.code, 'count', mm.n, 'last_at', mm.last_at, 'expires_at', COALESCE(mm.nth, mm.last_at) + v_win,
      'can_mark', COALESCE((SELECT c.shopify_ok FROM public.product_color_codes c WHERE c.code = mm.code), false),
      'marked_name', CASE WHEN o.id IS NULL THEN NULL ELSE o.model_name END);
  END IF;

  RETURN jsonb_build_object('now', v_now, 'config', public._live_pace_config(), 'current_code', cur.code,
    'session', CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'master_id', o.master_id, 'started_at', o.started_at, 'codes', to_jsonb(o.codes), 'alerts', o.alerts) END,
    'model', CASE WHEN o.id IS NULL THEN NULL ELSE public._live_model_info(p_event_id, o.master_id) END,
    'signals', v_sig, 'mismatch', v_mismatch);
END $$;

-- Registro do aviso "marcação errada" (aparece em "Avisos mostrados"). Fica no período aberto ou, sem nada marcado, no último período da live.
CREATE OR REPLACE FUNCTION public.live_pace_mismatch_alert(p_event_id uuid, p_code text, p_count integer DEFAULT 1)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_code text := upper(left(btrim(COALESCE(p_code, '')), 12)); v_name text; v_sid uuid; v_open boolean; n int;
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  SELECT m.name INTO v_name FROM public.product_color_codes c JOIN public.products_master m ON m.id = c.master_id WHERE c.code = v_code;
  IF v_name IS NULL THEN RETURN false; END IF;
  SELECT s.id, s.ended_at IS NULL INTO v_sid, v_open FROM public.live_model_sessions s WHERE s.event_id = p_event_id
   ORDER BY (s.ended_at IS NULL) DESC, s.started_at DESC LIMIT 1;
  IF v_sid IS NULL THEN RETURN false; END IF;
  UPDATE public.live_model_sessions s
     SET alerts = s.alerts || jsonb_build_array(jsonb_build_object('level', 'marcacao', 'kind', 'marcacao', 'at', clock_timestamp(), 'minutes', 0,
           'ref', v_code, 'wanted', v_name, 'marked', v_open, 'signals', LEAST(GREATEST(COALESCE(p_count, 1), 1), 999)))
   WHERE s.id = v_sid AND jsonb_array_length(s.alerts) < 60
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.alerts) a
                      WHERE a->>'kind' = 'marcacao' AND a->>'ref' = v_code AND (a->>'at')::timestamptz > clock_timestamp() - interval '10 minutes');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- Resumo: todos os pedidos da live no período, separados em "do produto no ar" e "de outros / sem produto marcado".
CREATE OR REPLACE FUNCTION public.live_pace_summary(p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb; v_grace interval := public._live_pace_minutes('grace_after_switch', 3, 0, 30) * interval '1 minute';
BEGIN
  IF NOT public._live_pace_staff() THEN RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501'; END IF;
  WITH ss AS MATERIALIZED (
    SELECT z.id, z.master_id, z.model_name, z.started_at, COALESCE(z.ended_at, now()) AS fim, z.ended_at, z.codes, z.alerts
      FROM public.live_model_sessions z WHERE z.event_id = p_event_id ORDER BY z.started_at LIMIT 400
  ), win AS (SELECT min(ss.started_at) AS f, max(ss.fim) AS t FROM ss
  ), sig AS MATERIALIZED (
    SELECT g.at, g.kind, g.master_id, g.ref, COALESCE(NULLIF(g.who, ''), g.kind || ':' || g.ref) AS unit
      FROM win, LATERAL public._live_event_signals(p_event_id, win.f, win.t + v_grace) g WHERE win.f IS NOT NULL
  ), att AS (
    -- tolerância de troca: o sinal do modelo que chega até X minutos depois do fim do período dele ainda é desse período
    SELECT sig.*, (SELECT s.id FROM ss s WHERE s.master_id = sig.master_id AND sig.at >= s.started_at AND sig.at < s.fim + v_grace ORDER BY s.started_at DESC LIMIT 1) AS sid
      FROM sig
  ), u AS MATERIALIZED (
    -- um pedido = uma cliente + um modelo (comentário e carrinho da mesma cliente contam uma vez)
    SELECT a.master_id, a.unit, (array_agg(a.sid ORDER BY a.at) FILTER (WHERE a.sid IS NOT NULL))[1] AS sid, min(a.at) FILTER (WHERE a.sid IS NOT NULL) AS at_in
      FROM att a GROUP BY a.master_id, a.unit
  ), per AS (
    SELECT s.*, EXTRACT(epoch FROM s.fim - s.started_at) / 60.0 AS minutos,
           (SELECT count(*) FROM u WHERE u.sid = s.id) AS pedidos, (SELECT min(u.at_in) FROM u WHERE u.sid = s.id) AS primeiro,
           COALESCE((SELECT GREATEST(EXTRACT(epoch FROM s.fim - min((a->>'at')::timestamptz)) / 60.0, 0) FROM jsonb_array_elements(s.alerts) a WHERE a->>'level' = 'vermelho'), 0) AS apos_vermelho
      FROM ss s
  ), mod_s AS (
    SELECT p.master_id, max(p.model_name) AS modelo, count(*) AS vezes, sum(p.minutos) AS minutos,
           (SELECT count(DISTINCT c) FROM per p2, unnest(p2.codes) c WHERE p2.master_id = p.master_id) AS cores,
           sum(p.pedidos) AS pedidos, min(EXTRACT(epoch FROM p.primeiro - p.started_at) / 60.0) AS primeiro_min, sum(p.apos_vermelho) AS apos
      FROM per p GROUP BY p.master_id
  ), mod_o AS (SELECT u.master_id, count(*) AS fora FROM u WHERE u.sid IS NULL GROUP BY u.master_id
  ), modelos AS (
    SELECT COALESCE(s.master_id, f.master_id) AS master_id,
           COALESCE(s.modelo, (SELECT m.name FROM public.products_master m WHERE m.id = f.master_id), 'Produto não identificado') AS modelo,
           COALESCE(s.vezes, 0) AS vezes, round(s.minutos::numeric, 1) AS minutos, COALESCE(s.cores, 0) AS cores,
           COALESCE(s.pedidos, 0) + COALESCE(f.fora, 0) AS pedidos, COALESCE(s.pedidos, 0) AS pedidos_no_ar, COALESCE(f.fora, 0) AS pedidos_fora,
           round(s.primeiro_min::numeric, 1) AS primeiro_pedido_min, round(COALESCE(s.apos, 0)::numeric, 1) AS minutos_apos_vermelho, s.master_id IS NOT NULL AS marcado
      FROM mod_s s FULL JOIN mod_o f ON f.master_id = s.master_id
  )
  SELECT jsonb_build_object(
    'config', public._live_pace_config(),
    'totais', (SELECT jsonb_build_object('periodos', count(*), 'minutos', round(COALESCE(sum(p.minutos), 0)::numeric, 1),
        'minutos_sem_pedido', round(COALESCE(sum(p.minutos) FILTER (WHERE p.pedidos = 0), 0)::numeric, 1),
        'periodos_sem_pedido', count(*) FILTER (WHERE p.pedidos = 0),
        'pedidos', (SELECT count(*) FROM u), 'pedidos_no_ar', (SELECT count(*) FROM u WHERE u.sid IS NOT NULL), 'pedidos_outros', (SELECT count(*) FROM u WHERE u.sid IS NULL),
        'carrinhos', (SELECT count(DISTINCT sig.ref) FROM sig WHERE sig.kind = 'pedido'),
        'minutos_apos_vermelho', round(COALESCE(sum(p.apos_vermelho), 0)::numeric, 1),
        'avisos_amarelos', COALESCE(sum((SELECT count(*) FROM jsonb_array_elements(p.alerts) a WHERE a->>'level' = 'amarelo')), 0),
        'avisos_vermelhos', COALESCE(sum((SELECT count(*) FROM jsonb_array_elements(p.alerts) a WHERE a->>'level' = 'vermelho')), 0),
        'avisos_marcacao', COALESCE(sum((SELECT count(*) FROM jsonb_array_elements(p.alerts) a WHERE a->>'kind' = 'marcacao')), 0)) FROM per p),
    'modelos', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.minutos DESC NULLS LAST, m.pedidos DESC, m.modelo) FROM modelos m), '[]'::jsonb),
    'avisos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'modelo', CASE WHEN a->>'kind' = 'marcacao' AND a->>'marked' = 'false' THEN NULL ELSE p.model_name END,
          'nivel', a->>'level', 'tipo', a->>'kind', 'em', a->>'at', 'minutos', (a->>'minutes')::numeric,
          'pedido', a->>'wanted', 'codigo', CASE WHEN a->>'kind' = 'marcacao' THEN a->>'ref' END,
          'trocou', CASE WHEN a->>'kind' = 'marcacao' THEN fx.em IS NOT NULL ELSE p.ended_at IS NOT NULL END,
          'trocou_em_min', CASE WHEN a->>'kind' = 'marcacao' THEN round((EXTRACT(epoch FROM fx.em - (a->>'at')::timestamptz) / 60.0)::numeric, 1)
                                WHEN p.ended_at IS NULL THEN NULL ELSE round((EXTRACT(epoch FROM p.ended_at - (a->>'at')::timestamptz) / 60.0)::numeric, 1) END)
          ORDER BY a->>'at')
        FROM per p CROSS JOIN LATERAL jsonb_array_elements(p.alerts) a
        LEFT JOIN LATERAL (SELECT min(s2.started_at) AS em FROM ss s2 JOIN public.product_color_codes c ON c.master_id = s2.master_id
                            WHERE a->>'kind' = 'marcacao' AND c.code = a->>'ref' AND s2.started_at >= (a->>'at')::timestamptz) fx ON true), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public._live_pace_minutes(text, numeric, numeric, numeric), public._live_master_sized(uuid), public._live_event_signals(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_pace_minutes(text, numeric, numeric, numeric), public._live_master_sized(uuid), public._live_event_signals(uuid, timestamptz, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.live_pace_mismatch_alert(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_pace_mismatch_alert(uuid, text, integer) TO authenticated, service_role;
