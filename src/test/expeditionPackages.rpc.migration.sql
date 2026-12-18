-- Pacotes já enviados do envio inteiro (a própria venda e as do mesmo agrupamento), para a lista e o diálogo
-- mostrarem "1º pacote / 2º pacote" em uma leitura só, sem consulta por cartão.
CREATE OR REPLACE FUNCTION public.expedition_shipment_packages(p_sale_ids uuid[])
 RETURNS TABLE(anchor_sale_id uuid, sale_id uuid, seq integer, tracking_code text, carrier text, tracking_carrier text, tracking_url text, items jsonb, shipped_at timestamptz, shipped_by_name text)
 LANGUAGE sql STABLE SET search_path TO ''
AS $function$
  SELECT x.anchor, k.sale_id, k.seq, k.tracking_code, k.carrier, k.tracking_carrier, k.tracking_url, k.items, k.shipped_at, k.shipped_by_name
  FROM (
    SELECT s.id AS anchor, s.id AS member FROM public.pos_sales s WHERE s.id = ANY(p_sale_ids)
    UNION
    SELECT s.id, g.id FROM public.pos_sales s JOIN public.pos_sales g ON g.expedition_group_id = s.expedition_group_id
     WHERE s.id = ANY(p_sale_ids) AND s.expedition_group_id IS NOT NULL
  ) x JOIN public.pos_sale_packages k ON k.sale_id = x.member
  WHERE cardinality(p_sale_ids) <= 200
  ORDER BY x.anchor, k.seq, k.sale_id
  LIMIT 1000
$function$;
REVOKE ALL ON FUNCTION public.expedition_shipment_packages(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_shipment_packages(uuid[]) TO authenticated, service_role;
