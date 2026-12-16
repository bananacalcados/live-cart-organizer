-- Oferta por tamanho (regras fechadas pelo Matthews em 15/12/2026, com as 4 decisões finais do mesmo dia).
-- SOMENTE LEITURA: não altera preço, estoque, oferta, carrinho, checkout, PDV, live ou disparo.
-- Regra 1 = lote parado (30 dias sem vender). Regra 2 = excesso em relação ao giro (alvo 60 dias, 10% fixo).
-- Toda a conta fica nesta função; campanha_lote_parado é só uma casca compatível.
--
-- Decisões finais:
--  1) Excesso: "par recém-chegado" (últimos 30 dias) = só chegada real de mercadoria
--     (entrada/compra/nota, entrada manual, transferência recebida). Balanço/contagem NÃO conta.
--  2) Tamanho que não é numeração de calçado (P/M/G, textos) fica fora de vez.
--  3) Lote antigo todo vendido + saldo que continuou + 30 dias sem venda = LOTE NOVO
--     (quantidade = saldo quando completou os 30 dias; relógio a partir da última venda).
--  4) Ajuste sem classificação e estorno continuam contando como entrada nova (lado cauteloso).
--
-- Decisão de 16/12/2026 (Matthews: "ok, concordo"):
--  5) Movimentação INTERNA gravada como transferência (redirecionamento da Site/Live para a Pérola,
--     reserva/saldo movido da Site/Live, unificação/redirecionamento de cadastro duplicado) deixa de
--     contar como chegada no excesso e de reiniciar o relógio do lote parado. Passa a ser tratada
--     como a devolução: par antigo que mudou de cadastro. Transferência REAL entre lojas continua contando.
--     Critério: tipo 'transferencia' + lançada pelo sistema (sem usuário) + sem número oficial de
--     transferência (T-nnn) + origem Site/Live ou cadastro duplicado.

-- Guarda a definição que está no ar antes de recriar (para desfazer). Não duplica se já guardou hoje.
INSERT INTO public._backup_function_defs (name, saved_at, def)
SELECT p.proname || '@' || to_char(now(), 'YYYY-MM-DD') || '-oferta-tamanho', now(), pg_get_functiondef(p.oid)
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace
  AND p.proname IN ('campanha_oferta_tamanho', 'campanha_lote_parado')
  AND NOT EXISTS (
    SELECT 1 FROM public._backup_function_defs b
    WHERE b.name = p.proname || '@' || to_char(now(), 'YYYY-MM-DD') || '-oferta-tamanho'
  );

-- O retorno ganhou a coluna entradas_internas_30d (16/12), por isso a função é recriada.
DROP FUNCTION IF EXISTS public.campanha_oferta_tamanho(timestamptz, uuid);

DROP FUNCTION IF EXISTS public.campanha_excesso_cobertura(timestamptz);

CREATE OR REPLACE FUNCTION public.campanha_oferta_tamanho(
  p_now timestamptz DEFAULT now(),
  p_store_id uuid DEFAULT NULL
)
RETURNS TABLE (
  product_id uuid,
  store_id uuid,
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
  entradas_internas_30d numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  WITH RECURSIVE
  base AS MATERIALIZED (
    SELECT
      p.id AS product_id,
      p.store_id,
      p.parent_sku,
      p.sku,
      p.name AS produto,
      p.color AS cor,
      p.size AS tamanho,
      s.name AS loja,
      p.stock::numeric AS saldo_atual,
      p.price::numeric AS preco_atual,
      p.cost_price::numeric AS custo,
      p.created_at AS produto_criado_em,
      COALESCE(NULLIF(btrim(p.gender), ''), NULLIF(btrim(m.gender), ''), 'Sem gênero') AS genero,
      m.id AS master_id,
      -- Só numeração de calçado entra: 2 dígitos (17 a 49) ou faixa do tipo 35/36.
      -- Vazio = sem tamanho. Qualquer outra coisa (P/M/G, texto) = fora da numeração: fica fora de vez.
      CASE
        WHEN btrim(COALESCE(p.size, '')) = '' THEN 'sem_tamanho'
        WHEN btrim(p.size) ~ '^[1-4][0-9](/[1-4][0-9])?$' THEN 'calcado'
        ELSE 'fora_numeracao'
      END AS size_status
    FROM public.pos_products p
    JOIN public.pos_stores s ON s.id = p.store_id
    LEFT JOIN public.products_master m ON m.sku_root = p.parent_sku
    WHERE p.is_active = true
      AND p.stock > 0
      AND s.is_active = true
      AND s.is_simulation = false
      AND (p_store_id IS NULL OR p.store_id = p_store_id)
  ),
  mov AS MATERIALIZED (
    SELECT
      a.id, a.product_id, a.store_id, a.created_at, a.direction, a.movement_type,
      a.quantity::numeric AS quantity,
      a.previous_stock::numeric AS previous_stock,
      a.new_stock::numeric AS new_stock,
      -- Devolução/troca/cancelamento: o par volta, mas é par antigo.
      (
        COALESCE(a.movement_type, '') IN ('devolucao', 'troca')
        OR COALESCE(a.sale_event, '') IN ('cancel', 'return')
        OR COALESCE(a.reason, '') = 'sale_cancelled'
        OR COALESCE(a.reason, '') ILIKE 'Devolução%'
        OR COALESCE(a.reason, '') ILIKE 'Troca PDV%'
      ) AS is_return,
      -- Balanço/contagem: acha par que já estava na loja; não é mercadoria chegando.
      (
        COALESCE(a.movement_type, '') = 'balanco'
        OR (a.movement_type IS NULL AND COALESCE(a.reason, '') ILIKE 'Balanço%')
      ) AS is_balance,
      -- Decisão 5: movimentação interna (não é mercadoria chegando de outra loja).
      (
        COALESCE(a.movement_type, '') = 'transferencia'
        AND a.user_id IS NULL
        AND COALESCE(a.reason, '') !~ '^Transferência T-[0-9]'
        AND (COALESCE(a.reason, '') ILIKE '%Site/Live%' OR COALESCE(a.reason, '') ILIKE '%cadastro duplicado%')
      ) AS is_internal,
      -- Pares que realmente passaram a existir na prateleira (corrigir saldo negativo não conta).
      CASE
        WHEN a.previous_stock IS NOT NULL AND a.new_stock IS NOT NULL
          THEN GREATEST(GREATEST(a.new_stock, 0) - GREATEST(a.previous_stock, 0), 0)::numeric
        ELSE COALESCE(a.quantity, 0)::numeric
      END AS entry_qty
    FROM public.pos_stock_adjustments a
    JOIN base b ON b.product_id = a.product_id
    WHERE a.created_at <= p_now
  ),
  initial AS (
    SELECT
      b.product_id,
      -- Regra 1a/1c: só entrada/balanço/ajuste sobre saldo zerado reinicia; retorno e movimentação interna não reiniciam.
      max(a.created_at) FILTER (
        WHERE COALESCE(a.previous_stock, 0) <= 0
          AND COALESCE(a.new_stock, 0) > 0
          AND NOT a.is_return
          AND NOT a.is_internal
      ) AS ultima_reposicao_zero,
      COALESCE(
        max(a.created_at) FILTER (
          WHERE COALESCE(a.previous_stock, 0) <= 0
            AND COALESCE(a.new_stock, 0) > 0
            AND NOT a.is_return
            AND NOT a.is_internal
        ),
        min(a.created_at),
        b.produto_criado_em
      ) AS epoch_start
    FROM base b
    LEFT JOIN mov a ON a.product_id = b.product_id
    GROUP BY b.product_id, b.produto_criado_em
  ),
  sales AS MATERIALIZED (
    SELECT a.product_id, a.created_at, sum(a.quantity) AS quantity
    FROM mov a
    WHERE a.direction = 'out'
      AND a.movement_type = 'venda'
    GROUP BY a.product_id, a.created_at
  ),
  sale_gaps AS (
    SELECT
      s.product_id,
      s.created_at AS gap_start,
      lead(s.created_at) OVER (PARTITION BY s.product_id ORDER BY s.created_at) AS next_sale
    FROM sales s
    JOIN initial i ON i.product_id = s.product_id
    WHERE s.created_at >= i.epoch_start
  ),
  candidates AS (
    SELECT i.product_id, i.epoch_start AS gap_start,
      i.epoch_start + interval '30 days' AS lot_at, NULL::numeric AS fixed_stock
    FROM initial i
    WHERE NOT EXISTS (
      SELECT 1
      FROM sales s
      WHERE s.product_id = i.product_id
        AND s.created_at >= i.epoch_start
        AND s.created_at <= i.epoch_start + interval '30 days'
    )
    UNION ALL
    SELECT g.product_id, g.gap_start, g.gap_start + interval '30 days', NULL::numeric
    FROM sale_gaps g
    WHERE g.next_sale IS NULL
       OR g.next_sale > g.gap_start + interval '30 days'
    UNION ALL
    -- Regra 1a / decisão 5: retorno ou movimentação interna em tamanho zerado não reinicia o relógio, mas o par precisa
    -- entrar no lote. Se ele volta depois de o período já ter 30 dias, o lote nasce na volta.
    SELECT q.product_id, q.gap_start, q.returned_at, q.returned_stock
    FROM (
      SELECT
        a.product_id,
        COALESCE((
          SELECT max(s.created_at)
          FROM sales s
          WHERE s.product_id = a.product_id
            AND s.created_at >= i.epoch_start
            AND s.created_at <= a.created_at
        ), i.epoch_start) AS gap_start,
        a.created_at AS returned_at,
        a.new_stock AS returned_stock
      FROM mov a
      JOIN initial i ON i.product_id = a.product_id
      WHERE (a.is_return OR a.is_internal)
        AND a.direction = 'in'
        AND COALESCE(a.previous_stock, 0) <= 0
        AND COALESCE(a.new_stock, 0) > 0
        AND a.created_at >= i.epoch_start
    ) q
    WHERE q.returned_at > q.gap_start + interval '30 days'
  ),
  last_zero AS (
    -- Saldo que zerou depois do lote acabou com o lote: o que existir depois é outro lote.
    SELECT a.product_id, max(a.created_at) AS zero_at
    FROM mov a
    JOIN initial i ON i.product_id = a.product_id
    WHERE a.new_stock IS NOT NULL
      AND a.new_stock <= 0
      AND a.created_at >= i.epoch_start
    GROUP BY a.product_id
  ),
  candidate_stock AS (
    SELECT
      c.product_id,
      c.gap_start,
      c.lot_at,
      COALESCE(
        c.fixed_stock,
        (
          SELECT a.new_stock::numeric
          FROM public.pos_stock_adjustments a
          WHERE a.product_id = c.product_id
            AND a.created_at <= c.lot_at
            AND a.created_at <= p_now
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT 1
        ),
        (
          SELECT a.previous_stock::numeric
          FROM public.pos_stock_adjustments a
          WHERE a.product_id = c.product_id
            AND a.created_at > c.lot_at
            AND a.created_at <= p_now
          ORDER BY a.created_at ASC, a.id ASC
          LIMIT 1
        ),
        b.saldo_atual
      ) AS stock_at_lot -- lido da tabela para usar o índice produto+data
    FROM candidates c
    JOIN base b ON b.product_id = c.product_id
    WHERE c.lot_at < p_now
  ),
  cand AS MATERIALIZED (
    SELECT
      c.product_id, c.gap_start, c.lot_at, c.stock_at_lot,
      -- Venda em que o lote acabou (só venda desconta o lote). NULL = lote ainda tem par.
      (
        SELECT min(x.created_at)
        FROM (
          SELECT s.created_at, sum(s.quantity) OVER (ORDER BY s.created_at) AS cum
          FROM sales s
          WHERE s.product_id = c.product_id
            AND s.created_at > c.lot_at
        ) x
        WHERE x.cum >= c.stock_at_lot
      ) AS exhausted_at,
      row_number() OVER (PARTITION BY c.product_id ORDER BY c.lot_at, c.gap_start) AS rn
    FROM candidate_stock c
    LEFT JOIN last_zero z ON z.product_id = c.product_id
    WHERE c.stock_at_lot > 0
      AND (z.zero_at IS NULL OR c.lot_at > z.zero_at)
  ),
  chain AS (
    -- Decisão 3: o primeiro período de 30 dias sem venda cria o lote. Enquanto ele tiver par,
    -- nenhum período posterior cria outro. Só depois de TODO vendido é que um novo período de
    -- 30 dias sem venda (começando na venda que esgotou ou depois) forma lote novo.
    SELECT c.product_id, c.gap_start, c.lot_at, c.stock_at_lot, c.exhausted_at, c.rn, 1 AS depth
    FROM cand c
    WHERE c.rn = 1
    UNION ALL
    SELECT n.product_id, n.gap_start, n.lot_at, n.stock_at_lot, n.exhausted_at, n.rn, ch.depth + 1
    FROM chain ch
    JOIN LATERAL (
      SELECT c2.product_id, c2.gap_start, c2.lot_at, c2.stock_at_lot, c2.exhausted_at, c2.rn
      FROM cand c2
      WHERE c2.product_id = ch.product_id
        AND c2.rn > ch.rn
        AND c2.gap_start >= ch.exhausted_at
      ORDER BY c2.rn
      LIMIT 1
    ) n ON true
    WHERE ch.exhausted_at IS NOT NULL
  ),
  chosen AS (
    SELECT DISTINCT ON (c.product_id)
      c.product_id, c.gap_start, c.lot_at, c.stock_at_lot, c.depth
    FROM chain c
    ORDER BY c.product_id, c.depth DESC
  ),
  last_sale AS (
    SELECT s.product_id, max(s.created_at) AS last_sale_at
    FROM sales s
    JOIN initial i ON i.product_id = s.product_id
    WHERE s.created_at >= i.epoch_start
    GROUP BY s.product_id
  ),
  giro AS (
    SELECT
      b.product_id,
      LEAST(b.produto_criado_em, COALESCE(min(a.created_at), b.produto_criado_em)) AS since_at,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
          AND a.created_at > p_now - interval '30 days'), 0)::numeric AS sales30,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
          AND a.created_at > p_now - interval '60 days'), 0)::numeric AS sales60,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
          AND a.created_at > p_now - interval '90 days'), 0)::numeric AS sales90,
      -- Regra 2c (decisões 1 e 4): chegada real = entrada que não é retorno de venda nem balanço.
      -- Compra/nota/grade/etiqueta de entrada, entrada manual, transferência recebida, ajuste e estorno contam.
      COALESCE(sum(a.entry_qty) FILTER (
        WHERE a.direction = 'in' AND NOT a.is_return AND NOT a.is_balance AND NOT a.is_internal
          AND a.created_at > p_now - interval '30 days'), 0)::numeric AS entries30,
      -- Só informativo: pares que o balanço achou nos últimos 30 dias (não reduzem o saldo antigo).
      COALESCE(sum(a.entry_qty) FILTER (
        WHERE a.direction = 'in' AND NOT a.is_return AND a.is_balance
          AND a.created_at > p_now - interval '30 days'), 0)::numeric AS balance_entries30,
      -- Só informativo: pares que vieram por movimentação interna nos últimos 30 dias (não são chegada).
      COALESCE(sum(a.entry_qty) FILTER (
        WHERE a.direction = 'in' AND a.is_internal AND NOT a.is_return
          AND a.created_at > p_now - interval '30 days'), 0)::numeric AS internal_entries30
    FROM base b
    LEFT JOIN mov a ON a.product_id = b.product_id
    GROUP BY b.product_id, b.produto_criado_em
  ),
  assembled AS (
    SELECT
      b.*,
      i.ultima_reposicao_zero,
      COALESCE(c.gap_start, l.last_sale_at, i.epoch_start) AS period_start,
      c.lot_at,
      COALESCE(c.stock_at_lot, 0) AS initial_lot,
      c.depth AS lot_depth,
      COALESCE((
        SELECT sum(s.quantity)
        FROM sales s
        WHERE s.product_id = b.product_id
          AND c.lot_at IS NOT NULL
          AND s.created_at > c.lot_at
      ), 0) AS sales_after_lot,
      (
        i.ultima_reposicao_zero IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM sales s
          WHERE s.product_id = b.product_id
            AND s.created_at = COALESCE(c.gap_start, l.last_sale_at, i.epoch_start)
        )
      ) AS estimated,
      g.since_at, g.sales30, g.sales60, g.sales90, g.entries30, g.balance_entries30, g.internal_entries30,
      LEAST(90, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (p_now - g.since_at)) / 86400)))::numeric AS period_days,
      g.since_at > p_now - interval '90 days' AS partial_period
    FROM base b
    JOIN initial i ON i.product_id = b.product_id
    JOIN giro g ON g.product_id = b.product_id
    LEFT JOIN chosen c ON c.product_id = b.product_id
    LEFT JOIN last_sale l ON l.product_id = b.product_id
  ),
  measured AS (
    SELECT
      a.*,
      floor(extract(epoch FROM (p_now - a.period_start)) / 86400)::integer AS stopped_days,
      LEAST(a.initial_lot, a.sales_after_lot) AS lot_sold,
      -- Regra 1b: só venda desconta o lote, mas o lote nunca passa do saldo atual.
      LEAST(GREATEST(a.initial_lot - a.sales_after_lot, 0), a.saldo_atual) AS lot_remaining,
      CASE
        WHEN a.lot_at IS NULL THEN NULL
        WHEN p_now > a.period_start + interval '180 days' THEN 50::numeric
        WHEN p_now > a.period_start + interval '90 days' THEN 25::numeric
        WHEN p_now > a.period_start + interval '60 days' THEN 15::numeric
        WHEN p_now > a.period_start + interval '30 days' THEN 10::numeric
        ELSE NULL
      END AS band_pct,
      -- Regra 2c: par com menos de 30 dias na loja não participa.
      CASE
        WHEN a.since_at > p_now - interval '30 days' THEN 0::numeric
        ELSE GREATEST(0, a.saldo_atual - a.entries30)
      END AS old_stock
    FROM assembled a
  ),
  excess AS (
    SELECT
      a.*,
      -- Regra 2d: floor(saldo_antigo − média diária × 60), sem perder par por arredondamento.
      CASE WHEN a.sales90 > 0
        THEN GREATEST(0, floor((a.old_stock * a.period_days - a.sales90 * 60) / a.period_days))::integer
        ELSE 0
      END AS excess_pairs,
      CASE WHEN a.sales90 > 0
        THEN GREATEST(0, floor((a.saldo_atual * a.period_days - a.sales90 * 60) / a.period_days))::integer
        ELSE 0
      END AS excess_if_all_old
    FROM measured a
  ),
  candidate AS (
    SELECT
      a.*,
      -- Regra 2f: lote parado ativo vence; nunca soma as duas regras.
      CASE
        WHEN a.lot_at IS NOT NULL AND a.lot_remaining > 0 THEN 'lote_parado'
        WHEN a.excess_pairs > 0 THEN 'excesso'
        ELSE NULL
      END AS rule_candidate
    FROM excess a
  ),
  priced AS (
    SELECT
      a.*,
      CASE a.rule_candidate
        WHEN 'lote_parado' THEN a.band_pct
        WHEN 'excesso' THEN 10::numeric
        ELSE NULL
      END AS rule_pct,
      CASE a.rule_candidate
        WHEN 'lote_parado' THEN floor(a.lot_remaining)::integer
        WHEN 'excesso' THEN a.excess_pairs
        ELSE 0
      END AS rule_pairs
    FROM candidate a
  ),
  discounted AS (
    SELECT
      a.*,
      CASE
        WHEN a.rule_pct IS NULL OR a.preco_atual IS NULL OR a.preco_atual <= 0
          OR a.custo IS NULL OR a.custo <= 0 THEN NULL
        ELSE LEAST(
          a.preco_atual,
          GREATEST(round(a.preco_atual * (1 - a.rule_pct / 100), 2), a.custo)
        )
      END AS discounted_price
    FROM priced a
  ),
  blocks AS (
    SELECT
      a.*,
      CASE a.size_status
        WHEN 'sem_tamanho' THEN 'sem_tamanho'
        WHEN 'fora_numeracao' THEN 'tamanho_fora_numeracao'
        ELSE NULL
      END AS size_block,
      CASE
        WHEN a.rule_candidate IS NULL THEN NULL
        WHEN a.custo IS NULL OR a.custo <= 0 THEN 'sem_custo'
        WHEN a.preco_atual IS NULL OR a.preco_atual <= 0 THEN 'sem_preco'
        WHEN a.discounted_price IS NULL OR a.discounted_price >= a.preco_atual THEN 'piso_custo'
        ELSE NULL
      END AS price_block
    FROM discounted a
  ),
  classified AS (
    SELECT
      a.*,
      COALESCE(a.size_block, CASE
        WHEN a.initial_lot <= 0 THEN 'sem_lote_30_dias'
        WHEN a.lot_remaining <= 0 THEN 'lote_zerado'
        ELSE a.price_block
      END) AS lot_exclusion,
      COALESCE(a.size_block, CASE
        WHEN a.rule_candidate IS NOT NULL THEN a.price_block
        WHEN a.sales90 = 0 AND a.initial_lot > 0 THEN 'lote_zerado'
        WHEN a.sales90 = 0 THEN 'sem_lote_30_dias'
        WHEN a.excess_if_all_old > 0 THEN 'recem_chegado'
        ELSE 'dentro_da_cobertura'
      END) AS final_exclusion
    FROM blocks a
  )
  SELECT
    a.product_id,
    a.store_id,
    a.parent_sku,
    a.sku,
    a.produto,
    a.cor,
    a.tamanho,
    a.loja,
    a.genero,
    a.saldo_atual,
    a.preco_atual,
    a.custo,
    (
      a.master_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.product_color_photos f
        WHERE f.master_id = a.master_id
          AND f.color_key IN (public.erp_photo_color_key(a.master_id, a.cor), 'geral')
          AND COALESCE(f.url_medium, f.url_thumb, f.url_full) IS NOT NULL
      )
    ),
    a.size_status,
    a.period_start,
    a.stopped_days,
    a.estimated,
    a.lot_at,
    a.initial_lot,
    a.lot_sold,
    a.lot_remaining,
    a.band_pct,
    a.lot_exclusion,
    a.sales30,
    a.sales60,
    a.sales90,
    a.since_at,
    a.period_days::integer,
    a.partial_period,
    round(a.sales90 / a.period_days, 4),
    CASE WHEN a.sales90 > 0 THEN round(a.saldo_atual * a.period_days / a.sales90, 2) ELSE NULL END,
    a.entries30,
    a.balance_entries30,
    a.old_stock,
    a.excess_pairs,
    a.rule_candidate,
    CASE WHEN a.final_exclusion IS NULL THEN a.rule_candidate ELSE 'nenhuma' END,
    CASE WHEN a.final_exclusion IS NULL THEN a.rule_pairs ELSE 0 END,
    a.rule_pct,
    a.discounted_price,
    CASE
      WHEN a.discounted_price IS NULL OR a.preco_atual IS NULL OR a.preco_atual <= 0 THEN NULL
      ELSE round((a.preco_atual - a.discounted_price) / a.preco_atual * 100, 2)
    END,
    a.final_exclusion,
    -- Regra 2f: quantidade ofertada neste cálculo, para a etapa futura descontar por venda.
    CASE WHEN a.final_exclusion IS NULL THEN a.rule_pairs ELSE 0 END,
    p_now,
    CASE
      WHEN a.lot_at IS NULL THEN NULL
      WHEN a.lot_depth > 1 THEN 'novo_apos_esgotar'
      ELSE 'primeiro'
    END,
    a.internal_entries30
  FROM classified a;
END;
$f$;

REVOKE ALL ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) TO authenticated, service_role;

-- A consulta de conferência (somente leitura) também pode chamar; ela já lê as tabelas de origem.
DO $g$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_read_only_user') THEN
    GRANT EXECUTE ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) TO supabase_read_only_user;
  END IF;
END;
$g$;

COMMENT ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) IS
  'Somente leitura: oferta por tamanho por variação/loja (lote parado 10/15/25/50%, com lote novo depois de o antigo esgotar, ou excesso sobre 60 dias de giro a 10% sem contar balanço nem movimentação interna como chegada). Não altera preço, estoque, oferta ou carrinho. Admin autenticado, service_role ou consulta de conferência.';

-- Casca compatível: mesma assinatura e mesmo retorno de antes; o cenário de devolução ficou fixo em "não reinicia".
CREATE OR REPLACE FUNCTION public.campanha_lote_parado(
  p_retorno_reposicao boolean DEFAULT false,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE (
  product_id uuid,
  store_id uuid,
  parent_sku text,
  sku text,
  produto text,
  cor text,
  tamanho text,
  loja text,
  saldo_atual numeric,
  inicio_periodo_parado timestamptz,
  dias_parado integer,
  lote_criado_em timestamptz,
  pares_lote numeric,
  pares_lote_vendidos numeric,
  pares_restantes_lote numeric,
  faixa text,
  desconto_faixa_pct numeric,
  preco_atual numeric,
  custo numeric,
  preco_com_desconto numeric,
  desconto_efetivo_pct numeric,
  data_estimada boolean,
  tem_foto boolean,
  genero text,
  elegivel boolean,
  motivo_exclusao text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
#variable_conflict use_column
BEGIN
  IF p_retorno_reposicao IS TRUE THEN
    RAISE EXCEPTION 'Regra fechada em 15/12/2026: devolucao/troca/cancelamento nao reinicia o relogio. Chame com false.';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    o.product_id, o.store_id, o.parent_sku, o.sku, o.produto, o.cor, o.tamanho, o.loja,
    o.saldo_atual, o.inicio_periodo_parado, o.dias_parado, o.lote_criado_em,
    o.pares_lote, o.pares_lote_vendidos, o.pares_restantes_lote,
    CASE WHEN o.faixa_lote_pct IS NULL THEN NULL ELSE o.faixa_lote_pct::text || '%' END,
    o.faixa_lote_pct,
    o.preco_cheio, o.custo,
    CASE WHEN o.regra_candidata = 'lote_parado' THEN o.preco_com_desconto ELSE NULL END,
    CASE WHEN o.regra_candidata = 'lote_parado' THEN o.desconto_efetivo_pct ELSE NULL END,
    o.data_estimada, o.tem_foto, o.genero,
    o.lote_motivo_exclusao IS NULL,
    o.lote_motivo_exclusao
  FROM public.campanha_oferta_tamanho(p_now) o;
END;
$f$;

REVOKE ALL ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) TO authenticated, service_role;

COMMENT ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) IS
  'Casca compatível sobre campanha_oferta_tamanho: só a parte do lote parado. O primeiro parâmetro ficou fixo em false (devolução não reinicia o relógio). Somente leitura; admin autenticado ou service_role.';
