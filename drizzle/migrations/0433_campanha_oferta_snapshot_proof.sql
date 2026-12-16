-- Prova da rotina da fotografia diária SEM rodar a leitura pesada: só os caminhos em que ela pula.
-- Tudo numa subtransação desfeita no final.
DO $do$
DECLARE
  v_d uuid := gen_random_uuid();
  v_msg text;
  v_left integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot) THEN
    RAISE NOTICE 'Já existe foto gravada: prova pulada para não mexer nela.';
    RETURN;
  END IF;
  BEGIN
    -- 1) Disparo saindo: a rotina pula (não lê nada pesado).
    INSERT INTO public.dispatch_history (id, template_name, campaign_name, status)
    VALUES (v_d, '__teste_foto__', '__TESTE_FOTO__ em andamento', 'sending');
    v_msg := public.campanha_oferta_snapshot_run();
    IF v_msg <> 'pulou: disparo em andamento' THEN RAISE EXCEPTION 'FALHA S1: %', v_msg; END IF;
    IF EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot) THEN RAISE EXCEPTION 'FALHA S1: gravou foto com disparo em andamento'; END IF;
    RAISE NOTICE 'OK S1: com disparo em andamento a rotina pula e não grava nada';

    -- 2) Foto do dia já existe: a tentativa seguinte sai na hora, mesmo com disparo em andamento ou não.
    INSERT INTO public.campanha_oferta_snapshot (snapshot_date, lido_em, product_id, store_id, regra_aplicada, pares_em_oferta, preco_cheio, preco_com_desconto, loja, tem_foto, desconto_pct)
    VALUES ((now() AT TIME ZONE 'America/Sao_Paulo')::date, now(), gen_random_uuid(), gen_random_uuid(), 'lote_parado', 3, 100, 90, 'TESTE', false, 10);
    DELETE FROM public.dispatch_history WHERE id = v_d;
    v_msg := public.campanha_oferta_snapshot_run();
    IF v_msg <> 'já feita hoje' THEN RAISE EXCEPTION 'FALHA S2: %', v_msg; END IF;
    RAISE NOTICE 'OK S2: com a foto do dia gravada, a nova tentativa não faz nada';

    -- 3) Leituras leves da foto mais recente (sessão do servidor).
    IF (SELECT count(*) FROM public.campanha_oferta_snapshot_latest(NULL, 'lote_parado', 500, 0)) <> 1 THEN RAISE EXCEPTION 'FALHA S3: lista'; END IF;
    IF (SELECT count(*) FROM public.campanha_oferta_snapshot_latest(NULL, 'excesso', 10, 0)) <> 0 THEN RAISE EXCEPTION 'FALHA S3: filtro de regra'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot_resumo() r WHERE r.variacoes = 1 AND r.pares = 3 AND r.valor_cheio = 300 AND r.valor_com_desconto = 270 AND r.variacoes_sem_foto = 1) THEN
      RAISE EXCEPTION 'FALHA S3: resumo';
    END IF;
    RAISE NOTICE 'OK S3: lista paginada e resumo leem a foto mais recente';

    RAISE EXCEPTION 'FOTO_PROVA_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'FOTO_PROVA_ROLLBACK' THEN RAISE; END IF;
  END;
  SELECT count(*) INTO v_left FROM public.campanha_oferta_snapshot;
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou foto fictícia: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.dispatch_history WHERE id = v_d;
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou disparo fictício'; END IF;
  RAISE NOTICE 'PROVA DA FOTO CONCLUÍDA: 3 grupos passaram; dados fictícios desfeitos.';
END;
$do$;
