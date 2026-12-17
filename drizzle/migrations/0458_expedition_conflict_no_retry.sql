-- "Já foi movido por outra pessoa" usava SQLSTATE 40001 (serialization_failure), que o PostgREST repete sozinho
-- e para sempre quando a causa é permanente. Passa a ser erro comum de aplicação (P0001), com HINT para identificar.
DO $m$
DECLARE d text; n int;
BEGIN
  d := pg_get_functiondef('public.pos_expedition_transition(jsonb,text,text,jsonb,jsonb,timestamptz)'::regprocedure);
  n := (length(d) - length(replace(d, $q$USING ERRCODE='40001'$q$, ''))) / length($q$USING ERRCODE='40001'$q$);
  IF n <> 2 THEN RAISE EXCEPTION 'pos_expedition_transition: esperava 2 usos de 40001, achei %', n; END IF;
  d := replace(d, $q$USING ERRCODE='40001'$q$, $q$USING HINT='expedition_conflict'$q$);
  EXECUTE d;
END $m$;