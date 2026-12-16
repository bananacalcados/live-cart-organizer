-- Prova da gravação do "número que calça" informado no cadastro da live. Subtransação desfeita no final.
DO $do$
DECLARE
  v_id uuid := gen_random_uuid();
  v_s text; v_d text; v_n integer; r record; v_left integer;
BEGIN
  BEGIN
    INSERT INTO public.customers_unified (id, name, phone_e164) VALUES (v_id, 'TESTE NUMERO QUE CALCA', '5511900004217');
    SELECT phone_suffix8, ddd INTO v_s, v_d FROM public.customers_unified WHERE id = v_id;
    IF v_s IS NULL OR v_d IS NULL THEN
      UPDATE public.customers_unified SET phone_suffix8 = '00004217', ddd = '11' WHERE id = v_id;
      SELECT phone_suffix8, ddd INTO v_s, v_d FROM public.customers_unified WHERE id = v_id;
    END IF;
    IF EXISTS (SELECT 1 FROM public.customers_unified WHERE phone_suffix8 = v_s AND ddd = v_d AND id <> v_id) THEN
      RAISE EXCEPTION 'Telefone de teste coincide com cliente real: prova interrompida sem alterar nada';
    END IF;

    v_n := public.selfservice_save_shoe_size(v_s, v_d, 37);
    SELECT shoe_size, shoe_size_source, shoe_size_updated_at INTO r FROM public.customers_unified WHERE id = v_id;
    IF v_n <> 1 OR r.shoe_size <> '37' OR r.shoe_size_source <> 'cliente' OR r.shoe_size_updated_at IS NULL THEN RAISE EXCEPTION 'FALHA N1: % %', v_n, to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK N1: número válido é gravado como informado pela cliente, com data';

    IF public.selfservice_save_shoe_size(v_s, v_d, 37) <> 0 THEN RAISE EXCEPTION 'FALHA N2'; END IF;
    RAISE NOTICE 'OK N2: mesmo número de novo não regrava a ficha';

    IF public.selfservice_save_shoe_size(v_s, v_d, 16) <> 0 OR public.selfservice_save_shoe_size(v_s, v_d, 47) <> 0
       OR public.selfservice_save_shoe_size(v_s, v_d, NULL) <> 0 OR public.selfservice_save_shoe_size('123', v_d, 37) <> 0 THEN RAISE EXCEPTION 'FALHA N3'; END IF;
    SELECT shoe_size INTO r FROM public.customers_unified WHERE id = v_id;
    IF r.shoe_size <> '37' THEN RAISE EXCEPTION 'FALHA N3: mudou para %', r.shoe_size; END IF;
    RAISE NOTICE 'OK N3: fora de 17 a 46, vazio ou telefone inválido não gravam nada';

    UPDATE public.customers_unified SET shoe_size = '38', shoe_size_source = 'equipe' WHERE id = v_id;
    IF public.selfservice_save_shoe_size(v_s, v_d, 36) <> 0 THEN RAISE EXCEPTION 'FALHA N4'; END IF;
    SELECT shoe_size, shoe_size_source INTO r FROM public.customers_unified WHERE id = v_id;
    IF r.shoe_size <> '38' OR r.shoe_size_source <> 'equipe' THEN RAISE EXCEPTION 'FALHA N4: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK N4: número digitado pela equipe não é sobrescrito pelo cadastro da live';

    UPDATE public.customers_unified SET shoe_size = '35', shoe_size_source = 'inferido' WHERE id = v_id;
    IF public.selfservice_save_shoe_size(v_s, v_d, 36) <> 1 THEN RAISE EXCEPTION 'FALHA N5'; END IF;
    SELECT shoe_size, shoe_size_source INTO r FROM public.customers_unified WHERE id = v_id;
    IF r.shoe_size <> '36' OR r.shoe_size_source <> 'cliente' THEN RAISE EXCEPTION 'FALHA N5: %', to_jsonb(r)::text; END IF;
    RAISE NOTICE 'OK N5: número estimado pelas compras é substituído pelo que a cliente informou';

    UPDATE public.customers_unified SET shoe_size = '39', shoe_size_source = NULL WHERE id = v_id;
    IF public.selfservice_save_shoe_size(v_s, v_d, 36) <> 1 THEN RAISE EXCEPTION 'FALHA N6'; END IF;
    RAISE NOTICE 'OK N6: número antigo sem origem é substituído pelo que a cliente informou';

    BEGIN
      UPDATE public.customers_unified SET shoe_size_source = 'outro' WHERE id = v_id;
      RAISE EXCEPTION 'FALHA N7: origem inválida foi aceita';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    RAISE NOTICE 'OK N7: origem só aceita cliente, equipe ou inferido';

    RAISE EXCEPTION 'NUMERO_PROVA_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'NUMERO_PROVA_ROLLBACK' THEN RAISE; END IF;
  END;
  SELECT count(*) INTO v_left FROM public.customers_unified WHERE id = v_id;
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou cliente fictícia'; END IF;
  RAISE NOTICE 'PROVA DO NÚMERO CONCLUÍDA: 7 grupos passaram; dados fictícios desfeitos.';
END;
$do$;
