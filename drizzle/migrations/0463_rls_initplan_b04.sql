-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."gateway_split_config_history"','public."group_send_leases"','public."identity_blacklist"','public."ig_moderation_settings"','public."instagram_dm_reads"','public."link_page_leads"','public."live_catalog_invites"','public."live_chat_messages"','public."live_code_settings"','public."live_followup_daily"','public."live_followup_instances"','public."live_followup_jobs"','public."live_followup_settings"','public."live_order_intents"','public."live_presenter_products"','public."live_sessions"','public."live_shown_products"','public."live_viewers"','public."livete_ig_initial_dm_log"']::text[] LOOP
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
ALTER POLICY "admins read split history" ON public."gateway_split_config_history" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Staff read group send history" ON public."group_send_leases" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "admin_manage_identity_blacklist" ON public."identity_blacklist" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins update moderation settings" ON public."ig_moderation_settings" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "users_manage_own_reads" ON public."instagram_dm_reads" USING ((( SELECT auth.uid()) = user_id)) WITH CHECK ((( SELECT auth.uid()) = user_id));
ALTER POLICY "team manages link page leads" ON public."link_page_leads" USING (( SELECT is_team_member(( SELECT auth.uid())))) WITH CHECK (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "team reads link page visits" ON public."link_page_visits" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "Events module read live_catalog_invites" ON public."live_catalog_invites" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "Authorized staff manage live chat messages" ON public."live_chat_messages" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "staff_read" ON public."live_code_parse_log" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "event_staff_insert" ON public."live_code_settings" WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "event_staff_update" ON public."live_code_settings" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "staff_read" ON public."live_code_settings" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "live_followup_daily_staff" ON public."live_followup_daily" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "live_followup_instances_staff" ON public."live_followup_instances" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "live_followup_staff_read" ON public."live_followup_jobs" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "live_followup_settings_staff" ON public."live_followup_settings" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "staff_read" ON public."live_order_intents" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "event staff delete presenter products" ON public."live_presenter_products" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "event staff insert presenter products" ON public."live_presenter_products" WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "event staff update presenter products" ON public."live_presenter_products" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "staff read presenter products" ON public."live_presenter_products" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can manage live sessions" ON public."live_sessions" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "event_staff_insert" ON public."live_shown_products" WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "event_staff_update" ON public."live_shown_products" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "staff_read" ON public."live_shown_products" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authorized staff manage live viewers" ON public."live_viewers" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "Admins can view livete ig dm logs" ON public."livete_ig_initial_dm_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."gateway_split_config_history"','public."group_send_leases"','public."identity_blacklist"','public."ig_moderation_settings"','public."instagram_dm_reads"','public."link_page_leads"','public."live_catalog_invites"','public."live_chat_messages"','public."live_code_settings"','public."live_followup_daily"','public."live_followup_instances"','public."live_followup_jobs"','public."live_followup_settings"','public."live_order_intents"','public."live_presenter_products"','public."live_sessions"','public."live_shown_products"','public."live_viewers"','public."livete_ig_initial_dm_log"']::text[] LOOP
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
