-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."secretary_messages"','public."secretary_reminders"','public."secretary_settings"','public."security_events"','public."shipment_unmapped_last_events"','public."shopify_live_order_locks"','public."shopify_live_order_syncs"','public."shopify_variant_mirror"','public."short_links"','public."sticky_notes"','public."stock_inventory_cycles"','public."stock_label_batch_items"','public."stock_label_batches"','public."strategy_tasks"','public."support_agent_scripts"','public."support_ai_attempts"','public."support_ai_calls"','public."support_auto_suggestions"','public."support_channel_pauses"','public."support_finalization_log"','public."support_finalizations"']::text[] LOOP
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
ALTER POLICY "Users manage own secretary messages" ON public."secretary_messages" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
ALTER POLICY "Users manage own secretary reminders" ON public."secretary_reminders" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
ALTER POLICY "Users manage own secretary settings" ON public."secretary_settings" USING ((user_id = ( SELECT auth.uid()))) WITH CHECK ((user_id = ( SELECT auth.uid())));
ALTER POLICY "admin_read" ON public."security_events" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins read unmapped tracking events" ON public."shipment_unmapped_last_events" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view Shopify live order locks" ON public."shopify_live_order_locks" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can update Shopify live order syncs" ON public."shopify_live_order_syncs" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view Shopify live order syncs" ON public."shopify_live_order_syncs" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "staff_all_shopify_variant_mirror" ON public."shopify_variant_mirror" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Equipe cria links curtos" ON public."short_links" WITH CHECK ((EXISTS ( SELECT 1
   FROM user_roles r
  WHERE (r.user_id = ( SELECT auth.uid())))));
ALTER POLICY "Equipe lê links curtos" ON public."short_links" USING ((EXISTS ( SELECT 1
   FROM user_roles r
  WHERE (r.user_id = ( SELECT auth.uid())))));
ALTER POLICY "Admin can delete own sticky notes" ON public."sticky_notes" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) AND (user_id = ( SELECT auth.uid()))));
ALTER POLICY "Admin can insert own sticky notes" ON public."sticky_notes" WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) AND (user_id = ( SELECT auth.uid()))));
ALTER POLICY "Admin can update own sticky notes" ON public."sticky_notes" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) AND (user_id = ( SELECT auth.uid())))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) AND (user_id = ( SELECT auth.uid()))));
ALTER POLICY "Admin can view own + shared sticky notes" ON public."sticky_notes" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) AND ((user_id = ( SELECT auth.uid())) OR (is_shared = true))));
ALTER POLICY "sic_read" ON public."stock_inventory_cycles" USING (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)));
ALTER POLICY "slbi_read" ON public."stock_label_batch_items" USING (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)));
ALTER POLICY "slb_read" ON public."stock_label_batches" USING (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)));
ALTER POLICY "Authenticated users full access" ON public."strategy_tasks" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "equipe de trocas le roteiro" ON public."support_agent_scripts" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "admin le tentativas de ia" ON public."support_ai_attempts" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "admin le chamadas de ia" ON public."support_ai_calls" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "desk staff reads suggestions" ON public."support_auto_suggestions" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "Equipe lê pausas do suporte" ON public."support_channel_pauses" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "support_finalization_log_staff_read" ON public."support_finalization_log" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
ALTER POLICY "support_finalizations_staff_read" ON public."support_finalizations" USING (( SELECT _exchange_desk_staff(( SELECT auth.uid()))));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."secretary_messages"','public."secretary_reminders"','public."secretary_settings"','public."security_events"','public."shipment_unmapped_last_events"','public."shopify_live_order_locks"','public."shopify_live_order_syncs"','public."shopify_variant_mirror"','public."short_links"','public."sticky_notes"','public."stock_inventory_cycles"','public."stock_label_batch_items"','public."stock_label_batches"','public."strategy_tasks"','public."support_agent_scripts"','public."support_ai_attempts"','public."support_ai_calls"','public."support_auto_suggestions"','public."support_channel_pauses"','public."support_finalization_log"','public."support_finalizations"']::text[] LOOP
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
