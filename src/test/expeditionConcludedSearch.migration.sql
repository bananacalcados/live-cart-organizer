-- Expedição (18/12/2026): busca dos Concluídos no servidor e contador "Com aviso" com a mesma regra das abas.
-- Só leitura, com as permissões de quem consulta (SECURITY INVOKER). Nenhum índice novo: pos_sale_items é lido por sale_id.

-- Pedidos concluídos do período que têm o produto procurado (nome, variação, SKU, código de barras ou tamanho exato).
-- O texto do cliente (nome, e-mail, telefone, CPF ou rastreio) estreita ANTES do teto, para a busca combinada não perder pedido antigo.
CREATE OR REPLACE FUNCTION public.expedition_concluded_product_search(
  p_store_id uuid, p_product text, p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL,
  p_customer text DEFAULT NULL, p_limit integer DEFAULT 200, p_offset integer DEFAULT 0)
RETURNS TABLE(sale_id uuid)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH t AS (
    SELECT '%' || regexp_replace(public.unaccent(lower(btrim(coalesce(p_product, '')))), '([\\%_])', '\\\1', 'g') || '%' AS prod,
           public.unaccent(lower(btrim(coalesce(p_product, '')))) AS prod_exact,
           '%' || regexp_replace(public.unaccent(lower(btrim(coalesce(p_customer, '')))), '([\\%_])', '\\\1', 'g') || '%' AS cust,
           length(btrim(coalesce(p_customer, ''))) >= 3 AS has_cust,
           regexp_replace(coalesce(p_customer, ''), '\D', '', 'g') AS digits
  )
  SELECT s.id FROM public.pos_sales s, t
  WHERE length(btrim(coalesce(p_product, ''))) >= 2
    AND s.expedition_stage = 'concluido' AND s.sale_type IN ('live', 'online')
    AND (p_store_id IS NULL OR s.store_id = p_store_id)
    AND (p_from IS NULL OR s.expedition_finished_at >= p_from)
    AND (p_to IS NULL OR s.expedition_finished_at <= p_to)
    AND (NOT t.has_cust
      OR public.unaccent(lower(coalesce(s.customer_name, ''))) LIKE t.cust
      OR lower(coalesce(s.customer_email, '')) LIKE t.cust
      OR lower(coalesce(s.tracking_code, '')) LIKE t.cust
      OR (length(t.digits) >= 4 AND (regexp_replace(coalesce(s.customer_phone, ''), '\D', '', 'g') LIKE '%' || t.digits || '%'
                                  OR regexp_replace(coalesce(s.customer_cpf, ''), '\D', '', 'g') LIKE '%' || t.digits || '%')))
    AND EXISTS (SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id = s.id AND (
          public.unaccent(lower(coalesce(i.product_name, ''))) LIKE t.prod
       OR public.unaccent(lower(coalesce(i.variant_name, ''))) LIKE t.prod
       OR lower(coalesce(i.sku, '')) LIKE t.prod
       OR lower(coalesce(i.barcode, '')) LIKE t.prod
       OR lower(coalesce(i.size, '')) = t.prod_exact))
  ORDER BY s.created_at DESC, s.id
  LIMIT LEAST(GREATEST(coalesce(p_limit, 200), 1), 200) OFFSET GREATEST(coalesce(p_offset, 0), 0);
$$;
REVOKE ALL ON FUNCTION public.expedition_concluded_product_search(uuid, text, timestamptz, timestamptz, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_concluded_product_search(uuid, text, timestamptz, timestamptz, text, integer, integer) TO authenticated;

-- Pedidos em aberto com aviso de atenção, por etapa: mesma regra de pos_expedition_stage_counts
-- (pago ou pagamento na entrega; Separação/Aguardando/Conferência pela quantidade dos itens), para o contador bater com as abas.
CREATE OR REPLACE FUNCTION public.expedition_alert_counts(p_store_id uuid DEFAULT NULL)
RETURNS TABLE(stage text, total bigint)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
WITH eligible AS (
 SELECT s.id, s.expedition_stage FROM public.pos_sales s
 WHERE (p_store_id IS NULL OR s.store_id = p_store_id)
 AND s.sale_type IN ('live','online')
 AND s.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia')
 AND s.status <> 'cancelled'
 AND s.shipping_notes LIKE '⚠%'
 AND ((s.status NOT IN ('online_pending','pending','pending_pickup','payment_failed') AND (s.paid_at IS NOT NULL OR s.status IN ('completed','paid','pending_sync'))) OR s.payment_on_delivery IS TRUE)
), memberships AS (
 SELECT e.id, e.expedition_stage AS stage FROM eligible e WHERE e.expedition_stage IN ('novo','preparacao')
 UNION
 SELECT e.id, v.stage FROM eligible e JOIN public.pos_sale_items i ON i.sale_id = e.id
 CROSS JOIN LATERAL (VALUES
 ('separacao'::text, GREATEST(0, COALESCE(i.quantity,0) - COALESCE(i.expedition_conference_qty,0) - COALESCE(i.expedition_waiting_qty,0) - COALESCE(i.expedition_completed_qty,0))),
 ('aguardando'::text, COALESCE(i.expedition_waiting_qty,0)),
 ('conferencia'::text, COALESCE(i.expedition_conference_qty,0))) v(stage, qty)
 WHERE e.expedition_stage IN ('separacao','aguardando','conferencia') AND v.qty > 0
)
SELECT m.stage, count(DISTINCT m.id) FROM memberships m GROUP BY m.stage;
$$;
REVOKE ALL ON FUNCTION public.expedition_alert_counts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_alert_counts(uuid) TO authenticated;
