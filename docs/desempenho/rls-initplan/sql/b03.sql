-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."event_bulk_send_items"','public."event_bulk_sends"','public."exchange_message_templates"','public."exchange_request_events"','public."exchange_requests"','public."expedition_unscannable_items"','public."financial_agent_audit"','public."financial_agent_authorized_users"','public."financial_agent_invite_tokens"','public."financial_agent_receipts"','public."financial_agent_sessions"','public."financial_categories"','public."fiscal_documents"','public."fiscal_gateway_company_config"','public."fiscal_gateway_company_map"','public."fiscal_holidays"','public."fiscal_operations"','public."fiscal_sequences"','public."fiscal_webhook_events"','public."gateway_refunds"','public."gateway_split_config"']::text[] LOOP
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
ALTER POLICY "crossell_item_owner" ON public."event_bulk_send_items" USING ((NOT (EXISTS ( SELECT 1
   FROM event_bulk_sends s
  WHERE ((s.id = event_bulk_send_items.send_id) AND s.manual_blocks AND (NOT ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))))))));
ALTER POLICY "crossell_execution_owner" ON public."event_bulk_sends" USING (((NOT manual_blocks) OR ( SELECT has_module_access(( SELECT auth.uid()), 'events'::text))));
ALTER POLICY "Admin edits exchange templates" ON public."exchange_message_templates" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Staff reads exchange templates" ON public."exchange_message_templates" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "Staff reads exchange history" ON public."exchange_request_events" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "Staff manages exchange_requests" ON public."exchange_requests" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid())))) WITH CHECK (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "Authenticated users can insert unscannable items" ON public."expedition_unscannable_items" WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can update unscannable items" ON public."expedition_unscannable_items" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can view unscannable items" ON public."expedition_unscannable_items" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins read agent audit" ON public."financial_agent_audit" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage agent users" ON public."financial_agent_authorized_users" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage invite tokens" ON public."financial_agent_invite_tokens" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage agent receipts" ON public."financial_agent_receipts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins read agent sessions" ON public."financial_agent_sessions" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Authenticated users can manage financial_categories" ON public."financial_categories" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins manage fiscal_documents" ON public."fiscal_documents" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "POS users view fiscal_documents" ON public."fiscal_documents" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'expedition'::text))));
ALTER POLICY "Admins can update fiscal gateway company config" ON public."fiscal_gateway_company_config" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can delete fiscal gateway company map" ON public."fiscal_gateway_company_map" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can insert fiscal gateway company map" ON public."fiscal_gateway_company_map" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can update fiscal gateway company map" ON public."fiscal_gateway_company_map" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin all fiscal_holidays" ON public."fiscal_holidays" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage fiscal_operations" ON public."fiscal_operations" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage fiscal_sequences" ON public."fiscal_sequences" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can read fiscal webhook events" ON public."fiscal_webhook_events" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins e permissao estornos leem estornos" ON public."gateway_refunds" USING (( SELECT has_module_access(( SELECT auth.uid()), 'estornos'::text)));
ALTER POLICY "admins insert split" ON public."gateway_split_config" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read split" ON public."gateway_split_config" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins update split" ON public."gateway_split_config" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."event_bulk_send_items"','public."event_bulk_sends"','public."exchange_message_templates"','public."exchange_request_events"','public."exchange_requests"','public."expedition_unscannable_items"','public."financial_agent_audit"','public."financial_agent_authorized_users"','public."financial_agent_invite_tokens"','public."financial_agent_receipts"','public."financial_agent_sessions"','public."financial_categories"','public."fiscal_documents"','public."fiscal_gateway_company_config"','public."fiscal_gateway_company_map"','public."fiscal_holidays"','public."fiscal_operations"','public."fiscal_sequences"','public."fiscal_webhook_events"','public."gateway_refunds"','public."gateway_split_config"']::text[] LOOP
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
