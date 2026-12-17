-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."loyalty_config"','public."loyalty_points_log"','public."loyalty_prize_tiers"','public."mercadopago_accounts"','public."meta_audience_definitions"','public."meta_audience_sync_runs"','public."meta_capi_lead_events"','public."meta_capi_offline_log"','public."meta_capi_purchase_log"','public."model_number_tokens"','public."module_access_log"','public."nfe_distribuicao_state"','public."nfe_received"','public."nfe_received_events"','public."order_shopify_history"','public."orders_deleted_log"','public."orphan_payments"','public."payment_method_fees"','public."pos_push_skip_stats"','public."pos_sales_cpf_backfill_log"']::text[] LOOP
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
ALTER POLICY "Auth access loyalty_config" ON public."loyalty_config" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Auth access loyalty_points_log" ON public."loyalty_points_log" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Auth access loyalty_prize_tiers" ON public."loyalty_prize_tiers" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "lp_leads_team_all" ON public."lp_leads" USING (( SELECT is_team_member(( SELECT auth.uid())))) WITH CHECK (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "Admins can delete MP accounts" ON public."mercadopago_accounts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can insert MP accounts" ON public."mercadopago_accounts" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can update MP accounts" ON public."mercadopago_accounts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view MP accounts" ON public."mercadopago_accounts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read audience defs" ON public."meta_audience_definitions" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read audience runs" ON public."meta_audience_sync_runs" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view capi lead events" ON public."meta_capi_lead_events" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view meta capi offline logs" ON public."meta_capi_offline_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view meta capi purchase logs" ON public."meta_capi_purchase_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "team reads model_number_tokens" ON public."model_number_tokens" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "Admins can read access log" ON public."module_access_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage distribuicao_state" ON public."nfe_distribuicao_state" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage nfe_received" ON public."nfe_received" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins read nfe_received" ON public."nfe_received" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins insert nfe_received_events" ON public."nfe_received_events" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins read nfe_received_events" ON public."nfe_received_events" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins/managers can insert shopify history" ON public."order_shopify_history" WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Admins/managers can view shopify history" ON public."order_shopify_history" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "odl_read" ON public."orders_deleted_log" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'admin'::text))));
ALTER POLICY "Events team reads orphan payments" ON public."orphan_payments" USING (( SELECT has_module_access(( SELECT auth.uid()), 'events'::text)));
ALTER POLICY "Admins manage fees" ON public."payment_method_fees" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "pos_push_skip_stats_admin_read" ON public."pos_push_skip_stats" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read cpf backfill log" ON public."pos_sales_cpf_backfill_log" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."loyalty_config"','public."loyalty_points_log"','public."loyalty_prize_tiers"','public."mercadopago_accounts"','public."meta_audience_definitions"','public."meta_audience_sync_runs"','public."meta_capi_lead_events"','public."meta_capi_offline_log"','public."meta_capi_purchase_log"','public."model_number_tokens"','public."module_access_log"','public."nfe_distribuicao_state"','public."nfe_received"','public."nfe_received_events"','public."order_shopify_history"','public."orders_deleted_log"','public."orphan_payments"','public."payment_method_fees"','public."pos_push_skip_stats"','public."pos_sales_cpf_backfill_log"']::text[] LOOP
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
