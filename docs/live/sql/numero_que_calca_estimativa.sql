-- Estimativa do "número que calça" pelas compras (decisão do Matthews em 16/12/2026). Só acrescenta.
-- Regra: pares que FICARAM com a cliente nos últimos 24 meses, numeração adulta 33 a 46.
--   1 par só -> o número desse par; 2 ou mais -> o mais comprado; empate -> o da compra mais recente.
--   Troca/devolução (registro não cancelado): o par devolvido sai da conta e o par de reposição entra.
--   A venda-espelho da troca não conta como compra (o par de reposição já entrou pela troca).
--   Empate em que os números empatados têm a mesma data de compra não é decidido (grupo empate_sem_desempate).
CREATE OR REPLACE FUNCTION public.shoe_size_estimate_from_purchases(p_months integer DEFAULT 24)
RETURNS TABLE(customer_id uuid, shoe_size integer, grupo text, pares integer, pares_no_numero integer, numeracoes integer)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $f$
  WITH lim AS (
    SELECT now() - make_interval(months => GREATEST(1, LEAST(COALESCE(p_months, 24), 60))) AS t0
  ), compras AS (
    SELECT COALESCE(cu.merged_into_id, cu.id) AS cid, btrim(i.size)::int AS sz, i.quantity::int AS q,
           COALESCE(s.paid_at, s.created_at) AS dt
    FROM lim
    JOIN pos_sales s ON s.created_at > lim.t0
    JOIN pos_sale_items i ON i.sale_id = s.id
    JOIN customers_unified cu ON cu.id = s.customer_unified_id
    WHERE COALESCE(s.status_cancelamento::text, 'ativo') = 'ativo' AND s.status IN ('paid', 'completed')
      AND NOT (s.external_source IS NOT DISTINCT FROM 'troca'
               AND EXISTS (SELECT 1 FROM trocas_devolucoes t WHERE t.id::text = s.external_order_id))
      AND btrim(COALESCE(i.size, '')) ~ '^[0-9]{2}$' AND i.quantity > 0
  ), trocas AS (
    SELECT t.id, t.created_at AS dt, COALESCE(cu.merged_into_id, cu.id) AS cid,
           (COALESCE(s.status_cancelamento::text, 'ativo') = 'ativo' AND s.status IN ('paid', 'completed')
            AND s.created_at > lim.t0) AS original_conta
    FROM lim
    JOIN trocas_devolucoes t ON t.created_at > lim.t0 AND t.status <> 'cancelada'
    JOIN pos_sales s ON s.id = t.pedido_original_id
    JOIN customers_unified cu ON cu.id = s.customer_unified_id
  ), mov AS (
    SELECT cid, sz, q, dt FROM compras
    UNION ALL  -- par devolvido de uma venda que ainda conta: sai
    SELECT t.cid, btrim(i.tamanho)::int, -i.quantidade, NULL::timestamptz
    FROM trocas t JOIN trocas_devolucoes_itens i ON i.troca_devolucao_id = t.id AND i.direcao = 'devolvido'
    WHERE t.original_conta AND btrim(COALESCE(i.tamanho, '')) ~ '^[0-9]{2}$' AND i.quantidade > 0
    UNION ALL  -- par de reposição: entra, com a data da troca
    SELECT t.cid, btrim(i.tamanho)::int, i.quantidade, t.dt
    FROM trocas t JOIN trocas_devolucoes_itens i ON i.troca_devolucao_id = t.id AND i.direcao = 'reposicao'
    WHERE btrim(COALESCE(i.tamanho, '')) ~ '^[0-9]{2}$' AND i.quantidade > 0
  ), por_num AS (
    SELECT cid, sz, sum(q)::int AS q, max(dt) AS dt
    FROM mov WHERE sz BETWEEN 33 AND 46
    GROUP BY 1, 2 HAVING sum(q) > 0
  ), a AS (
    SELECT p.*, sum(q) OVER w AS tot, count(*) OVER w AS n, max(q) OVER w AS topq
    FROM por_num p WINDOW w AS (PARTITION BY cid)
  ), b AS (
    SELECT a.*,
           count(*) FILTER (WHERE q = topq) OVER (PARTITION BY cid) AS n_top,
           row_number() OVER (PARTITION BY cid ORDER BY q DESC, dt DESC NULLS LAST, sz) AS rn,
           lead(dt) OVER (PARTITION BY cid ORDER BY q DESC, dt DESC NULLS LAST, sz) AS dt2
    FROM a
  )
  SELECT b.cid, b.sz,
         CASE WHEN b.tot = 1 THEN 'um_par'
              WHEN b.n_top = 1 THEN 'predominancia'
              WHEN b.dt IS NOT NULL AND b.dt IS DISTINCT FROM b.dt2 THEN 'desempate'
              ELSE 'empate_sem_desempate' END,
         b.tot::int, b.q, b.n::int
  FROM b JOIN customers_unified c ON c.id = b.cid AND c.merged_into_id IS NULL
  WHERE b.rn = 1;
$f$;
REVOKE ALL ON FUNCTION public.shoe_size_estimate_from_purchases(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shoe_size_estimate_from_purchases(integer) TO service_role;

-- Lista do que cada carga gravou (backup para desfazer). Só o servidor lê/escreve.
CREATE TABLE IF NOT EXISTS public._backup_shoe_size_estimate_fill (
  customer_id uuid NOT NULL,
  shoe_size text NOT NULL,
  grupo text NOT NULL,
  run_label text NOT NULL,
  filled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, run_label)
);
ALTER TABLE public._backup_shoe_size_estimate_fill ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._backup_shoe_size_estimate_fill FROM PUBLIC, anon, authenticated;
GRANT ALL ON public._backup_shoe_size_estimate_fill TO service_role;

-- Preenche, em lote pequeno, SÓ fichas sem número (e sem origem). Nunca sobrescreve. Só o servidor chama.
DROP FUNCTION IF EXISTS public.shoe_size_fill_from_purchases(integer, text);
-- p_only_ids: opcional, restringe a carga a essas fichas (usado pelas provas).
CREATE OR REPLACE FUNCTION public.shoe_size_fill_from_purchases(p_limit integer DEFAULT 500, p_run_label text DEFAULT NULL, p_only_ids uuid[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
DECLARE
  v_n integer;
  v_lim integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  v_label text := COALESCE(NULLIF(btrim(p_run_label), ''), 'carga_' || to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD'));
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  WITH alvo AS (
    SELECT c.id, e.shoe_size, e.grupo
    FROM public.shoe_size_estimate_from_purchases(24) e
    JOIN public.customers_unified c ON c.id = e.customer_id
    WHERE e.grupo <> 'empate_sem_desempate'
      AND COALESCE(btrim(c.shoe_size), '') = '' AND c.shoe_size_source IS NULL AND c.merged_into_id IS NULL
      AND (p_only_ids IS NULL OR c.id = ANY (p_only_ids))
    ORDER BY c.id
    LIMIT v_lim
    FOR UPDATE OF c SKIP LOCKED
  ), up AS (
    UPDATE public.customers_unified c
       SET shoe_size = alvo.shoe_size::text, shoe_size_source = 'inferido', shoe_size_updated_at = now()
      FROM alvo
     WHERE c.id = alvo.id AND COALESCE(btrim(c.shoe_size), '') = ''
    RETURNING c.id, alvo.shoe_size, alvo.grupo
  )
  INSERT INTO public._backup_shoe_size_estimate_fill (customer_id, shoe_size, grupo, run_label)
  SELECT id, shoe_size::text, grupo, v_label FROM up
  ON CONFLICT (customer_id, run_label) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$f$;
REVOKE ALL ON FUNCTION public.shoe_size_fill_from_purchases(integer, text, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shoe_size_fill_from_purchases(integer, text, uuid[]) TO service_role;
