CREATE OR REPLACE FUNCTION public.campanha_excesso_cobertura(
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE (
  product_id uuid,
  store_id uuid,
  vendas_30d numeric,
  vendas_60d numeric,
  vendas_90d numeric,
  primeira_evidencia_em timestamptz,
  periodo_giro_dias integer,
  periodo_giro_parcial boolean,
  venda_media_diaria numeric,
  venda_media_semanal numeric,
  cobertura_dias numeric,
  giro_status text,
  entradas_90d numeric,
  saldo_ha_90_dias numeric,
  saldo_90d_reconstruido boolean,
  cobertura_mediana_outros numeric,
  excesso_60d integer,
  excesso_90d integer,
  excesso_120d integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
BEGIN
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
      p.color AS cor,
      p.size AS tamanho,
      p.stock AS saldo_atual,
      p.created_at AS produto_criado_em
    FROM public.pos_products p
    JOIN public.pos_stores s ON s.id = p.store_id
    WHERE p.is_active = true
      AND p.stock > 0
      AND s.is_active = true
      AND s.is_simulation = false
  ),
  mov90 AS MATERIALIZED (
    SELECT a.*
    FROM public.pos_stock_adjustments a
    JOIN base b ON b.product_id = a.product_id
    WHERE a.created_at > p_now - interval '90 days'
      AND a.created_at <= p_now
  ),
  first_evidence AS (
    SELECT
      b.product_id,
      LEAST(b.produto_criado_em, COALESCE(min(a.created_at), b.produto_criado_em)) AS since_at
    FROM base b
    LEFT JOIN public.pos_stock_adjustments a
      ON a.product_id = b.product_id
     AND a.created_at <= p_now
    GROUP BY b.product_id, b.produto_criado_em
  ),
  agg AS (
    SELECT
      b.product_id,
      b.produto_criado_em,
      b.saldo_atual,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
          AND a.created_at > p_now - interval '30 days'
      ), 0)::numeric AS sales30,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
          AND a.created_at > p_now - interval '60 days'
      ), 0)::numeric AS sales60,
      COALESCE(sum(a.quantity) FILTER (
        WHERE a.direction = 'out' AND a.movement_type = 'venda'
      ), 0)::numeric AS sales90,
      COALESCE(sum(a.quantity) FILTER (WHERE a.direction = 'in'), 0)::numeric AS entries90,
      CASE
        WHEN count(a.id) = 0 THEN
          CASE WHEN b.produto_criado_em <= p_now - interval '90 days' THEN b.saldo_atual ELSE 0 END
        ELSE (array_agg(a.previous_stock ORDER BY a.created_at, a.id)
          FILTER (WHERE a.id IS NOT NULL))[1]
      END AS stock90,
      count(a.id) = 0 OR (array_agg(a.previous_stock ORDER BY a.created_at, a.id)
        FILTER (WHERE a.id IS NOT NULL))[1] IS NOT NULL AS stock90_ok
    FROM base b
    LEFT JOIN mov90 a ON a.product_id = b.product_id
    GROUP BY b.product_id, b.produto_criado_em, b.saldo_atual
  ),
  metrics AS MATERIALIZED (
    SELECT
      b.product_id,
      b.store_id,
      b.parent_sku,
      b.cor,
      b.tamanho,
      b.saldo_atual,
      a.sales30,
      a.sales60,
      a.sales90,
      f.since_at,
      LEAST(90, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (p_now - f.since_at)) / 86400)))::integer AS period_days,
      EXTRACT(EPOCH FROM (p_now - f.since_at)) < 90 * 86400 AS partial_period,
      a.sales90 / LEAST(90, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (p_now - f.since_at)) / 86400))) AS daily_sales,
      CASE WHEN a.sales90 > 0
        THEN b.saldo_atual / (a.sales90 / LEAST(90, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (p_now - f.since_at)) / 86400))))
        ELSE NULL
      END AS coverage,
      a.entries90,
      a.stock90,
      a.stock90_ok
    FROM base b
    JOIN agg a ON a.product_id = b.product_id
    JOIN first_evidence f ON f.product_id = b.product_id
  ),
  compared AS MATERIALIZED (
    SELECT
      m.*,
      (
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY o.coverage)
        FROM metrics o
        WHERE o.parent_sku IS NOT DISTINCT FROM m.parent_sku
          AND o.store_id = m.store_id
          AND o.cor IS NOT DISTINCT FROM m.cor
          AND o.tamanho IS DISTINCT FROM m.tamanho
          AND o.coverage IS NOT NULL
      ) AS median_other_coverage
    FROM metrics m
  )
  SELECT
    c.product_id,
    c.store_id,
    c.sales30,
    c.sales60,
    c.sales90,
    c.since_at,
    c.period_days,
    c.partial_period,
    round(c.daily_sales, 4),
    round(c.daily_sales * 7, 2),
    round(c.coverage, 2),
    CASE WHEN c.sales90 > 0 THEN 'com_giro' ELSE 'sem_giro' END,
    c.entries90,
    c.stock90,
    c.stock90_ok AND c.stock90 >= 0,
    round(c.median_other_coverage::numeric, 2),
    CASE WHEN c.sales90 > 0 THEN GREATEST(0, floor((c.saldo_atual * c.period_days - c.sales90 * 60) / c.period_days))::integer ELSE 0 END,
    CASE WHEN c.sales90 > 0 THEN GREATEST(0, floor((c.saldo_atual * c.period_days - c.sales90 * 90) / c.period_days))::integer ELSE 0 END,
    CASE WHEN c.sales90 > 0 THEN GREATEST(0, floor((c.saldo_atual * c.period_days - c.sales90 * 120) / c.period_days))::integer ELSE 0 END
  FROM compared c;
END;
$f$;

REVOKE ALL ON FUNCTION public.campanha_excesso_cobertura(timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_excesso_cobertura(timestamptz) TO authenticated, service_role;

COMMENT ON FUNCTION public.campanha_excesso_cobertura(timestamptz) IS
  'Relatório somente leitura de giro, cobertura e excesso por variação/loja. Não calcula desconto e não altera preço, estoque, oferta ou carrinho. A mediana compara os demais tamanhos do mesmo produto+cor na mesma loja. Apenas admin autenticado ou service_role.';
