-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."pos_sales_cpf_pending"','public."pos_stores"','public."prize_wheel_segments"','public."product_capture_items"','public."product_capture_sessions"','public."product_code_category_map"','public."product_code_letters"','public."product_color_codes"','public."product_color_photos"','public."product_color_shopify_alias"','public."product_colors"','public."product_dedup_index"','public."product_restock_flags"','public."product_sizes"','public."product_stock_movements"','public."product_variants"','public."product_visual_tags"','public."product_wait_notifications"','public."products_master"','public."profiles"']::text[] LOOP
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
ALTER POLICY "admins read cpf pending" ON public."pos_sales_cpf_pending" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "admins resolve cpf pending" ON public."pos_sales_cpf_pending" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Authenticated users can manage stock adjustments" ON public."pos_stock_adjustments" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins and managers can delete stores" ON public."pos_stores" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Admins and managers can insert stores" ON public."pos_stores" WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Admins and managers can update stores" ON public."pos_stores" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role)))) WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_role(( SELECT auth.uid()), 'manager'::app_role))));
ALTER POLICY "Auth access prize_wheel_segments" ON public."prize_wheel_segments" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can manage capture items" ON public."product_capture_items" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Authenticated users can manage capture sessions" ON public."product_capture_sessions" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "staff_read" ON public."product_code_category_map" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "inventory_staff_update" ON public."product_code_letters" USING (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)));
ALTER POLICY "staff_read" ON public."product_code_letters" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "inventory_staff_insert" ON public."product_color_codes" WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)));
ALTER POLICY "staff_read" ON public."product_color_codes" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "inventory users delete color photos" ON public."product_color_photos" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users insert color photos" ON public."product_color_photos" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users update color photos" ON public."product_color_photos" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))) WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users view color photos" ON public."product_color_photos" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "team manages color alias" ON public."product_color_shopify_alias" USING (( SELECT is_team_member(( SELECT auth.uid())))) WITH CHECK (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "inventory users can delete product_colors" ON public."product_colors" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert product_colors" ON public."product_colors" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can update product_colors" ON public."product_colors" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view product_colors" ON public."product_colors" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins can update dedup index" ON public."product_dedup_index" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins can view dedup index" ON public."product_dedup_index" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins manage restock flags" ON public."product_restock_flags" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "inventory users can delete product_sizes" ON public."product_sizes" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert product_sizes" ON public."product_sizes" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can update product_sizes" ON public."product_sizes" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view product_sizes" ON public."product_sizes" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert stock_movements" ON public."product_stock_movements" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view stock_movements" ON public."product_stock_movements" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can delete product_variants" ON public."product_variants" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert product_variants" ON public."product_variants" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can update product_variants" ON public."product_variants" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view product_variants" ON public."product_variants" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins manage visual tags" ON public."product_visual_tags" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "team reads visual tags" ON public."product_visual_tags" USING (( SELECT is_team_member(( SELECT auth.uid()))));
ALTER POLICY "POS module can manage product wait notifications" ON public."product_wait_notifications" USING (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text))) WITH CHECK (( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)));
ALTER POLICY "inventory users can delete products_master" ON public."products_master" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert products_master" ON public."products_master" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can update products_master" ON public."products_master" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view products_master" ON public."products_master" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins can insert profiles" ON public."profiles" WITH CHECK ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR (user_id = ( SELECT auth.uid()))));
ALTER POLICY "Users can update own profile" ON public."profiles" USING ((user_id = ( SELECT auth.uid())));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."pos_sales_cpf_pending"','public."pos_stores"','public."prize_wheel_segments"','public."product_capture_items"','public."product_capture_sessions"','public."product_code_category_map"','public."product_code_letters"','public."product_color_codes"','public."product_color_photos"','public."product_color_shopify_alias"','public."product_colors"','public."product_dedup_index"','public."product_restock_flags"','public."product_sizes"','public."product_stock_movements"','public."product_variants"','public."product_visual_tags"','public."product_wait_notifications"','public."products_master"','public."profiles"']::text[] LOOP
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
