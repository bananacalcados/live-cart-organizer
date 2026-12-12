CREATE OR REPLACE FUNCTION public.campanha_lote_parado(
  p_retorno_reposicao boolean,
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
BEGIN
  IF p_retorno_reposicao IS NULL THEN
    RAISE EXCEPTION 'Informe explicitamente se devolucao/troca/cancelamento reinicia o relogio.';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  WITH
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
      p.stock AS saldo_atual,
      p.price AS preco_atual,
      p.cost_price AS custo,
      p.created_at AS produto_criado_em,
      COALESCE(NULLIF(btrim(p.gender), ''), NULLIF(btrim(m.gender), ''), 'Sem gênero') AS genero,
      m.id AS master_id
    FROM public.pos_products p
    JOIN public.pos_stores s ON s.id = p.store_id
    LEFT JOIN public.products_master m ON m.sku_root = p.parent_sku
    WHERE p.is_active = true
      AND p.stock > 0
      AND s.is_active = true
      AND s.is_simulation = false
  ),
  mov AS MATERIALIZED (
    SELECT a.*
    FROM public.pos_stock_adjustments a
    JOIN base b ON b.product_id = a.product_id
    WHERE a.created_at <= p_now
  ),
  initial AS (
    SELECT
      b.product_id,
      b.produto_criado_em,
      count(a.id) > 0 AS tem_movimento,
      max(a.created_at) FILTER (
        WHERE COALESCE(a.previous_stock, 0) <= 0
          AND COALESCE(a.new_stock, 0) > 0
          AND (
            p_retorno_reposicao
            OR NOT (
              COALESCE(a.movement_type, '') IN ('devolucao', 'troca')
              OR COALESCE(a.sale_event, '') IN ('cancel', 'return')
              OR COALESCE(a.reason, '') = 'sale_cancelled'
              OR COALESCE(a.reason, '') ILIKE 'Devolução%'
            )
          )
      ) AS ultima_reposicao_zero,
      COALESCE(
        max(a.created_at) FILTER (
          WHERE COALESCE(a.previous_stock, 0) <= 0
            AND COALESCE(a.new_stock, 0) > 0
            AND (
              p_retorno_reposicao
              OR NOT (
                COALESCE(a.movement_type, '') IN ('devolucao', 'troca')
                OR COALESCE(a.sale_event, '') IN ('cancel', 'return')
                OR COALESCE(a.reason, '') = 'sale_cancelled'
                OR COALESCE(a.reason, '') ILIKE 'Devolução%'
              )
            )
        ),
        min(a.created_at),
        b.produto_criado_em
      ) AS epoch_start
    FROM base b
    LEFT JOIN mov a ON a.product_id = b.product_id
    GROUP BY b.product_id, b.produto_criado_em
  ),
  sales AS MATERIALIZED (
    SELECT a.product_id, a.store_id, a.created_at, sum(a.quantity) AS quantity
    FROM mov a
    WHERE a.direction = 'out'
      AND a.movement_type = 'venda'
    GROUP BY a.product_id, a.store_id, a.created_at
  ),
  sale_gaps AS (
    SELECT
      s.product_id,
      s.created_at AS gap_start,
      lead(s.created_at) OVER (PARTITION BY s.product_id ORDER BY s.created_at) AS next_sale
    FROM sales s
    JOIN initial i ON i.product_id = s.product_id
    WHERE s.created_at >= i.epoch_start
      AND s.created_at <= p_now
  ),
  candidates AS (
    SELECT i.product_id, i.epoch_start AS gap_start
    FROM initial i
    WHERE NOT EXISTS (
      SELECT 1
      FROM sales s
      WHERE s.product_id = i.product_id
        AND s.created_at >= i.epoch_start
        AND s.created_at <= i.epoch_start + interval '30 days'
        AND s.created_at <= p_now
    )
    UNION ALL
    SELECT g.product_id, g.gap_start
    FROM sale_gaps g
    WHERE g.next_sale IS NULL
       OR g.next_sale > g.gap_start + interval '30 days'
  ),
  candidate_stock AS (
    SELECT
      c.product_id,
      c.gap_start,
      c.gap_start + interval '30 days' AS lot_at,
      COALESCE(
        (
          SELECT a.new_stock
          FROM public.pos_stock_adjustments a
          WHERE a.product_id = c.product_id
            AND a.created_at <= c.gap_start + interval '30 days'
            AND a.created_at <= p_now
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT 1
        ),
        (
          SELECT a.previous_stock
          FROM public.pos_stock_adjustments a
          WHERE a.product_id = c.product_id
            AND a.created_at > c.gap_start + interval '30 days'
            AND a.created_at <= p_now
          ORDER BY a.created_at ASC, a.id ASC
          LIMIT 1
        ),
        b.saldo_atual
      ) AS stock_at_lot
    FROM candidates c
    JOIN base b ON b.product_id = c.product_id
    WHERE c.gap_start + interval '30 days' < p_now
  ),
  chosen AS (
    SELECT DISTINCT ON (c.product_id)
      c.product_id, c.gap_start, c.lot_at, c.stock_at_lot
    FROM candidate_stock c
    WHERE c.stock_at_lot > 0
    ORDER BY c.product_id, c.lot_at ASC
  ),
  last_sale AS (
    SELECT s.product_id, max(s.created_at) AS last_sale_at
    FROM sales s
    JOIN initial i ON i.product_id = s.product_id
    WHERE s.created_at >= i.epoch_start
      AND s.created_at <= p_now
    GROUP BY s.product_id
  ),
  assembled AS (
    SELECT
      b.*,
      i.tem_movimento,
      i.ultima_reposicao_zero,
      COALESCE(c.gap_start, l.last_sale_at, i.epoch_start) AS period_start,
      c.lot_at,
      c.stock_at_lot,
      COALESCE((
        SELECT sum(s.quantity)
        FROM sales s
        WHERE s.product_id = b.product_id
          AND c.lot_at IS NOT NULL
          AND s.created_at > c.lot_at
          AND s.created_at <= p_now
      ), 0) AS sales_after_lot,
      (
        i.ultima_reposicao_zero IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM sales s
          WHERE s.product_id = b.product_id
            AND s.created_at = COALESCE(c.gap_start, l.last_sale_at, i.epoch_start)
        )
      ) AS estimated
    FROM base b
    JOIN initial i ON i.product_id = b.product_id
    LEFT JOIN chosen c ON c.product_id = b.product_id
    LEFT JOIN last_sale l ON l.product_id = b.product_id
  ),
  priced AS (
    SELECT
      a.*,
      floor(extract(epoch FROM (p_now - a.period_start)) / 86400)::integer AS stopped_days,
      COALESCE(a.stock_at_lot, 0) AS initial_lot,
      least(COALESCE(a.stock_at_lot, 0), a.sales_after_lot) AS lot_sold,
      greatest(COALESCE(a.stock_at_lot, 0) - a.sales_after_lot, 0) AS lot_remaining,
      CASE
        WHEN a.lot_at IS NULL THEN NULL
        WHEN p_now > a.period_start + interval '180 days' THEN 50::numeric
        WHEN p_now > a.period_start + interval '90 days' THEN 25::numeric
        WHEN p_now > a.period_start + interval '60 days' THEN 15::numeric
        WHEN p_now > a.period_start + interval '30 days' THEN 10::numeric
        ELSE NULL
      END AS band_pct
    FROM assembled a
  ),
  discounted AS (
    SELECT
      a.*,
      CASE
        WHEN a.band_pct IS NULL OR a.preco_atual IS NULL OR a.preco_atual <= 0
          OR a.custo IS NULL OR a.custo <= 0 THEN NULL
        ELSE least(
          a.preco_atual,
          greatest(round(a.preco_atual * (1 - a.band_pct / 100), 2), a.custo)
        )
      END AS discounted_price
    FROM priced a
  ),
  classified AS (
    SELECT
      a.*,
      CASE
        WHEN a.initial_lot <= 0 THEN 'sem_lote_30_dias'
        WHEN a.lot_remaining <= 0 THEN 'lote_zerado'
        WHEN a.custo IS NULL OR a.custo <= 0 THEN 'sem_custo'
        WHEN a.preco_atual IS NULL OR a.preco_atual <= 0 THEN 'sem_preco'
        WHEN a.discounted_price IS NULL OR a.discounted_price >= a.preco_atual THEN 'piso_custo'
        ELSE NULL
      END AS exclusion_reason
    FROM discounted a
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
    a.saldo_atual,
    a.period_start,
    a.stopped_days,
    a.lot_at,
    a.initial_lot,
    a.lot_sold,
    a.lot_remaining,
    CASE WHEN a.band_pct IS NULL THEN NULL ELSE a.band_pct::text || '%' END,
    a.band_pct,
    a.preco_atual,
    a.custo,
    a.discounted_price,
    CASE
      WHEN a.discounted_price IS NULL OR a.preco_atual IS NULL OR a.preco_atual <= 0 THEN NULL
      ELSE round((a.preco_atual - a.discounted_price) / a.preco_atual * 100, 2)
    END,
    a.estimated,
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
    a.genero,
    a.exclusion_reason IS NULL,
    a.exclusion_reason
  FROM classified a;
END;
$f$;

REVOKE ALL ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) TO authenticated, service_role;

COMMENT ON FUNCTION public.campanha_lote_parado(boolean, timestamptz) IS
  'Relatório somente leitura do lote parado por variação/loja. Não altera preço, estoque, oferta ou carrinho. O primeiro parâmetro obriga decidir explicitamente se devolução/troca/cancelamento reinicia o relógio. Apenas admin autenticado ou service_role.';
