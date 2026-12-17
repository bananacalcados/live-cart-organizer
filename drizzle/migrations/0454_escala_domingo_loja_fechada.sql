-- Escala: domingo na semana (segunda a domingo), dois repousos, domingo sem compensação e dia de loja fechada.

ALTER TABLE public.escala_dias_especiais ADD COLUMN IF NOT EXISTS loja_fechada boolean NOT NULL DEFAULT false;

UPDATE public.escala_dias_especiais SET loja_fechada = true WHERE data IN ('2026-12-25', '2027-01-01', '2027-01-02') AND titulo ILIKE '%lojas fechadas%' AND loja_fechada IS DISTINCT FROM true;

CREATE OR REPLACE FUNCTION public.escala_loja_fechada(p_data date, p_loja uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.escala_dias_especiais d WHERE d.loja_fechada AND d.data = p_data AND (d.loja_id IS NULL OR d.loja_id = p_loja))
    OR (p_loja IS NULL
      AND EXISTS (SELECT 1 FROM public.escala_dias_especiais d WHERE d.loja_fechada AND d.data = p_data)
      AND NOT EXISTS (SELECT 1 FROM public.escala_funcionarios f WHERE f.ativo AND NOT EXISTS (
        SELECT 1 FROM public.escala_dias_especiais d WHERE d.loja_fechada AND d.data = p_data AND d.loja_id = f.loja_principal_id)))
$$;

CREATE OR REPLACE FUNCTION public.escala_turnos(p_ini date, p_fim date, p_alt jsonb DEFAULT '[]'::jsonb)
RETURNS TABLE(funcionario_id uuid, data date, trabalha boolean, tipo text, fonte text, loja_id uuid, entrada time, saida time,
              almoco_min integer, almoco_inicio time, excecao_id uuid, base_min integer, liquido_min integer)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
WITH dias AS (SELECT gs::date AS d FROM generate_series(p_ini::timestamp, p_fim::timestamp, interval '1 day') gs),
grid AS (SELECT f.id AS fid, dias.d FROM public.escala_funcionarios f CROSS JOIN dias WHERE f.ativo),
b AS (
  SELECT DISTINCT ON (g.fid, g.d) g.fid, g.d, eb.e_folga, eb.loja_id, eb.entrada, eb.saida, eb.almoco_min, eb.almoco_inicio
  FROM grid g JOIN public.escala_base eb ON eb.funcionario_id = g.fid AND eb.dia_semana = extract(isodow FROM g.d)::int
   AND g.d >= eb.validade_inicio AND (eb.validade_fim IS NULL OR g.d <= eb.validade_fim)
  ORDER BY g.fid, g.d, eb.validade_inicio DESC),
ex AS (SELECT e.* FROM public.escala_excecoes e WHERE e.status = 'aprovada' AND e.data BETWEEN p_ini AND p_fim),
alt AS (
  SELECT DISTINCT ON ((a->>'funcionario_id')::uuid, (a->>'data')::date)
    (a->>'funcionario_id')::uuid AS fid, (a->>'data')::date AS d,
    coalesce((a->>'remover')::boolean, false) AS remover, a->>'tipo' AS tipo, nullif(a->>'loja_id', '')::uuid AS loja_id,
    nullif(a->>'entrada', '')::time AS entrada, nullif(a->>'saida', '')::time AS saida,
    coalesce(nullif(a->>'almoco_min', '')::int, 0) AS almoco_min, nullif(a->>'almoco_inicio', '')::time AS almoco_inicio
  FROM jsonb_array_elements(coalesce(p_alt, '[]'::jsonb)) a
  WHERE (a->>'data')::date BETWEEN p_ini AND p_fim
  ORDER BY (a->>'funcionario_id')::uuid, (a->>'data')::date),
v AS (
  SELECT g.fid, g.d, ex.id AS e_id,
    CASE WHEN alt.fid IS NOT NULL AND NOT alt.remover THEN 'alteracao' WHEN ex.id IS NOT NULL AND alt.fid IS NULL THEN 'excecao' ELSE 'base' END AS fonte,
    (b.fid IS NOT NULL AND NOT b.e_folga) AS base_trab,
    b.entrada AS b_ent, b.saida AS b_sai, b.almoco_min AS b_alm, b.loja_id AS b_loja, b.almoco_inicio AS b_ali,
    alt.tipo AS a_tipo, alt.loja_id AS a_loja, alt.entrada AS a_ent, alt.saida AS a_sai, alt.almoco_min AS a_alm, alt.almoco_inicio AS a_ali,
    ex.tipo AS e_tipo, ex.loja_id AS e_loja, ex.entrada AS e_ent, ex.saida AS e_sai, ex.almoco_min::int AS e_alm, ex.almoco_inicio AS e_ali
  FROM grid g
  LEFT JOIN b ON b.fid = g.fid AND b.d = g.d
  LEFT JOIN ex ON ex.funcionario_id = g.fid AND ex.data = g.d
  LEFT JOIN alt ON alt.fid = g.fid AND alt.d = g.d),
w AS (
  SELECT v.*,
    CASE v.fonte WHEN 'alteracao' THEN v.a_tipo WHEN 'excecao' THEN v.e_tipo ELSE CASE WHEN v.base_trab THEN 'base' ELSE 'folga' END END AS t_tipo,
    CASE v.fonte WHEN 'alteracao' THEN v.a_loja WHEN 'excecao' THEN v.e_loja ELSE v.b_loja END AS t_loja,
    CASE v.fonte WHEN 'alteracao' THEN v.a_ent WHEN 'excecao' THEN v.e_ent ELSE v.b_ent END AS t_ent,
    CASE v.fonte WHEN 'alteracao' THEN v.a_sai WHEN 'excecao' THEN v.e_sai ELSE v.b_sai END AS t_sai,
    CASE v.fonte WHEN 'alteracao' THEN v.a_alm WHEN 'excecao' THEN v.e_alm ELSE coalesce(v.b_alm, 0) END AS t_alm,
    CASE v.fonte WHEN 'alteracao' THEN v.a_ali WHEN 'excecao' THEN v.e_ali ELSE v.b_ali END AS t_ali
  FROM v),
z AS (
  SELECT w.*, (w.t_tipo NOT IN ('folga','atestado','ferias','falta') AND w.t_ent IS NOT NULL AND w.t_sai > w.t_ent AND w.t_loja IS NOT NULL) AS ok
  FROM w)
SELECT z.fid, z.d, z.ok, z.t_tipo, z.fonte,
  CASE WHEN z.ok THEN z.t_loja END, CASE WHEN z.ok THEN z.t_ent END, CASE WHEN z.ok THEN z.t_sai END,
  CASE WHEN z.ok THEN z.t_alm ELSE 0 END, CASE WHEN z.ok THEN z.t_ali END,
  CASE WHEN z.fonte = 'excecao' THEN z.e_id END,
  CASE WHEN z.base_trab THEN (extract(epoch FROM z.b_sai - z.b_ent) / 60)::int - coalesce(z.b_alm, 0) ELSE 0 END,
  CASE WHEN z.ok THEN (extract(epoch FROM z.t_sai - z.t_ent) / 60)::int - coalesce(z.t_alm, 0) ELSE 0 END
FROM z
$$;

CREATE OR REPLACE FUNCTION public.escala_validar_core(p_semana date, p_alteracoes jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  ws date := p_semana - (extract(isodow FROM p_semana)::int - 1);
  we date := ws + 6;
  alt jsonb := coalesce(p_alteracoes, '[]'::jsonb);
  viol jsonb := '[]'::jsonb;
  pessoas jsonb; lojas jsonb; v_f jsonb; v_h jsonb;
  v_alm_min int := (public.escala_cfg('almoco_min_minutos', '60') #>> '{}')::int;
  v_alm_acima numeric := (public.escala_cfg('almoco_exigido_acima_horas', '6') #>> '{}')::numeric;
  v_extra_max int := (public.escala_cfg('hora_extra_max_dia_min', '120') #>> '{}')::int;
  v_desc numeric := (public.escala_cfg('descanso_min_horas', '11') #>> '{}')::numeric;
BEGIN
  IF jsonb_typeof(alt) <> 'array' THEN RAISE EXCEPTION 'Alterações inválidas'; END IF;

  -- Métricas por pessoa (base das regras a e b)
  WITH t AS (SELECT * FROM public.escala_turnos(ws, we, alt)),
  agg AS (
    SELECT f.id, f.nome, f.horas_semanais_max AS hmax, f.max_dias_semana AS dmax, f.ordem,
      coalesce(sum(t.liquido_min), 0) AS mins,
      count(*) FILTER (WHERE t.trabalha) AS dias,
      coalesce(sum(CASE WHEN t.trabalha AND t.tipo = 'hora_extra' THEN greatest(t.liquido_min - t.base_min, 0) END), 0) AS extra,
      count(*) FILTER (WHERE t.trabalha AND t.tipo = 'hora_extra' AND t.base_min = 0) AS dias_extra,
      count(*) FILTER (WHERE NOT t.trabalha) AS repousos,
      coalesce(bool_or(t.trabalha AND extract(isodow FROM t.data)::int = 7), false) AS domingo,
      count(*) FILTER (WHERE NOT t.trabalha AND t.tipo = 'folga' AND extract(isodow FROM t.data)::int <> 7
                         AND NOT public.escala_loja_fechada(t.data, f.loja_principal_id)) AS folgas_reais
    FROM public.escala_funcionarios f JOIN t ON t.funcionario_id = f.id GROUP BY f.id)
  SELECT coalesce(jsonb_agg(jsonb_build_object('funcionario_id', id, 'nome', nome, 'minutos', mins, 'horas_max', hmax, 'dias', dias,
    'dias_max', dmax, 'extra_minutos', extra, 'dias_extra', dias_extra, 'repousos', repousos, 'domingo', domingo,
    'folgas_reais', folgas_reais) ORDER BY ordem, nome), '[]') INTO pessoas FROM agg;

  -- a) horas semanais
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('a', 'bloqueio', (p->>'funcionario_id')::uuid, p->>'nome', NULL, NULL,
      format('%s: %s na semana (limite %s). Troque a folga para outro dia ou lance as horas a mais como hora extra.',
        p->>'nome', public.escala_h((p->>'minutos')::numeric), public.escala_h((p->>'horas_max')::numeric * 60))))
    FROM jsonb_array_elements(pessoas) p
    WHERE (p->>'minutos')::numeric - (p->>'extra_minutos')::numeric > (p->>'horas_max')::numeric * 60), '[]');

  -- b) máximo de dias
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('b',
      CASE WHEN (p->>'dias')::int - (p->>'dias_extra')::int <= (p->>'dias_max')::int THEN 'aviso' ELSE 'bloqueio' END,
      (p->>'funcionario_id')::uuid, p->>'nome', NULL, NULL,
      format('%s: %s dias trabalhados na semana (máximo %s). Sugestão: trocar a folga (folgar em outro dia) ou lançar como hora extra.',
        p->>'nome', p->>'dias', p->>'dias_max')))
    FROM jsonb_array_elements(pessoas) p WHERE (p->>'dias')::int > (p->>'dias_max')::int), '[]');

  -- j) dois dias de repouso na semana (segunda a domingo); feriado de loja fechada conta. Não repete o bloqueio de dias da regra b.
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('j', 'bloqueio', (p->>'funcionario_id')::uuid, p->>'nome', NULL, NULL,
      format('%s: só %s dia(s) de repouso na semana (mínimo 2). Dê folga em outro dia; feriado com loja fechada conta como repouso.',
        p->>'nome', p->>'repousos')))
    FROM jsonb_array_elements(pessoas) p
    WHERE (p->>'repousos')::int < 2
      AND NOT ((p->>'dias')::int > (p->>'dias_max')::int AND (p->>'dias')::int - (p->>'dias_extra')::int > (p->>'dias_max')::int)), '[]');

  -- k) domingo trabalhado sem folga compensatória: precisa de 2 folgas de verdade de segunda a sábado (feriado não compensa)
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('k', 'aviso', (p->>'funcionario_id')::uuid, p->>'nome', we, NULL,
      format('%s, %s: domingo sem compensação: pagar em dobro. Para compensar, dê uma folga em outro dia da mesma semana.',
        p->>'nome', public.escala_dia(we))))
    FROM jsonb_array_elements(pessoas) p
    WHERE (p->>'domingo')::boolean AND (p->>'folgas_reais')::int < 2), '[]');

  -- c) almoço e e) hora extra diária
  viol := viol || coalesce((SELECT jsonb_agg(x.v) FROM (
      SELECT public.escala_v('c', 'bloqueio', t.funcionario_id, f.nome, t.data, t.loja_id,
        format('%s, %s: turno de %s precisa de pelo menos %s min de almoço (está com %s).', f.nome, public.escala_dia(t.data),
          public.escala_h(extract(epoch FROM t.saida - t.entrada) / 60), v_alm_min, t.almoco_min)) AS v
      FROM public.escala_turnos(ws, we, alt) t JOIN public.escala_funcionarios f ON f.id = t.funcionario_id
      WHERE t.trabalha AND extract(epoch FROM t.saida - t.entrada) / 60 > v_alm_acima * 60 AND t.almoco_min < v_alm_min
      UNION ALL
      SELECT public.escala_v('e', 'bloqueio', t.funcionario_id, f.nome, t.data, t.loja_id,
        format('%s, %s: %s de hora extra no dia (máximo %s).', f.nome, public.escala_dia(t.data),
          public.escala_h(t.liquido_min - t.base_min), public.escala_h(v_extra_max)))
      FROM public.escala_turnos(ws, we, alt) t JOIN public.escala_funcionarios f ON f.id = t.funcionario_id
      WHERE t.trabalha AND t.tipo = 'hora_extra' AND t.liquido_min - t.base_min > v_extra_max) x), '[]');

  -- d) descanso entre turnos (olha a véspera e o dia seguinte da semana)
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('d', 'bloqueio', a.funcionario_id, f.nome, b2.data, b2.loja_id,
      format('%s: só %s de descanso entre %s (saída %s) e %s (entrada %s). Mínimo %sh.', f.nome,
        public.escala_h(extract(epoch FROM (b2.data + b2.entrada) - (a.data + a.saida)) / 60),
        public.escala_dia(a.data), left(a.saida::text, 5), public.escala_dia(b2.data), left(b2.entrada::text, 5), v_desc)))
    FROM public.escala_turnos(ws - 1, we + 1, alt) a
    JOIN public.escala_turnos(ws - 1, we + 1, alt) b2 ON b2.funcionario_id = a.funcionario_id AND b2.data = a.data + 1
    JOIN public.escala_funcionarios f ON f.id = a.funcionario_id
    WHERE a.trabalha AND b2.trabalha AND (a.data BETWEEN ws AND we OR b2.data BETWEEN ws AND we)
      AND (b2.data + b2.entrada) - (a.data + a.saida) < make_interval(mins => (v_desc * 60)::int)), '[]');

  -- f) mínimos por faixa e h) Centro nunca vazio (almoço da vendedora sozinha)
  WITH t AS (
    SELECT t.*, f.funcoes, f.nome, f.lojas_permitidas, f.loja_principal_id
    FROM public.escala_turnos(ws, we, alt) t JOIN public.escala_funcionarios f ON f.id = t.funcionario_id WHERE t.trabalha),
  m AS (
    SELECT m.*, gs::date AS dia FROM public.escala_minimos m
    CROSS JOIN generate_series(ws::timestamp, we::timestamp, interval '1 day') gs
    WHERE m.ativo AND m.dia_semana = extract(isodow FROM gs)::int AND NOT public.escala_loja_fechada(gs::date, m.loja_id)),
  s AS (
    SELECT m.id AS mid, m.dia, m.loja_id, m.minimo, m.funcao, m.centro_nunca_vazio, sl::time AS hora
    FROM m CROSS JOIN generate_series(m.dia + m.inicio, m.dia + m.fim - interval '1 minute', interval '30 minutes') sl),
  c AS (
    SELECT s.*,
      (SELECT count(*) FROM t WHERE t.data = s.dia AND t.loja_id = s.loja_id AND (s.funcao IS NULL OR s.funcao = ANY(t.funcoes))
         AND t.entrada <= s.hora AND t.saida > s.hora) AS n,
      (SELECT count(*) FROM t WHERE t.data = s.dia AND t.loja_id = s.loja_id AND (s.funcao IS NULL OR s.funcao = ANY(t.funcoes))
         AND t.entrada <= s.hora AND t.saida > s.hora
         AND NOT (t.almoco_min > 0 AND s.hora >= coalesce(t.almoco_inicio, '12:00'::time)
                  AND s.hora < coalesce(t.almoco_inicio, '12:00'::time) + make_interval(mins => t.almoco_min))) AS n_alm
    FROM s),
  pior AS (SELECT DISTINCT ON (mid, dia) * FROM c ORDER BY mid, dia, n, hora),
  cv AS (
    SELECT mid, dia, loja_id, min(hora) FILTER (WHERE n > 0 AND n_alm = 0) AS h_ini, max(hora) FILTER (WHERE n > 0 AND n_alm = 0) AS h_fim
    FROM c WHERE centro_nunca_vazio GROUP BY mid, dia, loja_id)
  SELECT
    (SELECT jsonb_agg(public.escala_v('f', 'bloqueio', NULL, NULL, p.dia, p.loja_id,
        format('%s, %s: %s pessoa(s)%s às %s (mínimo %s).', st.name, public.escala_dia(p.dia), p.n,
          CASE WHEN p.funcao = 'salao' THEN ' no salão' WHEN p.funcao IS NOT NULL THEN ' em ' || p.funcao ELSE '' END,
          left(p.hora::text, 5), p.minimo)))
      FROM pior p JOIN public.pos_stores st ON st.id = p.loja_id WHERE p.n < p.minimo),
    (SELECT jsonb_agg(public.escala_v('h', 'aviso', NULL, NULL, cv.dia, cv.loja_id,
        format('%s, %s: a vendedora fica sozinha e a loja fica vazia no almoço (%s–%s). Precisa de cobertura de almoço 12h–14h.%s',
          st.name, public.escala_dia(cv.dia), left(cv.h_ini::text, 5), left((cv.h_fim + interval '30 minutes')::text, 5),
          coalesce(' Volante sugerida da outra loja: ' || (
            SELECT string_agg(DISTINCT t.nome, ', ') FROM t
            WHERE t.data = cv.dia AND t.loja_id <> cv.loja_id AND cv.loja_id = ANY(t.lojas_permitidas) AND 'salao' = ANY(t.funcoes)) || '.', ''))))
      FROM cv JOIN public.pos_stores st ON st.id = cv.loja_id WHERE cv.h_ini IS NOT NULL)
  INTO v_f, v_h;
  viol := viol || coalesce(v_f, '[]') || coalesce(v_h, '[]');

  -- g) funções obrigatórias nos dias de live
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('g', 'bloqueio', NULL, NULL, x.dia, x.loja_id,
      format('Live %s: falta %s (%s de %s) das %s às %s.', public.escala_dia(x.dia), x.funcao, x.n, x.quantidade, left(x.inicio::text, 5), left(x.fim::text, 5))))
    FROM (
      SELECT r.*, (SELECT count(*) FROM public.escala_turnos(ws, we, alt) t JOIN public.escala_funcionarios f ON f.id = t.funcionario_id
                   WHERE t.trabalha AND t.data = r.dia AND r.funcao = ANY(f.funcoes) AND t.entrada <= r.inicio AND t.saida >= r.fim
                     AND (r.loja_id IS NULL OR t.loja_id = r.loja_id)) AS n
      FROM (SELECT DISTINCT gs::date AS dia, fo.id, fo.funcao, fo.quantidade, fo.inicio, fo.fim, fo.loja_id
            FROM generate_series(ws::timestamp, we::timestamp, interval '1 day') gs
            JOIN public.escala_lives_fixas l ON l.ativo AND l.dia_semana = extract(isodow FROM gs)::int
            JOIN public.escala_funcoes_obrigatorias fo ON fo.ativo AND fo.dia_semana = extract(isodow FROM gs)::int
            WHERE NOT public.escala_loja_fechada(gs::date, fo.loja_id)) r) x
    WHERE x.n < x.quantidade), '[]');

  -- i) uma loja por horário: alteração repetida para a mesma pessoa e dia, ou loja não liberada
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('i', 'bloqueio', x.fid, f.nome, x.d, NULL,
      format('%s, %s: mais de um turno no mesmo dia. A pessoa só pode estar em uma loja por horário.', f.nome, public.escala_dia(x.d))))
    FROM (SELECT (a->>'funcionario_id')::uuid AS fid, (a->>'data')::date AS d, count(*) AS n FROM jsonb_array_elements(alt) a GROUP BY 1, 2) x
    JOIN public.escala_funcionarios f ON f.id = x.fid WHERE x.n > 1 AND x.d BETWEEN ws AND we), '[]');
  viol := viol || coalesce((SELECT jsonb_agg(public.escala_v('i', 'bloqueio', f.id, f.nome, (a->>'data')::date, (a->>'loja_id')::uuid,
      format('%s, %s: não está liberada para trabalhar em %s.', f.nome, public.escala_dia((a->>'data')::date), st.name)))
    FROM jsonb_array_elements(alt) a
    JOIN public.escala_funcionarios f ON f.id = (a->>'funcionario_id')::uuid
    JOIN public.pos_stores st ON st.id = nullif(a->>'loja_id', '')::uuid
    WHERE (a->>'data')::date BETWEEN ws AND we AND NOT coalesce((a->>'remover')::boolean, false)
      AND NOT (st.id = f.loja_principal_id OR st.id = ANY(f.lojas_permitidas))), '[]');

  -- Métricas por loja/dia
  WITH t AS (SELECT * FROM public.escala_turnos(ws, we, alt) WHERE trabalha)
  SELECT coalesce(jsonb_agg(jsonb_build_object('loja_id', x.loja_id, 'data', x.dia, 'presentes', x.p, 'minimo', x.mn) ORDER BY x.loja_id, x.dia), '[]') INTO lojas
  FROM (SELECT y.loja_id, y.dia, y.mn,
          (SELECT count(DISTINCT t.funcionario_id) FROM t WHERE t.data = y.dia AND t.loja_id = y.loja_id) AS p
        FROM (SELECT m.loja_id, gs::date AS dia, max(CASE WHEN public.escala_loja_fechada(gs::date, m.loja_id) THEN 0 ELSE m.minimo END) AS mn
              FROM public.escala_minimos m CROSS JOIN generate_series(ws::timestamp, we::timestamp, interval '1 day') gs
              WHERE m.ativo AND m.dia_semana = extract(isodow FROM gs)::int GROUP BY m.loja_id, gs::date) y) x;

  RETURN jsonb_build_object('semana', ws,
    'bloqueios', (SELECT count(*) FROM jsonb_array_elements(viol) v WHERE v->>'gravidade' = 'bloqueio'),
    'avisos', (SELECT count(*) FROM jsonb_array_elements(viol) v WHERE v->>'gravidade' = 'aviso'),
    'violacoes', viol, 'pessoas', pessoas, 'lojas', lojas);
END $$;

CREATE OR REPLACE FUNCTION public.escala_base_salvar(p_funcionario_id uuid, p_dia_semana int, p_a_partir date, p_folga boolean,
  p_loja_id uuid DEFAULT NULL, p_entrada time DEFAULT NULL, p_saida time DEFAULT NULL, p_almoco_min int DEFAULT 0,
  p_almoco_inicio time DEFAULT NULL, p_justificativa text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE uid uuid := auth.uid(); adm boolean; lojas uuid[]; f public.escala_funcionarios%ROWTYPE; ws date; antes jsonb; res jsonb; novo uuid; motivo text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Faça login' USING ERRCODE = '42501'; END IF;
  adm := public.has_role(uid, 'admin'); lojas := public.escala_lojas_gerente();
  SELECT * INTO f FROM public.escala_funcionarios WHERE id = p_funcionario_id AND ativo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Funcionária não encontrada'; END IF;
  IF NOT adm AND NOT (f.loja_principal_id = ANY(lojas)) THEN RAISE EXCEPTION 'Você só pode alterar a escala da sua loja' USING ERRCODE = '42501'; END IF;
  IF p_dia_semana IS NULL OR p_dia_semana NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'Dia da semana inválido'; END IF;
  IF p_a_partir IS NULL THEN RAISE EXCEPTION 'Informe a partir de quando vale'; END IF;
  IF NOT p_folga AND p_loja_id IS NOT NULL AND NOT (p_loja_id = f.loja_principal_id OR p_loja_id = ANY(f.lojas_permitidas)) THEN
    RAISE EXCEPTION 'Essa pessoa não está liberada para essa loja';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('escala_salvar'));
  -- confere a semana da primeira data em que o novo horário vale
  ws := p_a_partir + ((p_dia_semana - extract(isodow FROM p_a_partir)::int + 7) % 7);
  ws := ws - (extract(isodow FROM ws)::int - 1);
  antes := public.escala_validar_core(ws, '[]'::jsonb);
  BEGIN
    UPDATE public.escala_base SET validade_fim = p_a_partir - 1, updated_at = now()
      WHERE funcionario_id = f.id AND dia_semana = p_dia_semana AND validade_inicio < p_a_partir AND (validade_fim IS NULL OR validade_fim >= p_a_partir);
    INSERT INTO public.escala_base(funcionario_id, dia_semana, loja_id, entrada, saida, almoco_min, almoco_inicio, e_folga, validade_inicio)
    VALUES (f.id, p_dia_semana, CASE WHEN p_folga THEN NULL ELSE p_loja_id END, CASE WHEN p_folga THEN NULL ELSE p_entrada END,
      CASE WHEN p_folga THEN NULL ELSE p_saida END, CASE WHEN p_folga THEN 0 ELSE coalesce(p_almoco_min, 0) END,
      CASE WHEN p_folga THEN NULL ELSE p_almoco_inicio END, p_folga, p_a_partir)
    ON CONFLICT (funcionario_id, dia_semana, validade_inicio) DO UPDATE SET loja_id = EXCLUDED.loja_id, entrada = EXCLUDED.entrada,
      saida = EXCLUDED.saida, almoco_min = EXCLUDED.almoco_min, almoco_inicio = EXCLUDED.almoco_inicio, e_folga = EXCLUDED.e_folga,
      validade_fim = NULL, updated_at = now()
    RETURNING id INTO novo;
    res := public.escala_marcar_novas(antes, public.escala_validar_core(ws, '[]'::jsonb));
    IF (res->>'novos_bloqueios')::int > 0 THEN motivo := 'bloqueios'; RAISE EXCEPTION 'escala_desfazer';
    ELSIF (res->>'novos_avisos')::int > 0 AND coalesce(btrim(p_justificativa), '') = '' THEN motivo := 'justificativa'; RAISE EXCEPTION 'escala_desfazer';
    END IF;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'escala_desfazer' THEN RETURN jsonb_build_object('ok', false, 'motivo', motivo, 'validacoes', jsonb_build_array(res)); END IF;
    RAISE;
  END;
  INSERT INTO public.escala_log(entidade, registro_id, acao, loja_id, depois, solicitado_por, aprovado_por, origem, justificativa)
  VALUES ('base', novo, 'gravada', f.loja_principal_id, (SELECT to_jsonb(b) FROM public.escala_base b WHERE b.id = novo), uid, uid, 'manual', nullif(btrim(p_justificativa), ''));
  RETURN jsonb_build_object('ok', true, 'validacoes', jsonb_build_array(res));
END $$;

DROP FUNCTION IF EXISTS public.escala_dia_especial(date, text, uuid, boolean);

CREATE OR REPLACE FUNCTION public.escala_dia_especial(p_data date, p_titulo text, p_loja_id uuid DEFAULT NULL, p_remover boolean DEFAULT false,
  p_loja_fechada boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE uid uuid := auth.uid(); adm boolean := public.escala_eh_admin(); antes jsonb;
BEGIN
  IF NOT adm AND NOT (p_loja_id IS NOT NULL AND p_loja_id = ANY(public.escala_lojas_gerente())) THEN
    RAISE EXCEPTION 'Sem permissão para marcar este dia' USING ERRCODE = '42501';
  END IF;
  SELECT to_jsonb(d) INTO antes FROM public.escala_dias_especiais d WHERE d.data = p_data AND d.loja_id IS NOT DISTINCT FROM p_loja_id;
  DELETE FROM public.escala_dias_especiais WHERE data = p_data AND loja_id IS NOT DISTINCT FROM p_loja_id;
  IF NOT p_remover THEN
    IF coalesce(btrim(p_titulo), '') = '' THEN RAISE EXCEPTION 'Informe o nome do evento'; END IF;
    INSERT INTO public.escala_dias_especiais(data, loja_id, titulo, created_by, loja_fechada)
    VALUES (p_data, p_loja_id, btrim(p_titulo), uid, coalesce(p_loja_fechada, false));
  END IF;
  INSERT INTO public.escala_log(entidade, acao, loja_id, antes, depois, solicitado_por, aprovado_por)
  VALUES ('dia_especial', CASE WHEN p_remover THEN 'removido' ELSE 'gravado' END, p_loja_id, antes,
    CASE WHEN p_remover THEN NULL ELSE jsonb_build_object('data', p_data, 'titulo', p_titulo, 'loja_fechada', coalesce(p_loja_fechada, false)) END, uid, uid);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.escala_mes(p_inicio date, p_fim date, p_loja_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE uid uuid := auth.uid(); adm boolean; lojas uuid[]; meus uuid[]; vis uuid[];
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Faça login' USING ERRCODE = '42501'; END IF;
  adm := public.has_role(uid, 'admin'); lojas := public.escala_lojas_gerente();
  meus := coalesce((SELECT array_agg(id) FROM public.escala_funcionarios WHERE user_id = uid AND ativo), '{}');
  IF NOT adm AND cardinality(lojas) = 0 AND cardinality(meus) = 0 THEN RAISE EXCEPTION 'Sem acesso à escala' USING ERRCODE = '42501'; END IF;
  IF p_inicio IS NULL OR p_fim IS NULL OR p_fim < p_inicio OR p_fim - p_inicio > 42 THEN RAISE EXCEPTION 'Período inválido (máximo 6 semanas)'; END IF;

  SELECT coalesce(array_agg(f.id), '{}') INTO vis FROM public.escala_funcionarios f
  WHERE f.ativo AND (adm OR f.loja_principal_id = ANY(lojas) OR f.id = ANY(meus));
  IF p_loja_id IS NOT NULL AND cardinality(lojas) > 0 THEN
    SELECT coalesce(array_agg(DISTINCT x.id), '{}') INTO vis FROM (
      SELECT f.id FROM public.escala_funcionarios f WHERE f.id = ANY(vis) AND f.loja_principal_id = p_loja_id
      UNION SELECT t.funcionario_id FROM public.escala_turnos(p_inicio, p_fim, '[]') t WHERE t.funcionario_id = ANY(vis) AND t.loja_id = p_loja_id) x;
  END IF;

  RETURN jsonb_build_object(
    'permissoes', jsonb_build_object('admin', adm, 'lojas_gerente', to_jsonb(lojas), 'pode_editar', cardinality(lojas) > 0,
      'hora_extra_exige_admin', coalesce((public.escala_cfg('hora_extra_exige_admin', 'true') #>> '{}')::boolean, true)),
    'lojas', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.name) ORDER BY s.name) FROM public.pos_stores s
       WHERE s.id IN (SELECT loja_principal_id FROM public.escala_funcionarios WHERE ativo)), '[]'),
    'funcionarios', coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'nome', f.nome, 'loja_principal_id', f.loja_principal_id,
       'lojas_permitidas', f.lojas_permitidas, 'horas_semanais_max', f.horas_semanais_max, 'max_dias_semana', f.max_dias_semana,
       'funcoes', f.funcoes, 'disponibilidade_flexivel', f.disponibilidade_flexivel, 'tem_login', f.user_id IS NOT NULL,
       'login_email', CASE WHEN adm THEN (SELECT u.email FROM auth.users u WHERE u.id = f.user_id) END) ORDER BY f.ordem, f.nome)
       FROM public.escala_funcionarios f WHERE f.id = ANY(vis)), '[]'),
    'turnos', coalesce((SELECT jsonb_agg(jsonb_build_object('funcionario_id', t.funcionario_id, 'data', t.data, 'trabalha', t.trabalha, 'tipo', t.tipo,
       'fonte', t.fonte, 'loja_id', t.loja_id, 'entrada', left(t.entrada::text, 5), 'saida', left(t.saida::text, 5), 'almoco_min', t.almoco_min,
       'almoco_inicio', left(t.almoco_inicio::text, 5), 'liquido_min', t.liquido_min, 'base_min', t.base_min))
       FROM public.escala_turnos(p_inicio, p_fim, '[]') t WHERE t.funcionario_id = ANY(vis)), '[]'),
    'pendentes', coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'funcionario_id', e.funcionario_id, 'data', e.data, 'tipo', e.tipo,
       'loja_id', e.loja_id, 'entrada', left(e.entrada::text, 5), 'saida', left(e.saida::text, 5), 'motivo', e.motivo) ORDER BY e.data)
       FROM public.escala_excecoes e WHERE e.status = 'proposta' AND e.funcionario_id = ANY(vis) AND e.data BETWEEN p_inicio AND p_fim), '[]'),
    'dias_especiais', CASE WHEN cardinality(lojas) > 0 THEN coalesce((SELECT jsonb_agg(jsonb_build_object('data', d.data, 'loja_id', d.loja_id, 'titulo', d.titulo,
       'loja_fechada', d.loja_fechada))
       FROM public.escala_dias_especiais d WHERE d.data BETWEEN p_inicio AND p_fim), '[]') ELSE '[]' END,
    'lives', coalesce((SELECT jsonb_agg(jsonb_build_object('dia_semana', l.dia_semana, 'inicio', left(l.inicio::text, 5), 'fim', left(l.fim::text, 5)))
       FROM public.escala_lives_fixas l WHERE l.ativo), '[]'),
    'minimos', CASE WHEN cardinality(lojas) > 0 THEN coalesce((SELECT jsonb_agg(jsonb_build_object('loja_id', m.loja_id, 'dia_semana', m.dia_semana, 'minimo', m.minimo,
       'inicio', left(m.inicio::text, 5), 'fim', left(m.fim::text, 5), 'funcao', m.funcao)) FROM public.escala_minimos m WHERE m.ativo), '[]') ELSE '[]' END);
END $$;

REVOKE ALL ON FUNCTION public.escala_loja_fechada(date, uuid), public.escala_dia_especial(date, text, uuid, boolean, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.escala_loja_fechada(date, uuid) FROM authenticated;

GRANT EXECUTE ON FUNCTION public.escala_dia_especial(date, text, uuid, boolean, boolean) TO authenticated;

GRANT EXECUTE ON FUNCTION public.escala_loja_fechada(date, uuid), public.escala_dia_especial(date, text, uuid, boolean, boolean) TO service_role;
