-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."cost_center_planned_fixed_cuts"','public."cost_center_planned_variable_cuts"','public."cost_center_store_fixed_costs"','public."cost_center_variable_costs"','public."customer_chat_notes"','public."customer_loyalty_points"','public."customer_prizes"','public."customers_legacy_rebuild_log"','public."dispatch_history"','public."dispatch_link_attempts"','public."dispatch_link_clicks"','public."dispatch_link_sessions"','public."dispatch_link_tests"','public."dispatch_links"','public."email_campaigns"','public."email_contacts"','public."email_events"','public."email_lists"','public."email_send_log"','public."email_settings"','public."email_templates"']::text[] LOOP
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
ALTER POLICY "Authenticated users can manage fixed cuts" ON public."cost_center_planned_fixed_cuts" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can manage variable cuts" ON public."cost_center_planned_variable_cuts" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_store_fixed_costs_delete_auth" ON public."cost_center_store_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_store_fixed_costs_insert_auth" ON public."cost_center_store_fixed_costs" WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_store_fixed_costs_select_auth" ON public."cost_center_store_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_store_fixed_costs_update_auth" ON public."cost_center_store_fixed_costs" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_variable_costs_delete_auth" ON public."cost_center_variable_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_variable_costs_insert_auth" ON public."cost_center_variable_costs" WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_variable_costs_select_auth" ON public."cost_center_variable_costs" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "cost_center_variable_costs_update_auth" ON public."cost_center_variable_costs" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authors and managers can delete customer chat notes" ON public."customer_chat_notes" USING ((can_access_company(( SELECT auth.uid()), company_id) AND ((( SELECT auth.uid()) = author_user_id) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)))));
ALTER POLICY "Authors and managers can update customer chat notes" ON public."customer_chat_notes" USING ((can_access_company(( SELECT auth.uid()), company_id) AND ((( SELECT auth.uid()) = author_user_id) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))))) WITH CHECK ((can_access_company(( SELECT auth.uid()), company_id) AND ((( SELECT auth.uid()) = author_user_id) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)))));
ALTER POLICY "Company users can create customer chat notes" ON public."customer_chat_notes" WITH CHECK (((( SELECT auth.uid()) = author_user_id) AND can_access_company(( SELECT auth.uid()), company_id) AND (EXISTS ( SELECT 1
   FROM pos_stores store
  WHERE ((store.id = customer_chat_notes.store_id) AND (store.company_id = store.company_id))))));
ALTER POLICY "Company users can read customer chat notes" ON public."customer_chat_notes" USING (can_access_company(( SELECT auth.uid()), company_id));
ALTER POLICY "Auth access customer_loyalty_points" ON public."customer_loyalty_points" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Auth access customer_prizes" ON public."customer_prizes" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins can view legacy rebuild log" ON public."customers_legacy_rebuild_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authorized staff can insert dispatch history" ON public."dispatch_history" WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text))));
ALTER POLICY "Authorized staff can update dispatch history" ON public."dispatch_history" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text))));
ALTER POLICY "Authorized staff can view dispatch history" ON public."dispatch_history" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text))));
ALTER POLICY "admins read dispatch link attempts" ON public."dispatch_link_attempts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "staff read dispatch clicks" ON public."dispatch_link_clicks" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'marketing'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text))));
ALTER POLICY "admins read dispatch link sessions" ON public."dispatch_link_sessions" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read dispatch link tests" ON public."dispatch_link_tests" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read dispatch links" ON public."dispatch_links" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Users manage own email_campaigns" ON public."email_campaigns" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
ALTER POLICY "Users manage contacts via list ownership" ON public."email_contacts" USING ((EXISTS ( SELECT 1
   FROM email_lists
  WHERE ((email_lists.id = email_contacts.list_id) AND (email_lists.user_id = ( SELECT auth.uid())))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM email_lists
  WHERE ((email_lists.id = email_contacts.list_id) AND (email_lists.user_id = ( SELECT auth.uid()))))));
ALTER POLICY "Users view events via campaign ownership" ON public."email_events" USING ((EXISTS ( SELECT 1
   FROM email_campaigns
  WHERE ((email_campaigns.id = email_events.campaign_id) AND (email_campaigns.user_id = ( SELECT auth.uid())))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM email_campaigns
  WHERE ((email_campaigns.id = email_events.campaign_id) AND (email_campaigns.user_id = ( SELECT auth.uid()))))));
ALTER POLICY "Users manage own email_lists" ON public."email_lists" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
ALTER POLICY "admin read email_send_log" ON public."email_send_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin all email_settings" ON public."email_settings" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Users manage own email_templates" ON public."email_templates" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."cost_center_planned_fixed_cuts"','public."cost_center_planned_variable_cuts"','public."cost_center_store_fixed_costs"','public."cost_center_variable_costs"','public."customer_chat_notes"','public."customer_loyalty_points"','public."customer_prizes"','public."customers_legacy_rebuild_log"','public."dispatch_history"','public."dispatch_link_attempts"','public."dispatch_link_clicks"','public."dispatch_link_sessions"','public."dispatch_link_tests"','public."dispatch_links"','public."email_campaigns"','public."email_contacts"','public."email_events"','public."email_lists"','public."email_send_log"','public."email_settings"','public."email_templates"']::text[] LOOP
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
