-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."chat_attendance_rules"','public."chat_finish_reasons"','public."chat_nps_surveys"','public."chat_payment_followups"','public."chat_sector_agents"','public."chat_sectors"','public."pos_sales"']::text[] LOOP
    FOREACH u IN ARRAY ARRAY['25b64853-76e9-4b87-9358-03bc051d594f','3885c650-06f6-48bd-9996-cc7a398b5749','11111111-2222-4333-8444-555555555555']::text[] LOOP
      PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT count(*) FROM ' || t INTO n;
      EXECUTE 'RESET ROLE';
      IF phase = 'before' THEN INSERT INTO _rls_initplan_chk VALUES (t, u, n);
      ELSIF n IS DISTINCT FROM (SELECT c.n FROM _rls_initplan_chk c WHERE c.tbl = t AND c.usr = u) THEN
        RAISE EXCEPTION 'RLS initplan: leitura de % mudou para o usuario % (agora %)', t, u, n;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
END $chk$;
ALTER POLICY "Admins manage attendance rules" ON public."chat_attendance_rules" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can manage finish reasons" ON public."chat_finish_reasons" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "POS module can manage NPS surveys" ON public."chat_nps_surveys" USING (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)));
ALTER POLICY "POS module can manage payment followups" ON public."chat_payment_followups" USING (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)));
ALTER POLICY "Admins can manage sector agents" ON public."chat_sector_agents" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can manage sectors" ON public."chat_sectors" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authorized staff can manage pos sales" ON public."pos_sales" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'expedition'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'expedition'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."chat_attendance_rules"','public."chat_finish_reasons"','public."chat_nps_surveys"','public."chat_payment_followups"','public."chat_sector_agents"','public."chat_sectors"','public."pos_sales"']::text[] LOOP
    FOREACH u IN ARRAY ARRAY['25b64853-76e9-4b87-9358-03bc051d594f','3885c650-06f6-48bd-9996-cc7a398b5749','11111111-2222-4333-8444-555555555555']::text[] LOOP
      PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT count(*) FROM ' || t INTO n;
      EXECUTE 'RESET ROLE';
      IF phase = 'before' THEN INSERT INTO _rls_initplan_chk VALUES (t, u, n);
      ELSIF n IS DISTINCT FROM (SELECT c.n FROM _rls_initplan_chk c WHERE c.tbl = t AND c.usr = u) THEN
        RAISE EXCEPTION 'RLS initplan: leitura de % mudou para o usuario % (agora %)', t, u, n;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
END $chk$;
