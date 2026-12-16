-- Fotografia diária das ofertas por tamanho (decisão do Matthews em 16/12/2026).
-- Uma linha por variação+loja por dia de leitura, com tudo o que campanha_oferta_tamanho devolve.
-- Só guarda o resultado da leitura: não altera preço, estoque, oferta, carrinho, PDV, live ou disparo.

CREATE TABLE IF NOT EXISTS public.campanha_oferta_snapshot (
  snapshot_date date NOT NULL,           -- dia da leitura (horário de Brasília)
  lido_em timestamptz NOT NULL,
  product_id uuid NOT NULL,
  store_id uuid NOT NULL,
  parent_sku text,
  sku text,
  produto text,
  cor text,
  tamanho text,
  loja text,
  genero text,
  saldo_atual numeric,
  preco_cheio numeric,
  custo numeric,
  tem_foto boolean,
  tamanho_status text,
  inicio_periodo_parado timestamptz,
  dias_parado integer,
  data_estimada boolean,
  lote_criado_em timestamptz,
  pares_lote numeric,
  pares_lote_vendidos numeric,
  pares_restantes_lote numeric,
  faixa_lote_pct numeric,
  lote_motivo_exclusao text,
  vendas_30d numeric,
  vendas_60d numeric,
  vendas_90d numeric,
  primeira_evidencia_em timestamptz,
  periodo_giro_dias integer,
  periodo_giro_parcial boolean,
  venda_media_diaria numeric,
  cobertura_dias numeric,
  entradas_reposicao_30d numeric,
  entradas_balanco_30d numeric,
  saldo_antigo numeric,
  pares_excesso integer,
  regra_candidata text,
  regra_aplicada text,
  pares_em_oferta integer,
  desconto_pct numeric,
  preco_com_desconto numeric,
  desconto_efetivo_pct numeric,
  motivo_exclusao text,
  quantidade_ofertada_no_calculo integer,
  calculado_em timestamptz,
  lote_origem text,
  entradas_internas_30d numeric,
  PRIMARY KEY (snapshot_date, product_id)
);

COMMENT ON TABLE public.campanha_oferta_snapshot IS
  'Fotografia diária (madrugada) do cálculo das ofertas por tamanho. Guarda 14 dias. Leitura só admin; escrita só pela rotina do servidor.';

REVOKE ALL ON public.campanha_oferta_snapshot FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.campanha_oferta_snapshot TO authenticated;
GRANT ALL ON public.campanha_oferta_snapshot TO service_role;
ALTER TABLE public.campanha_oferta_snapshot ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "campanha_oferta_snapshot admin le" ON public.campanha_oferta_snapshot;
CREATE POLICY "campanha_oferta_snapshot admin le" ON public.campanha_oferta_snapshot
  FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- Rotina da madrugada: grava a foto do dia (uma vez) e apaga fotos com mais de 14 dias.
-- Pula se houver disparo saindo, envio em massa da live rodando ou o recálculo de classificação em execução;
-- a próxima tentativa agendada (uma hora depois) refaz. Já tendo a foto do dia, sai na hora.
CREATE OR REPLACE FUNCTION public.campanha_oferta_snapshot_run(p_force boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
DECLARE
  v_day date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_n integer;
  v_old integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('campanha_oferta_snapshot_run')) THEN
    RETURN 'pulou: outra execução em andamento';
  END IF;
  IF EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date = v_day) THEN
    RETURN 'já feita hoje';
  END IF;
  IF NOT COALESCE(p_force, false) THEN
    IF EXISTS (SELECT 1 FROM public.dispatch_history d WHERE d.status IN ('sending', 'processing')) THEN
      RAISE LOG 'campanha_oferta_snapshot_run: pulou (disparo em andamento)';
      RETURN 'pulou: disparo em andamento';
    END IF;
    IF EXISTS (SELECT 1 FROM public.event_bulk_sends b WHERE b.status IN ('queued', 'processing')) THEN
      RAISE LOG 'campanha_oferta_snapshot_run: pulou (envio em massa da live em andamento)';
      RETURN 'pulou: envio em massa da live em andamento';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_stat_activity a
      WHERE a.pid <> pg_backend_pid() AND a.state = 'active'
        AND a.query ILIKE '%recalculate_lead_temperature%'
        AND a.query NOT ILIKE '%pg_stat_activity%'
    ) THEN
      RAISE LOG 'campanha_oferta_snapshot_run: pulou (recálculo de classificação rodando)';
      RETURN 'pulou: recálculo de classificação rodando';
    END IF;
  END IF;

  INSERT INTO public.campanha_oferta_snapshot (snapshot_date, lido_em, product_id, store_id, parent_sku, sku, produto, cor, tamanho, loja, genero, saldo_atual, preco_cheio, custo, tem_foto, tamanho_status, inicio_periodo_parado, dias_parado, data_estimada, lote_criado_em, pares_lote, pares_lote_vendidos, pares_restantes_lote, faixa_lote_pct, lote_motivo_exclusao, vendas_30d, vendas_60d, vendas_90d, primeira_evidencia_em, periodo_giro_dias, periodo_giro_parcial, venda_media_diaria, cobertura_dias, entradas_reposicao_30d, entradas_balanco_30d, saldo_antigo, pares_excesso, regra_candidata, regra_aplicada, pares_em_oferta, desconto_pct, preco_com_desconto, desconto_efetivo_pct, motivo_exclusao, quantidade_ofertada_no_calculo, calculado_em, lote_origem, entradas_internas_30d)
  SELECT v_day, clock_timestamp(), o.product_id, o.store_id, o.parent_sku, o.sku, o.produto, o.cor, o.tamanho, o.loja, o.genero, o.saldo_atual, o.preco_cheio, o.custo, o.tem_foto, o.tamanho_status, o.inicio_periodo_parado, o.dias_parado, o.data_estimada, o.lote_criado_em, o.pares_lote, o.pares_lote_vendidos, o.pares_restantes_lote, o.faixa_lote_pct, o.lote_motivo_exclusao, o.vendas_30d, o.vendas_60d, o.vendas_90d, o.primeira_evidencia_em, o.periodo_giro_dias, o.periodo_giro_parcial, o.venda_media_diaria, o.cobertura_dias, o.entradas_reposicao_30d, o.entradas_balanco_30d, o.saldo_antigo, o.pares_excesso, o.regra_candidata, o.regra_aplicada, o.pares_em_oferta, o.desconto_pct, o.preco_com_desconto, o.desconto_efetivo_pct, o.motivo_exclusao, o.quantidade_ofertada_no_calculo, o.calculado_em, o.lote_origem, o.entradas_internas_30d
  FROM public.campanha_oferta_tamanho(now()) o;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  DELETE FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date < v_day - 14;
  GET DIAGNOSTICS v_old = ROW_COUNT;

  RETURN format('foto de %s gravada: %s variações; %s linhas antigas apagadas', v_day, v_n, v_old);
END;
$f$;

REVOKE ALL ON FUNCTION public.campanha_oferta_snapshot_run(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_snapshot_run(boolean) TO service_role;

-- Leitura leve da foto mais recente, paginada (teto de 200 linhas). Quem pode ler é decidido pela regra da tabela (admin).
CREATE OR REPLACE FUNCTION public.campanha_oferta_snapshot_latest(
  p_store_id uuid DEFAULT NULL,
  p_regra text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
)
RETURNS SETOF public.campanha_oferta_snapshot
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $f$
  SELECT s.*
  FROM public.campanha_oferta_snapshot s
  WHERE s.snapshot_date = (SELECT max(m.snapshot_date) FROM public.campanha_oferta_snapshot m)
    AND (p_store_id IS NULL OR s.store_id = p_store_id)
    AND (p_regra IS NULL OR s.regra_aplicada = p_regra)
  ORDER BY s.product_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$f$;

REVOKE ALL ON FUNCTION public.campanha_oferta_snapshot_latest(uuid, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_snapshot_latest(uuid, text, integer, integer) TO authenticated, service_role;

-- Totais da foto mais recente por loja, regra e desconto (para cartões de resumo das telas futuras).
CREATE OR REPLACE FUNCTION public.campanha_oferta_snapshot_resumo()
RETURNS TABLE (
  snapshot_date date,
  lido_em timestamptz,
  store_id uuid,
  loja text,
  regra_aplicada text,
  desconto_pct numeric,
  variacoes bigint,
  pares bigint,
  valor_cheio numeric,
  valor_com_desconto numeric,
  variacoes_sem_foto bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $f$
  SELECT s.snapshot_date, max(s.lido_em), s.store_id, s.loja, s.regra_aplicada, s.desconto_pct,
    count(*), sum(s.pares_em_oferta)::bigint,
    sum(s.pares_em_oferta * s.preco_cheio), sum(s.pares_em_oferta * s.preco_com_desconto),
    count(*) FILTER (WHERE NOT COALESCE(s.tem_foto, false))
  FROM public.campanha_oferta_snapshot s
  WHERE s.snapshot_date = (SELECT max(m.snapshot_date) FROM public.campanha_oferta_snapshot m)
    AND s.regra_aplicada IN ('lote_parado', 'excesso')
  GROUP BY s.snapshot_date, s.store_id, s.loja, s.regra_aplicada, s.desconto_pct;
$f$;

REVOKE ALL ON FUNCTION public.campanha_oferta_snapshot_resumo() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_snapshot_resumo() TO authenticated, service_role;
