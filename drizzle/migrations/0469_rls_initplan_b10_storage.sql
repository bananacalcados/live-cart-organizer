-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.
-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.
SET LOCAL lock_timeout = '800ms';
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'before';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY[]::text[] LOOP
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
ALTER POLICY "Admins can delete fiscal certificates" ON storage."objects" USING (((bucket_id = 'fiscal-certificates'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins can read fiscal certificates" ON storage."objects" USING (((bucket_id = 'fiscal-certificates'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins can update fiscal certificates" ON storage."objects" USING (((bucket_id = 'fiscal-certificates'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))) WITH CHECK (((bucket_id = 'fiscal-certificates'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins can upload fiscal certificates" ON storage."objects" WITH CHECK (((bucket_id = 'fiscal-certificates'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins delete financial receipts" ON storage."objects" USING (((bucket_id = 'financial-receipts'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins read financial receipts" ON storage."objects" USING (((bucket_id = 'financial-receipts'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins update financial receipts" ON storage."objects" USING (((bucket_id = 'financial-receipts'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))) WITH CHECK (((bucket_id = 'financial-receipts'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Admins upload financial receipts" ON storage."objects" WITH CHECK (((bucket_id = 'financial-receipts'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "Auth delete event-landing-assets" ON storage."objects" USING (((bucket_id = 'event-landing-assets'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Auth update event-landing-assets" ON storage."objects" USING (((bucket_id = 'event-landing-assets'::text) AND ( SELECT is_team_member(( SELECT auth.uid()))))) WITH CHECK (((bucket_id = 'event-landing-assets'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Auth upload event-landing-assets" ON storage."objects" WITH CHECK (((bucket_id = 'event-landing-assets'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated delete marketing-attachments" ON storage."objects" USING (((bucket_id = 'marketing-attachments'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated delete media" ON storage."objects" USING (((bucket_id = 'media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated update marketing-attachments" ON storage."objects" USING (((bucket_id = 'marketing-attachments'::text) AND ( SELECT is_team_member(( SELECT auth.uid()))))) WITH CHECK (((bucket_id = 'marketing-attachments'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated update media" ON storage."objects" USING (((bucket_id = 'media'::text) AND ( SELECT is_team_member(( SELECT auth.uid()))))) WITH CHECK (((bucket_id = 'media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated upload media" ON storage."objects" WITH CHECK (((bucket_id = 'media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Authenticated write marketing-attachments" ON storage."objects" WITH CHECK (((bucket_id = 'marketing-attachments'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "Inventory users can delete product images" ON storage."objects" USING (((bucket_id = 'product-images'::text) AND (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))));
ALTER POLICY "Inventory users can update product images" ON storage."objects" USING (((bucket_id = 'product-images'::text) AND (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))));
ALTER POLICY "Inventory users can upload product images" ON storage."objects" WITH CHECK (((bucket_id = 'product-images'::text) AND (( SELECT has_module_access(( SELECT auth.uid()), 'inventory'::text)) OR ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)))));
ALTER POLICY "admin read accountant packages" ON storage."objects" USING (((bucket_id = 'accountant-packages'::text) AND ( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role))));
ALTER POLICY "finance reads boletos storage" ON storage."objects" USING (((bucket_id = 'boletos'::text) AND (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text)))));
ALTER POLICY "fiscal staff reads fiscal-documents" ON storage."objects" USING (((bucket_id = 'fiscal-documents'::text) AND (( SELECT has_role(( SELECT auth.uid()), 'admin'::app_role)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'pos'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'expedition'::text)) OR ( SELECT has_module_access(( SELECT auth.uid()), 'management'::text)))));
ALTER POLICY "team deletes chat-media" ON storage."objects" USING (((bucket_id = 'chat-media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team deletes payment receipts" ON storage."objects" USING (((bucket_id = 'payment-receipts'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team reads payment receipts" ON storage."objects" USING (((bucket_id = 'payment-receipts'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team updates chat-media" ON storage."objects" USING (((bucket_id = 'chat-media'::text) AND ( SELECT is_team_member(( SELECT auth.uid()))))) WITH CHECK (((bucket_id = 'chat-media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team uploads chat-media" ON storage."objects" WITH CHECK (((bucket_id = 'chat-media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team uploads payment receipts" ON storage."objects" WITH CHECK (((bucket_id = 'payment-receipts'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
ALTER POLICY "team uploads whatsapp-media" ON storage."objects" WITH CHECK (((bucket_id = 'whatsapp-media'::text) AND ( SELECT is_team_member(( SELECT auth.uid())))));
DO $chk$
DECLARE t text; u text; n bigint; phase text := 'after';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY ARRAY[]::text[] LOOP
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
