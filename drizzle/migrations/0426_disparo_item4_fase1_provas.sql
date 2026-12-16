-- Disparo item 4 / FASE 1 — PROVAS (somente conferência; dados de teste desfeitos por subtransação).
-- Grava o resultado em _perf_equiv_check (label 'disparo-item4:%'). Qualquer diferença aborta a migração.
DO $prova$
DECLARE
  v_thr integer; v_old jsonb; v_new jsonb;
  n1 integer; n2 integer; df1 integer; df2 integer;
  t0 timestamptz; ms1 numeric; ms2 numeric;
  v_log text[] := ARRAY[]::text[];
  D1 uuid := gen_random_uuid(); D2 uuid := gen_random_uuid(); D3 uuid := gen_random_uuid();
  v_dup uuid; v_arch_rid uuid; v_admin uuid;
  v_ids uuid[]; v_walk uuid[] := ARRAY[]::uuid[]; r record; c_at timestamptz; c_id uuid;
  b_suf integer; b_shadow bigint; x bigint; j jsonb; v_forbidden boolean;
  SVC constant text := '{"role":"service_role"}';
BEGIN
  IF (SELECT count(*) FROM public.dispatch_recipients_archive) <> 0 THEN RAISE EXCEPTION 'arquivo deveria estar vazio'; END IF;
  SELECT COALESCE(silencio_threshold_ignorados, 4) INTO v_thr FROM public.dispatch_touch_limits WHERE classificacao='silencio';
  IF v_thr IS NULL THEN v_thr := 4; END IF;

  -- PROVA A: simulação de classificação — definição anterior (só principal) x função nova (principal+arquivo), mesmo now()
  t0 := clock_timestamp();
  WITH sig AS (
    SELECT right(regexp_replace(phone,'\D','','g'),8) AS suffix8, max(created_at) AS last_reply_at
    FROM whatsapp_messages WHERE direction='incoming' AND phone IS NOT NULL AND created_at > now() - interval '180 days'
    GROUP BY 1
  ),
  reads AS (
    SELECT right(regexp_replace(phone,'\D','','g'),8) AS suffix8,
      max(sent_at) FILTER (WHERE status='read') AS last_read_at
    FROM dispatch_recipients WHERE phone IS NOT NULL AND COALESCE(sent_at,created_at) > now() - interval '365 days'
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
    LEFT JOIN dispatch_recipients dr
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
        WHEN COALESCE(s.d_ign_streak,0) >= v_thr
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
    'silence_threshold', v_thr,
    'total', (SELECT count(*) FROM classed),
    'por_classe', COALESCE(
      (SELECT jsonb_object_agg(disp,cnt) FROM (SELECT disp, count(*) cnt FROM classed GROUP BY 1) x),
      '{}'::jsonb),
    'gerado_em', now()
  ) INTO v_old;
  ms1 := extract(epoch FROM clock_timestamp()-t0)*1000; t0 := clock_timestamp();
  v_new := public.simulate_classificacao_disparo();
  ms2 := extract(epoch FROM clock_timestamp()-t0)*1000;
  IF (v_old - 'gerado_em') IS DISTINCT FROM (v_new - 'gerado_em') THEN
    RAISE EXCEPTION 'PROVA A falhou: antes % depois %', v_old, v_new;
  END IF;
  INSERT INTO public._perf_equiv_check(label, rows_old, rows_new, old_minus_new, new_minus_old, ms_old, ms_new, note)
  VALUES ('disparo-item4:A simulate_classificacao_disparo', (v_old->>'total')::int, (v_new->>'total')::int, 0, 0, round(ms1), round(ms2),
          'totais por classe idênticos: ' || (v_new->'por_classe')::text);

  -- PROVA B: entradas de recalculate_lead_temperature para TODOS os telefones (não amostra)
  CREATE TEMP TABLE _i4_old ON COMMIT DROP AS
    SELECT right(regexp_replace(phone,'\D','','g'),8) s, max(sent_at) FILTER (WHERE status='read') lr,
           count(*) FILTER (WHERE status IN ('sent','delivered','read','failed')) tot, count(*) FILTER (WHERE status='read') re
    FROM public.dispatch_recipients WHERE phone IS NOT NULL AND COALESCE(sent_at, created_at) > now() - interval '365 days' GROUP BY 1;
  CREATE TEMP TABLE _i4_new ON COMMIT DROP AS
    SELECT right(regexp_replace(phone,'\D','','g'),8) s, max(sent_at) FILTER (WHERE status='read') lr,
           count(*) FILTER (WHERE status IN ('sent','delivered','read','failed')) tot, count(*) FILTER (WHERE status='read') re
    FROM public.dispatch_recipients_all WHERE phone IS NOT NULL AND COALESCE(sent_at, created_at) > now() - interval '365 days' GROUP BY 1;
  SELECT count(*) INTO n1 FROM _i4_old; SELECT count(*) INTO n2 FROM _i4_new;
  SELECT count(*) INTO df1 FROM (SELECT * FROM _i4_old EXCEPT SELECT * FROM _i4_new) q;
  SELECT count(*) INTO df2 FROM (SELECT * FROM _i4_new EXCEPT SELECT * FROM _i4_old) q;
  IF df1 <> 0 OR df2 <> 0 OR n1 <> n2 THEN RAISE EXCEPTION 'PROVA B1 falhou: % % % %', n1, n2, df1, df2; END IF;
  INSERT INTO public._perf_equiv_check(label, rows_old, rows_new, old_minus_new, new_minus_old, note)
  VALUES ('disparo-item4:B1 recalc sinais por telefone (total/lidas/última leitura)', n1, n2, df1, df2, 'todos os telefones com disparo em 365 dias');

  CREATE TEMP TABLE _i4_anchor ON COMMIT DROP AS
    SELECT cu.phone_suffix8 AS s,
      GREATEST(COALESCE(w.last_reply_at,'epoch'::timestamptz), COALESCE(o.lr,'epoch'::timestamptz), COALESCE(cu.last_purchase_at,'epoch'::timestamptz)) AS anchor_at
    FROM public.customers_unified cu
    LEFT JOIN (SELECT right(regexp_replace(phone,'\D','','g'),8) s, max(created_at) last_reply_at FROM public.whatsapp_messages
               WHERE direction='incoming' AND created_at > now() - interval '180 days' AND phone IS NOT NULL GROUP BY 1) w ON w.s = cu.phone_suffix8
    LEFT JOIN _i4_old o ON o.s = cu.phone_suffix8
    WHERE cu.phone_suffix8 IS NOT NULL AND cu.merged_into_id IS NULL;
  CREATE TEMP TABLE _i4_so ON COMMIT DROP AS
    SELECT right(regexp_replace(dr.phone,'\D','','g'),8) s, count(*) n FROM public.dispatch_recipients dr
    JOIN _i4_anchor a ON a.s = right(regexp_replace(dr.phone,'\D','','g'),8)
    WHERE dr.phone IS NOT NULL AND dr.status IN ('sent','delivered') AND COALESCE(dr.sent_at,dr.created_at) > a.anchor_at
      AND COALESCE(dr.sent_at,dr.created_at) > now() - interval '365 days' GROUP BY 1;
  CREATE TEMP TABLE _i4_sn ON COMMIT DROP AS
    SELECT right(regexp_replace(dr.phone,'\D','','g'),8) s, count(*) n FROM public.dispatch_recipients_all dr
    JOIN _i4_anchor a ON a.s = right(regexp_replace(dr.phone,'\D','','g'),8)
    WHERE dr.phone IS NOT NULL AND dr.status IN ('sent','delivered') AND COALESCE(dr.sent_at,dr.created_at) > a.anchor_at
      AND COALESCE(dr.sent_at,dr.created_at) > now() - interval '365 days' GROUP BY 1;
  SELECT count(*) INTO n1 FROM _i4_so; SELECT count(*) INTO n2 FROM _i4_sn;
  SELECT count(*) INTO df1 FROM (SELECT * FROM _i4_so EXCEPT SELECT * FROM _i4_sn) q;
  SELECT count(*) INTO df2 FROM (SELECT * FROM _i4_sn EXCEPT SELECT * FROM _i4_so) q;
  IF df1 <> 0 OR df2 <> 0 OR n1 <> n2 THEN RAISE EXCEPTION 'PROVA B2 falhou: % % % %', n1, n2, df1, df2; END IF;
  INSERT INTO public._perf_equiv_check(label, rows_old, rows_new, old_minus_new, new_minus_old, note)
  VALUES ('disparo-item4:B2 recalc sequência de ignorados por telefone', n1, n2, df1, df2, 'todos os telefones');

  -- PROVA C: leituras com dados de teste (principal só / arquivo só / os dois) — tudo desfeito no final
  SELECT user_id INTO v_admin FROM public.user_roles WHERE role = 'admin' LIMIT 1;
  BEGIN
    PERFORM set_config('request.jwt.claims', SVC, true);
    SELECT count(*) INTO b_suf FROM public.dispatch_recipients_by_suffix('00040001', 1000, 0);
    SELECT COALESCE(sum(total_inserted),0) INTO b_shadow FROM public.campaign_shadow_report_v WHERE queue = 'dispatch_recipients';

    INSERT INTO public.dispatch_history(id, template_name, campaign_name, status) VALUES
      (D1, '__teste_item4__', '__TESTE_ITEM4__ principal', 'completed'),
      (D2, '__teste_item4__', '__TESTE_ITEM4__ arquivo', 'completed'),
      (D3, '__teste_item4__', '__TESTE_ITEM4__ misto', 'cancelled');
    INSERT INTO public.dispatch_recipients(dispatch_id, phone, status, sent_at, created_at) VALUES
      (D1, '5500900040001', 'sent', now() - interval '3 min', now() - interval '9 min'),
      (D1, '5500900040002', 'read', now() - interval '3 min', now() - interval '8 min'),
      (D1, '5500900040003', 'pending', NULL, now() - interval '7 min'),
      (D3, '5500900040006', 'pending', NULL, now() - interval '4 min'),
      (D3, '5500900040007', 'pending', NULL, now() - interval '2 min');
    INSERT INTO public.dispatch_recipients_archive(dispatch_id, phone, status, sent_at, created_at) VALUES
      (D2, '5500900040001', 'sent', now() - interval '3 min', now() - interval '9 min'),
      (D2, '5500900040004', 'delivered', now() - interval '3 min', now() - interval '8 min'),
      (D2, '5500900040005', 'failed', NULL, now() - interval '7 min'),
      (D3, '5500900040001', 'read', now() - interval '3 min', now() - interval '5 min'),
      (D3, '5500900040008', 'sent', now() - interval '3 min', now() - interval '3 min'),
      (D3, '5500900040009', 'failed', NULL, now() - interval '1 min');

    -- relatório global: soma exatamente as 11 linhas novas (5 principal + 6 arquivo)
    SELECT COALESCE(sum(total_inserted),0) INTO x FROM public.campaign_shadow_report_v WHERE queue = 'dispatch_recipients';
    IF x - b_shadow <> 11 THEN RAISE EXCEPTION 'C campaign_shadow_report_v: delta %', x - b_shadow; END IF;
    v_log := array_append(v_log, 'campaign_shadow_report_v +11 ok'::text);
    -- envios globais: 2 (principal) + 2 + 2 (arquivo)
    SELECT count(*) INTO x FROM public.marketing_envios_globais WHERE origem = 'dispatch_recipients' AND origem_id IN (D1::text, D2::text, D3::text);
    IF x <> 6 THEN RAISE EXCEPTION 'C marketing_envios_globais: %', x; END IF;
    v_log := array_append(v_log, 'marketing_envios_globais 6 ok'::text);
    -- classificação lê as duas partes do mesmo telefone
    SELECT count(*) FILTER (WHERE status IN ('sent','delivered','read','failed')) INTO x FROM public.dispatch_recipients_all
      WHERE dispatch_id IN (D1, D2, D3) AND right(regexp_replace(phone,'\D','','g'),8) = '00040001';
    IF x <> 3 THEN RAISE EXCEPTION 'C sinais por telefone: %', x; END IF;
    v_log := array_append(v_log, 'sinais do telefone somam principal+arquivo ok'::text);

    -- linha repetida nas duas tabelas (não deve acontecer; a leitura da tela não pode duplicar)
    SELECT id INTO v_dup FROM public.dispatch_recipients WHERE dispatch_id = D3 AND phone = '5500900040006';
    INSERT INTO public.dispatch_recipients_archive(id, dispatch_id, phone, status, created_at) VALUES (v_dup, D3, '5500900040006', 'pending', now() - interval '4 min');

    SELECT count(*) INTO x FROM public.dispatch_recipients_page(D1); IF x <> 3 THEN RAISE EXCEPTION 'C page D1 %', x; END IF;
    SELECT count(*) INTO x FROM public.dispatch_recipients_page(D2); IF x <> 3 THEN RAISE EXCEPTION 'C page D2 %', x; END IF;
    SELECT array_agg(p.id), count(*) INTO v_ids, x FROM public.dispatch_recipients_page(D3) p;
    IF x <> 5 OR (SELECT count(DISTINCT u) FROM unnest(v_ids) u) <> 5 THEN RAISE EXCEPTION 'C page D3 %', x; END IF;
    IF (SELECT array_agg(p.phone) FROM public.dispatch_recipients_page(D3) p)
       <> ARRAY['5500900040001','5500900040006','5500900040008','5500900040007','5500900040009'] THEN RAISE EXCEPTION 'C ordem D3'; END IF;
    c_at := NULL; c_id := NULL;
    LOOP
      n1 := 0;
      FOR r IN SELECT * FROM public.dispatch_recipients_page(D3, c_at, c_id, 2) LOOP
        v_walk := v_walk || r.id; c_at := r.created_at; c_id := r.id; n1 := n1 + 1;
      END LOOP;
      EXIT WHEN n1 < 2;
    END LOOP;
    IF v_walk <> v_ids THEN RAISE EXCEPTION 'C cursor D3: % x %', v_walk, v_ids; END IF;
    SELECT count(*) INTO x FROM public.dispatch_recipients_page(D3, NULL, NULL, 1000, ARRAY['sent','delivered','read']); IF x <> 2 THEN RAISE EXCEPTION 'C status D3 %', x; END IF;
    IF public.dispatch_recipients_count(D1) <> 3 OR public.dispatch_recipients_count(D2) <> 3 OR public.dispatch_recipients_count(D3) <> 5 THEN RAISE EXCEPTION 'C count'; END IF;
    v_log := array_append(v_log, 'page/count: principal 3, arquivo 3, misto 5 sem duplicar, cursor e filtro ok'::text);

    SELECT count(*) INTO x FROM public.dispatch_recipients_by_suffix('00040001', 1000, 0);
    IF x - b_suf <> 3 THEN RAISE EXCEPTION 'C by_suffix delta %', x - b_suf; END IF;
    IF (SELECT count(DISTINCT dispatch_id) FROM public.dispatch_recipients_by_suffix('00040001', 1000, 0) WHERE dispatch_id IN (D1, D2, D3)) <> 3 THEN RAISE EXCEPTION 'C by_suffix disparos'; END IF;
    IF EXISTS (SELECT 1 FROM public.dispatch_recipients_by_suffix('%', 1000, 0)) THEN RAISE EXCEPTION 'C by_suffix curinga'; END IF;
    v_log := array_append(v_log, 'histórico da cliente: +3 (1 principal + 2 arquivo) ok'::text);

    -- funil e clicou-não-comprou, como admin de verdade
    SELECT id INTO v_arch_rid FROM public.dispatch_recipients_archive WHERE dispatch_id = D3 AND phone = '5500900040008';
    INSERT INTO public.dispatch_link_clicks(dispatch_id, recipient_id, phone, code, first_click) VALUES
      (D3, v_arch_rid, '5500900040008', '__i4a__', true), (D3, v_dup, '5500900040006', '__i4b__', true);
    PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',v_admin)::text, true);
    j := public.dispatch_tracking_funnel(D3);
    IF (j->>'sent')::int <> 2 OR (j->>'delivered')::int <> 1 THEN RAISE EXCEPTION 'C funil D3 %', j; END IF;
    j := public.dispatch_tracking_funnel(D1);
    IF (j->>'sent')::int <> 2 OR (j->>'delivered')::int <> 1 THEN RAISE EXCEPTION 'C funil D1 %', j; END IF;
    j := public.dispatch_tracking_funnel(D2);
    IF (j->>'sent')::int <> 2 OR (j->>'delivered')::int <> 1 THEN RAISE EXCEPTION 'C funil D2 %', j; END IF;
    DELETE FROM public.dispatch_recipients_archive WHERE id = v_dup;
    IF (SELECT array_agg(phone ORDER BY phone) FROM public.dispatch_clicked_not_bought(D3, 200, 0)) <> ARRAY['5500900040006','5500900040008'] THEN RAISE EXCEPTION 'C clicou'; END IF;
    SELECT count(*) INTO x FROM public.dispatch_recipients_page(D3); IF x <> 5 THEN RAISE EXCEPTION 'C page admin %', x; END IF;
    v_log := array_append(v_log, 'funil e clicou-não-comprou somam as duas partes ok'::text);

    -- quem não é da equipe não lê
    PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',gen_random_uuid())::text, true);
    v_forbidden := false;
    BEGIN PERFORM public.dispatch_recipients_page(D2); EXCEPTION WHEN insufficient_privilege THEN v_forbidden := true; END;
    IF NOT v_forbidden THEN RAISE EXCEPTION 'C permissão page'; END IF;
    v_forbidden := false;
    BEGIN PERFORM public.dispatch_recipients_by_suffix('00040001', 10, 0); EXCEPTION WHEN insufficient_privilege THEN v_forbidden := true; END;
    IF NOT v_forbidden THEN RAISE EXCEPTION 'C permissão sufixo'; END IF;
    IF EXISTS (SELECT 1 FROM public.dispatch_recipients_archive_sent()) THEN RAISE EXCEPTION 'C permissão envios'; END IF;
    v_log := array_append(v_log, 'usuário fora da equipe é recusado ok'::text);

    RAISE EXCEPTION 'fim do teste' USING ERRCODE = 'I4OK0';
  EXCEPTION WHEN SQLSTATE 'I4OK0' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claims', '', true);

  IF array_length(v_log, 1) IS DISTINCT FROM 7 THEN RAISE EXCEPTION 'PROVA C incompleta: %', v_log; END IF;
  SELECT count(*) INTO n1 FROM public.dispatch_recipients_archive;
  SELECT count(*) INTO n2 FROM public.dispatch_history WHERE template_name = '__teste_item4__';
  SELECT count(*) INTO df1 FROM public.dispatch_link_clicks WHERE code IN ('__i4a__','__i4b__');
  IF n1 <> 0 OR n2 <> 0 OR df1 <> 0 THEN RAISE EXCEPTION 'dados de teste restantes: % % %', n1, n2, df1; END IF;
  INSERT INTO public._perf_equiv_check(label, rows_old, rows_new, old_minus_new, new_minus_old, note)
  VALUES ('disparo-item4:C leituras principal/arquivo/misto (dados de teste desfeitos)', 7, 7, 0, 0, array_to_string(v_log, ' | ') || ' | 0 dados de teste restantes');
END $prova$;
