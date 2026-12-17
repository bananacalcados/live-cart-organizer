-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."support_outbox"','public."support_settings"','public."support_training_items"','public."support_training_runs"','public."system_settings"','public."templates_carrossel"','public."tiny_fiscal_divergences"','public."tiny_import_errors"','public."tiny_import_runs"','public."tiny_stock_sync_errors"','public."unified_dedup_snapshots"','public."unified_merge_log"','public."user_module_permissions"','public."user_roles"','public."variant_normalization_log"','public."variant_stock_cache"','public."webhook_signature_state"','public."webhook_verification_log"','public."whatsapp_group_responsible"','public."whatsapp_group_responsible_alerts"','public."whatsapp_numbers"']::text[] LOOP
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
ALTER POLICY "Staff reads support outbox" ON public."support_outbox" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "Admins update support settings" ON public."support_settings" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "desk staff reads training items" ON public."support_training_items" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "desk staff reads training runs" ON public."support_training_runs" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "sys_settings_write" ON public."system_settings" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage carousel templates ladder" ON public."templates_carrossel" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can update divergences" ON public."tiny_fiscal_divergences" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view divergences" ON public."tiny_fiscal_divergences" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view tiny errors" ON public."tiny_import_errors" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view tiny runs" ON public."tiny_import_runs" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins manage tiny_stock_sync_errors" ON public."tiny_stock_sync_errors" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin_read_dedup_snapshots" ON public."unified_dedup_snapshots" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin_read_unified_merge_log" ON public."unified_merge_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can delete permissions" ON public."user_module_permissions" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can insert permissions" ON public."user_module_permissions" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins/managers can select permissions" ON public."user_module_permissions" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)) OR (user_id = ( SELECT auth.uid()))));
ALTER POLICY "Admins can delete roles" ON public."user_roles" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can insert roles" ON public."user_roles" WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can select all roles" ON public."user_roles" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Admins can view normalization log" ON public."variant_normalization_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "team reads variant_stock_cache" ON public."variant_stock_cache" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "admin_read" ON public."webhook_signature_state" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admins read webhook verification" ON public."webhook_verification_log" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Auth read group responsible" ON public."whatsapp_group_responsible" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Auth read group responsible alerts" ON public."whatsapp_group_responsible_alerts" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins manage whatsapp_numbers" ON public."whatsapp_numbers" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."support_outbox"','public."support_settings"','public."support_training_items"','public."support_training_runs"','public."system_settings"','public."templates_carrossel"','public."tiny_fiscal_divergences"','public."tiny_import_errors"','public."tiny_import_runs"','public."tiny_stock_sync_errors"','public."unified_dedup_snapshots"','public."unified_merge_log"','public."user_module_permissions"','public."user_roles"','public."variant_normalization_log"','public."variant_stock_cache"','public."webhook_signature_state"','public."webhook_verification_log"','public."whatsapp_group_responsible"','public."whatsapp_group_responsible_alerts"','public."whatsapp_numbers"']::text[] LOOP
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
