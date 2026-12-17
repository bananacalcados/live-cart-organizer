-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."accountant_recipients"','public."accountant_send_config"','public."accountant_send_history"','public."agent_executions"','public."agent_weekly_context"','public."audit_link"','public."audit_mirror"','public."automation_message_queue"','public."bank_import_batches"','public."bank_transactions"','public."campanha_tamanho_execucoes"','public."campanha_tamanho_rotinas"','public."cash_flow_entries"','public."catalog_landing_pages"','public."catalog_lead_registrations"','public."catalog_sync_log"','public."companies"','public."cost_center_fixed_costs"']::text[] LOOP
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
ALTER POLICY "admin_read" ON public."access_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin all accountant_recipients" ON public."accountant_recipients" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin all accountant_send_config" ON public."accountant_send_config" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin read accountant_send_history" ON public."accountant_send_history" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin_read" ON public."admin_access_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can manage agent_executions" ON public."agent_executions" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can manage agent_weekly_context" ON public."agent_weekly_context" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read audit_link" ON public."audit_link" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read audit_mirror" ON public."audit_mirror" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view automation queue" ON public."automation_message_queue" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authenticated full access pending_replies" ON public."automation_pending_replies" USING ((( SELECT auth.role()) = 'authenticated'::text));
ALTER POLICY "Admins manage import batches" ON public."bank_import_batches" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authenticated users can manage bank_transactions" ON public."bank_transactions" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Administrador vê as execuções" ON public."campanha_tamanho_execucoes" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Administrador vê as campanhas por tamanho" ON public."campanha_tamanho_rotinas" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage cash flow" ON public."cash_flow_entries" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authenticated users can manage catalog landing pages" ON public."catalog_landing_pages" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "team reads catalog leads" ON public."catalog_lead_registrations" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "team updates catalog leads" ON public."catalog_lead_registrations" USING (( SELECT is_team_member(( SELECT auth.uid())))) WITH CHECK (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "Admins read catalog sync log" ON public."catalog_sync_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage companies" ON public."companies" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "cost_center_fixed_costs_delete_auth" ON public."cost_center_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_fixed_costs_insert_auth" ON public."cost_center_fixed_costs" WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_fixed_costs_select_auth" ON public."cost_center_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_fixed_costs_update_auth" ON public."cost_center_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."accountant_recipients"','public."accountant_send_config"','public."accountant_send_history"','public."agent_executions"','public."agent_weekly_context"','public."audit_link"','public."audit_mirror"','public."automation_message_queue"','public."bank_import_batches"','public."bank_transactions"','public."campanha_tamanho_execucoes"','public."campanha_tamanho_rotinas"','public."cash_flow_entries"','public."catalog_landing_pages"','public."catalog_lead_registrations"','public."catalog_sync_log"','public."companies"','public."cost_center_fixed_costs"']::text[] LOOP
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
