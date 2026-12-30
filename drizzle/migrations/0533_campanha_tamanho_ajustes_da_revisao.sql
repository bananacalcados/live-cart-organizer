-- Campanha por tamanho — ajustes da revisão independente (30/12/2026). Nada é ligado nem enviado.

-- 1) Barrar no meio do envio: só solta quem AINDA NÃO recebeu. Quem já recebeu continua no público
--    (o botão dela funciona, ela conta no intervalo de dias, na alternância e no resultado).
CREATE OR REPLACE FUNCTION public._campanha_tamanho_soltar(p_dispatch_id uuid, p_motivo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE public.dispatch_recipients SET status = 'blocked', last_error = 'campanha por tamanho: ' || COALESCE(p_motivo, 'barrada'), lease_until = NULL
   WHERE dispatch_id = p_dispatch_id AND status = 'pending';
  DELETE FROM public.campanha_oferta_publico m
   WHERE m.dispatch_id = p_dispatch_id AND NOT m.is_test AND m.quero_at IS NULL AND m.nao_quero_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients dr
                      WHERE dr.dispatch_id = p_dispatch_id AND dr.unified_customer_id = m.customer_id
                        AND dr.status IN ('sent', 'delivered', 'read', 'leased'));
  UPDATE public.campanha_tamanho_execucoes SET status = 'barrado', motivo = p_motivo, updated_at = now() WHERE dispatch_id = p_dispatch_id;
END $$;
REVOKE ALL ON FUNCTION public._campanha_tamanho_soltar(uuid, text) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.campanha_tamanho_barrar(uuid, text, text, boolean)'::regprocedure);
  d := replace(d, E'  PERFORM public.campanha_tamanho_limpar_envio(p_dispatch_id, v_motivo);\n  UPDATE public.campanha_tamanho_execucoes SET status = ''barrado'', motivo = v_motivo, updated_at = now() WHERE id = x.id;',
                  E'  PERFORM public._campanha_tamanho_soltar(p_dispatch_id, v_motivo);');
  IF position('_campanha_tamanho_soltar' IN d) = 0 THEN RAISE EXCEPTION 'barrar não foi ajustado'; END IF;
  EXECUTE d;
  d := pg_get_functiondef('public.campanha_tamanho_categoria(uuid, text, text)'::regprocedure);
  d := replace(d, E'    PERFORM public.campanha_tamanho_limpar_envio(x.dispatch_id, ''modelo_nao_utilidade'');\n    UPDATE public.campanha_tamanho_execucoes SET status = ''barrado'', motivo = ''modelo_nao_utilidade'', updated_at = now() WHERE dispatch_id = x.dispatch_id;',
                  E'    PERFORM public._campanha_tamanho_soltar(x.dispatch_id, ''modelo_nao_utilidade'');');
  IF position('_campanha_tamanho_soltar' IN d) = 0 THEN RAISE EXCEPTION 'categoria não foi ajustada'; END IF;
  EXECUTE d;

  -- 2) Alternância só manda esperar o outro assunto quando a classificação da cliente PODE receber esse assunto
  --    (hoje cliente morna não recebe lançamento: sem isso ela ficaria sem receber nada).
  d := pg_get_functiondef('public.campanha_tamanho_executar(uuid)'::regprocedure);
  d := replace(d, E'    AND NOT (c.shoe_size = ANY (COALESCE(v_outro, ''{}''::text[]))\n',
                  E'    AND NOT (c.shoe_size = ANY (COALESCE(v_outro, ''{}''::text[]))\n'
                  || E'             AND EXISTS (SELECT 1 FROM public.dispatch_touch_limits lo WHERE lo.classificacao = c.classificacao_disparo\n'
                  || E'                          AND (CASE WHEN r.assunto = ''oferta'' THEN ''lancamento'' ELSE ''oferta'' END) = ANY (lo.tipos_permitidos))\n');
  IF position('dispatch_touch_limits lo' IN d) = 0 THEN RAISE EXCEPTION 'alternância não foi ajustada'; END IF;
  EXECUTE d;
END $$;

-- 3) Teste individual: funciona também em campanha de lançamentos e a linha de teste leva o assunto e a campanha.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_teste(p_id uuid, p_phone text, p_size text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_slug text; v_res jsonb; v_camp text; v_digits text; v_key text; v_cust record; v_token uuid;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Salve a campanha antes de testar.'; END IF;
  SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = r.event_id;
  v_camp := 'teste-' || r.event_id::text || '-' || to_char(now(), 'YYYY-MM-DD');
  IF r.assunto = 'lancamento' THEN
    IF COALESCE(p_size, '') !~ '^[0-9]{2}$' THEN RAISE EXCEPTION 'Informe o número (dois dígitos).'; END IF;
    v_digits := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
    IF length(v_digits) IN (10, 11) THEN v_digits := '55' || v_digits; END IF;
    v_key := public.automation_phone_key(v_digits);
    IF v_digits !~ '^55[0-9]{10,11}$' OR length(v_key) <> 10 THEN RAISE EXCEPTION 'Telefone de teste inválido: use DDD + número.'; END IF;
    SELECT c.id, c.name INTO v_cust FROM public.customers_unified c
     WHERE c.phone_suffix8 = right(v_key, 8) AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
     ORDER BY c.last_purchase_at DESC NULLS LAST LIMIT 1;
    DELETE FROM public.campanha_oferta_publico WHERE campanha = v_camp AND is_test AND phone_key <> v_key;
    INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo, is_test, assunto, rotina_id)
    VALUES (v_camp, r.event_id, p_size, v_cust.id, v_digits, v_key, v_cust.name, 'teste', 'envio', true, 'lancamento', r.id)
    ON CONFLICT (campanha, phone_key) DO UPDATE
      SET tamanho = EXCLUDED.tamanho, is_test = true, grupo = 'envio', created_at = now(), assunto = 'lancamento', rotina_id = EXCLUDED.rotina_id,
          quero_at = NULL, quero_message_id = NULL, link_sent_at = NULL, nao_quero_at = NULL, fotos_at = NULL, aceite_tipo = NULL, fotos_enviadas = 0
    RETURNING id INTO v_token;
    RETURN jsonb_build_object('teste', true, 'campanha', v_camp, 'tamanho', p_size, 'envio', 1, 'controle', 0, 'token', v_token, 'slug', v_slug, 'link', NULL);
  END IF;
  v_res := public.campanha_oferta_publico_montar(v_camp, r.event_id, p_size, NULL, NULL, 1, p_phone);
  UPDATE public.campanha_oferta_publico SET assunto = 'oferta', rotina_id = r.id WHERE id = (v_res->>'token')::uuid AND is_test;
  RETURN v_res || jsonb_build_object('slug', v_slug,
    'link', 'https://checkout.bananacalcados.com.br/pedido/' || v_slug || '/vitrine?n=' || p_size || '&t=' || (v_res->>'token'));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_teste(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_teste(uuid, text, text) TO authenticated, service_role;
