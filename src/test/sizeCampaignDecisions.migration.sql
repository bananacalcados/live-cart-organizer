-- Campanha por tamanho — decisões do Matthews de 30/12 (tarde). Campanha continua desligada; nada é enviado.

-- 1) Botão negativo: por padrão só registra "não quis desta vez" e a cliente segue no rodízio normal.
--    Descadastro continua por PARAR / pedido explícito, ou quando a campanha escolher "descadastrar".
ALTER TABLE public.campanha_tamanho_rotinas ADD COLUMN IF NOT EXISTS botao_recusa_efeito text NOT NULL DEFAULT 'pular';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campanha_tamanho_rotinas_recusa_efeito_ck') THEN
    ALTER TABLE public.campanha_tamanho_rotinas ADD CONSTRAINT campanha_tamanho_rotinas_recusa_efeito_ck CHECK (botao_recusa_efeito IN ('pular', 'descadastrar'));
  END IF;
END $$;
COMMENT ON COLUMN public.campanha_tamanho_rotinas.botao_recusa_efeito IS 'O que o botão negativo faz: pular (padrão: não quis desta vez, segue no rodízio) ou descadastrar (igual ao PARAR).';

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.campanha_oferta_botao_claim(text, text, text)'::regprocedure);
  d := replace(d, E'    RETURN jsonb_build_object(''action'', ''opt_out'', ''first'', m.nao_quero_at IS NULL, ''is_test'', m.is_test, ''member_id'', m.id);',
    E'    -- Campanha sem rotina (disparo antigo) continua descadastrando; rotina decide pelo efeito escolhido (padrão: pular esta vez).\n'
    || E'    RETURN jsonb_build_object(''action'', CASE WHEN COALESCE((SELECT x.botao_recusa_efeito FROM public.campanha_tamanho_rotinas x\n'
    || E'        WHERE x.id = m.rotina_id OR (m.rotina_id IS NULL AND x.event_id = m.event_id) ORDER BY x.created_at DESC LIMIT 1), ''descadastrar'') = ''descadastrar''\n'
    || E'      THEN ''opt_out'' ELSE ''skip'' END, ''first'', m.nao_quero_at IS NULL, ''is_test'', m.is_test, ''member_id'', m.id);');
  IF position('''skip''' IN d) = 0 THEN RAISE EXCEPTION 'botão negativo não foi ajustado'; END IF;
  EXECUTE d;

  d := pg_get_functiondef('public.campanha_tamanho_salvar(jsonb)'::regprocedure);
  d := replace(d, 'botao_aceita = v_ba, botao_recusa = v_br,',
    'botao_aceita = v_ba, botao_recusa = v_br, botao_recusa_efeito = CASE WHEN p->>''botao_recusa_efeito'' IN (''pular'', ''descadastrar'') THEN p->>''botao_recusa_efeito'' ELSE x.botao_recusa_efeito END,');
  d := replace(d, 'assunto, calendario, intervalo_cliente_dias, botao_aceita, botao_recusa, ao_aceitar,', 'assunto, calendario, intervalo_cliente_dias, botao_aceita, botao_recusa, botao_recusa_efeito, ao_aceitar,');
  d := replace(d, 'v_assunto, v_cal, v_cli, v_ba, v_br, v_modo,', 'v_assunto, v_cal, v_cli, v_ba, v_br, CASE WHEN p->>''botao_recusa_efeito'' = ''descadastrar'' THEN ''descadastrar'' ELSE ''pular'' END, v_modo,');
  IF (length(d) - length(replace(d, 'botao_recusa_efeito', ''))) / length('botao_recusa_efeito') < 4 THEN RAISE EXCEPTION 'salvar não foi ajustado'; END IF;
  EXECUTE d;
END $$;

-- 2) Lançamento: entrada lançada como BALANÇO também conta, mas só quando é a PRIMEIRA entrada do produto/cor
--    (sem nenhum movimento de estoque mais antigo em nenhuma loja e sem movimentação interna). A chegada das OFERTAS não muda.
CREATE OR REPLACE FUNCTION public.campanha_lancamento_itens(p_size text DEFAULT NULL::text, p_dias integer DEFAULT 15, p_ids uuid[] DEFAULT NULL::uuid[])
RETURNS TABLE(product_id uuid, master_id uuid, produto text, cor text, tamanho text, preco numeric, pares integer, imagem text, modelo text, chegada date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
#variable_conflict use_column
DECLARE c_store CONSTANT uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'; v_day date;
  v_cut timestamptz := now() - make_interval(days => LEAST(GREATEST(COALESCE(p_dias, 15), 1), 60));
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT max(s.snapshot_date) INTO v_day FROM public.campanha_oferta_snapshot s;
  RETURN QUERY
  WITH s AS (
    SELECT x.product_id AS pid, x.parent_sku AS psku, lower(btrim(COALESCE(x.cor, ''))) AS cor_k, x.primeira_evidencia_em AS pe,
           x.entradas_reposicao_30d AS rep, x.entradas_balanco_30d AS bal, x.entradas_internas_30d AS inte
      FROM public.campanha_oferta_snapshot x
     WHERE x.snapshot_date = v_day AND x.store_id = c_store AND COALESCE(x.parent_sku, '') <> ''
  ), g AS (
    SELECT s.psku, s.cor_k, min(s.pe) AS pe, COALESCE(sum(s.rep), 0) AS rep, COALESCE(sum(s.bal), 0) AS bal, COALESCE(sum(s.inte), 0) AS inte
      FROM s GROUP BY s.psku, s.cor_k HAVING min(s.pe) >= v_cut
  ), novos AS (
    -- Chegada real (NF, grade, etiqueta) ou primeira entrada lançada como balanço. Produto antigo só recontado fica fora.
    SELECT g.psku, g.cor_k, g.pe FROM g
     WHERE g.rep > 0
        OR (g.bal > 0 AND g.inte = 0 AND NOT EXISTS (
              SELECT 1 FROM public.pos_products pp JOIN public.pos_stock_adjustments a ON a.product_id = pp.id
               WHERE pp.parent_sku = g.psku AND lower(btrim(COALESCE(pp.color, ''))) = g.cor_k AND a.created_at < v_cut))
  )
  SELECT p.id, m.id, p.name, p.color, p.size, p.price::numeric, p.stock::integer, ph.url, p.parent_sku, n.pe::date
    FROM s JOIN novos n ON n.psku = s.psku AND n.cor_k = s.cor_k
    JOIN public.pos_products p ON p.id = s.pid AND p.store_id = c_store AND p.is_active AND p.stock > 0 AND p.price > 0
    LEFT JOIN public.products_master m ON m.sku_root = p.parent_sku
    LEFT JOIN LATERAL (
      SELECT COALESCE(f.url_medium, f.url_full, f.url_thumb) AS url FROM public.product_color_photos f
       WHERE f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
         AND COALESCE(f.url_medium, f.url_full, f.url_thumb) IS NOT NULL
       ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at LIMIT 1) ph ON true
   WHERE ph.url IS NOT NULL AND p.size ~ '^[0-9]{2}$' AND (p_size IS NULL OR p.size = p_size) AND (p_ids IS NULL OR p.id = ANY (p_ids));
END $function$;
REVOKE ALL ON FUNCTION public.campanha_lancamento_itens(text, integer, uuid[]) FROM PUBLIC, anon;
