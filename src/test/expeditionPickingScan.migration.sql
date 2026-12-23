-- Bipagem da Separação é logística, não valida a caixa na Conferência.
SET lock_timeout = '3s';
ALTER TABLE public.pos_expedition_events DROP CONSTRAINT pos_expedition_events_kind_check;
ALTER TABLE public.pos_expedition_events ADD CONSTRAINT pos_expedition_events_kind_check CHECK (kind IN ('partial_shipment','reopen','shipping_note','separate_shipment','auto_unified','unify_undone','picking_scan','picking_missing'));
CREATE OR REPLACE FUNCTION public.expedition_pick_scan(p_sale_ids uuid[], p_code text, p_request_id uuid, p_action text DEFAULT 'scan')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public
AS $$
DECLARE ids uuid[]; keys text[]; matches uuid[]; touched uuid[] := '{}'; hit public.pos_sale_items; i public.pos_sale_items;
  pending numeric; left_qty numeric; moved numeric := 0; answer jsonb; prior jsonb; anchor uuid; exact boolean;
BEGIN
  IF NOT coalesce(public.is_team_member((SELECT auth.uid())),false) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF coalesce(cardinality(p_sale_ids),0) NOT BETWEEN 1 AND 800 OR nullif(btrim(p_code),'') IS NULL OR length(p_code)>255 OR p_request_id IS NULL OR (p_action IS NULL OR p_action NOT IN ('scan','missing')) THEN RAISE EXCEPTION 'Bipagem inválida'; END IF;
  -- A tela envia a ordem de prioridade da fila; o servidor preserva essa ordem e trava em ordem fixa.
  SELECT array_agg(x ORDER BY pos) INTO ids FROM (SELECT x, min(pos) pos FROM unnest(p_sale_ids) WITH ORDINALITY u(x,pos) WHERE x IS NOT NULL GROUP BY x) q;
  IF ids IS NULL THEN RAISE EXCEPTION 'Pedidos inválidos'; END IF;
  SELECT min(x::text)::uuid INTO anchor FROM unnest(ids) x;
  -- Mesma ordem de trava em duas estações; nenhuma soma baseada no estado do navegador.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  PERFORM s.id FROM public.pos_sales s WHERE s.id=ANY(ids) ORDER BY s.id FOR UPDATE;
  IF (SELECT count(*) FROM public.pos_sales WHERE id=ANY(ids)) <> cardinality(ids) THEN RAISE EXCEPTION 'Pedido não disponível para esta conta'; END IF;
  SELECT e.details->'result' INTO prior FROM public.pos_expedition_events e WHERE e.sale_id=anchor AND e.created_by=(SELECT auth.uid()) AND e.kind IN ('picking_scan','picking_missing') AND e.details->>'request_id'=p_request_id::text LIMIT 1;
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  keys := public._exp_scan_keys(btrim(p_code));
  -- Busca apenas itens dos pedidos da tela, pelo índice de sale_id. Código exato vence equivalente.
  SELECT EXISTS(SELECT 1 FROM public.pos_sale_items x JOIN public.pos_sales s ON s.id=x.sale_id
    WHERE s.id=ANY(ids) AND s.expedition_stage IN ('separacao','conferencia','aguardando') AND s.status NOT IN ('cancelled','cancelado') AND s.status_cancelamento::text<>'cancelado' AND s.expedition_deleted_at IS NULL
      AND x.quantity-coalesce(x.expedition_conference_qty,0)-coalesce(x.expedition_waiting_qty,0)-coalesce(x.expedition_completed_qty,0)>0
      AND public._exp_item_exact_codes(x.sku,x.barcode) && keys) INTO exact;
  SELECT array_agg(x.id ORDER BY array_position(ids,s.id),x.created_at,x.id) INTO matches FROM public.pos_sale_items x JOIN public.pos_sales s ON s.id=x.sale_id
    WHERE s.id=ANY(ids) AND s.expedition_stage IN ('separacao','conferencia','aguardando') AND s.status NOT IN ('cancelled','cancelado') AND s.status_cancelamento::text<>'cancelado' AND s.expedition_deleted_at IS NULL
      AND x.quantity-coalesce(x.expedition_conference_qty,0)-coalesce(x.expedition_waiting_qty,0)-coalesce(x.expedition_completed_qty,0)>0
      AND (CASE WHEN exact THEN public._exp_item_exact_codes(x.sku,x.barcode) ELSE public._exp_item_equiv_codes(x.sku,x.barcode) END) && keys;
  IF matches IS NULL THEN RETURN jsonb_build_object('status','not_found','moved',0,'remaining',0); END IF;
  -- Faltas só são confirmadas depois de pelo menos um bipe daquele produto nesta sessão de pedidos.
  IF p_action='missing' AND NOT EXISTS(SELECT 1 FROM public.pos_expedition_events e WHERE e.sale_id=anchor AND e.created_by=(SELECT auth.uid()) AND e.kind='picking_scan' AND e.details->>'code'=public._exp_norm(p_code) AND (e.details->'result'->>'moved')::numeric>0) THEN RAISE EXCEPTION 'Bipe um par antes de informar a falta'; END IF;
  FOR i IN SELECT * FROM public.pos_sale_items WHERE id=ANY(matches) ORDER BY array_position(matches,id) FOR UPDATE LOOP
    pending := greatest(0,i.quantity-coalesce(i.expedition_conference_qty,0)-coalesce(i.expedition_waiting_qty,0)-coalesce(i.expedition_completed_qty,0));
    IF pending<=0 THEN CONTINUE; END IF;
    IF hit.id IS NULL THEN hit:=i; END IF;
    IF p_action='scan' THEN
      UPDATE public.pos_sale_items SET expedition_conference_qty=coalesce(expedition_conference_qty,0)+1, expedition_picked_qty=coalesce(expedition_conference_qty,0)+1+coalesce(expedition_waiting_qty,0) WHERE id=i.id;
      moved:=1;
    ELSE
      UPDATE public.pos_sale_items SET expedition_waiting_qty=coalesce(expedition_waiting_qty,0)+pending, expedition_picked_qty=coalesce(expedition_conference_qty,0)+coalesce(expedition_waiting_qty,0)+pending WHERE id=i.id;
      moved:=moved+pending;
    END IF;
    touched:=array_append(touched,i.sale_id);
    IF p_action='scan' THEN EXIT; END IF;
  END LOOP;
  -- Uma venda pode aparecer em mais de uma etapa; mantém Separação enquanto houver outros pares nela.
  WITH target AS (SELECT s.id, CASE
    WHEN EXISTS(SELECT 1 FROM public.pos_sale_items x WHERE x.sale_id=s.id AND x.quantity-coalesce(x.expedition_conference_qty,0)-coalesce(x.expedition_waiting_qty,0)-coalesce(x.expedition_completed_qty,0)>0) THEN 'separacao'
    WHEN EXISTS(SELECT 1 FROM public.pos_sale_items x WHERE x.sale_id=s.id AND coalesce(x.expedition_conference_qty,0)>0) THEN 'conferencia'
    ELSE 'aguardando' END AS stage FROM public.pos_sales s WHERE s.id=ANY(touched))
  UPDATE public.pos_sales s SET expedition_stage=t.stage FROM target t WHERE s.id=t.id AND s.expedition_stage IS DISTINCT FROM t.stage;
  UPDATE public.pos_sales s SET expedition_waiting_products=q.missing FROM (
    SELECT x.sale_id, bool_or(coalesce(x.expedition_conference_qty,0)+coalesce(x.expedition_completed_qty,0)<coalesce(x.quantity,0)) missing
    FROM public.pos_sale_items x WHERE x.sale_id=ANY(touched) GROUP BY x.sale_id) q
  WHERE s.id=q.sale_id AND s.expedition_waiting_products IS DISTINCT FROM q.missing;
  SELECT coalesce(sum(greatest(0,x.quantity-coalesce(x.expedition_conference_qty,0)-coalesce(x.expedition_waiting_qty,0)-coalesce(x.expedition_completed_qty,0))),0) INTO left_qty FROM public.pos_sale_items x WHERE x.id=ANY(matches);
  answer:=jsonb_build_object('status','ok','moved',moved,'remaining',left_qty,'product_name',hit.product_name,'variant_name',hit.variant_name,'size',hit.size,'sale_item_id',hit.id,'sale_id',hit.sale_id);
  PERFORM public._expedition_log_event(anchor,CASE WHEN p_action='scan' THEN 'picking_scan' ELSE 'picking_missing' END,jsonb_build_object('request_id',p_request_id,'code',public._exp_norm(p_code),'result',answer,'sale_ids',ids,'affected_sales',touched));
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.expedition_pick_scan(uuid[],text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.expedition_pick_scan(uuid[],text,uuid,text) TO authenticated,service_role;
