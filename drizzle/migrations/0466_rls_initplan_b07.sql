-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."provider_costs"','public."public_catalog_visits"','public."purchase_grade_types"','public."purchase_invoice_installments"','public."purchase_invoice_items"','public."purchase_invoices"','public."purchase_request_item_changes"','public."purchase_request_items"','public."purchase_requests"','public."ravena_customers"','public."refund_settings"','public."rh_avaliacoes"','public."rh_avisos"','public."rh_bairros_proximos"','public."rh_candidatos"','public."rh_cenarios"','public."rh_experiencias"','public."rh_links"','public."rh_respostas_teste"','public."rh_settings"','public."rh_vagas"']::text[] LOOP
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
ALTER POLICY "admins write provider_costs_new" ON public."provider_costs" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Staff read public catalog visits" ON public."public_catalog_visits" USING ((EXISTS ( SELECT 1
   FROM user_roles r
  WHERE (r.user_id = ( SELECT auth.uid())))));
ALTER POLICY "staff grade types" ON public."purchase_grade_types" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "inventory users can manage installments" ON public."purchase_invoice_installments" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))) WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view installments" ON public."purchase_invoice_installments" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can manage invoice_items" ON public."purchase_invoice_items" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))) WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view invoice_items" ON public."purchase_invoice_items" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can delete purchase_invoices" ON public."purchase_invoices" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can insert purchase_invoices" ON public."purchase_invoices" WITH CHECK ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can update purchase_invoices" ON public."purchase_invoices" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "inventory users can view purchase_invoices" ON public."purchase_invoices" USING ((( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "staff item changes read" ON public."purchase_request_item_changes" USING ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "staff purchase items" ON public."purchase_request_items" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "staff purchase requests" ON public."purchase_requests" USING ((( SELECT auth.uid()) IS NOT NULL)) WITH CHECK ((( SELECT auth.uid()) IS NOT NULL));
ALTER POLICY "Admins manage ravena_customers" ON public."ravena_customers" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "Admins e operadores de estorno leem refund_settings" ON public."refund_settings" USING ((( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'estornos'::text))));
ALTER POLICY "rh admin le" ON public."rh_avaliacoes" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin le" ON public."rh_avisos" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin" ON public."rh_bairros_proximos" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin le" ON public."rh_candidatos" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin" ON public."rh_cenarios" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin le" ON public."rh_experiencias" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin le" ON public."rh_links" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin le" ON public."rh_respostas_teste" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin" ON public."rh_settings" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
ALTER POLICY "rh admin" ON public."rh_vagas" USING (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))) WITH CHECK (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY['public."provider_costs"','public."public_catalog_visits"','public."purchase_grade_types"','public."purchase_invoice_installments"','public."purchase_invoice_items"','public."purchase_invoices"','public."purchase_request_item_changes"','public."purchase_request_items"','public."purchase_requests"','public."ravena_customers"','public."refund_settings"','public."rh_avaliacoes"','public."rh_avisos"','public."rh_bairros_proximos"','public."rh_candidatos"','public."rh_cenarios"','public."rh_experiencias"','public."rh_links"','public."rh_respostas_teste"','public."rh_settings"','public."rh_vagas"']::text[] LOOP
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
