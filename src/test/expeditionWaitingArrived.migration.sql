-- Aguardando: "Chegou" move os pares no servidor (nunca soma no navegador) e cada falta guarda desde quando e quem informou.
SET lock_timeout = '3s';
ALTER TABLE public.pos_sale_items ADD COLUMN IF NOT EXISTS expedition_waiting_since timestamptz, ADD COLUMN IF NOT EXISTS expedition_waiting_by text;
CREATE OR REPLACE FUNCTION public.pos_sale_item_stamp_waiting() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $$
BEGIN
  IF coalesce(NEW.expedition_waiting_qty,0) <= 0 THEN
    NEW.expedition_waiting_since := NULL; NEW.expedition_waiting_by := NULL;
  ELSIF coalesce(OLD.expedition_waiting_qty,0) <= 0 THEN
    NEW.expedition_waiting_since := now();
    NEW.expedition_waiting_by := (SELECT nullif(btrim(pr.display_name),'') FROM public.profiles pr WHERE pr.user_id = (SELECT auth.uid()) LIMIT 1);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.pos_sale_item_stamp_waiting() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_pos_sale_item_stamp_waiting ON public.pos_sale_items;
CREATE TRIGGER trg_pos_sale_item_stamp_waiting BEFORE UPDATE OF expedition_waiting_qty ON public.pos_sale_items FOR EACH ROW
  WHEN (coalesce(NEW.expedition_waiting_qty,0) IS DISTINCT FROM coalesce(OLD.expedition_waiting_qty,0)) EXECUTE FUNCTION public.pos_sale_item_stamp_waiting();

ALTER TABLE public.pos_expedition_events DROP CONSTRAINT pos_expedition_events_kind_check;
ALTER TABLE public.pos_expedition_events ADD CONSTRAINT pos_expedition_events_kind_check CHECK (kind IN ('partial_shipment','reopen','shipping_note','separate_shipment','auto_unified','unify_undone','picking_scan','picking_missing','waiting_arrived'));

CREATE OR REPLACE FUNCTION public.expedition_waiting_arrived(p_item_ids uuid[], p_qty integer, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public
AS $$
DECLARE ids uuid[]; sales uuid[]; touched uuid[] := '{}'; i public.pos_sale_items; left_qty numeric; take numeric; moved numeric := 0; still numeric; anchor uuid; prior jsonb; answer jsonb;
BEGIN
  IF NOT coalesce(public.is_team_member((SELECT auth.uid())),false) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF coalesce(cardinality(p_item_ids),0) NOT BETWEEN 1 AND 200 OR p_qty IS NULL OR p_qty NOT BETWEEN 1 AND 999 OR p_request_id IS NULL THEN RAISE EXCEPTION 'Chegada inválida'; END IF;
  -- A tela envia os pedidos na ordem da fila (prioridade, depois o mais antigo): quem está na frente recebe o par primeiro.
  SELECT array_agg(x ORDER BY pos) INTO ids FROM (SELECT x, min(pos) pos FROM unnest(p_item_ids) WITH ORDINALITY u(x,pos) WHERE x IS NOT NULL GROUP BY x) q;
  IF ids IS NULL THEN RAISE EXCEPTION 'Chegada inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT array_agg(DISTINCT x.sale_id) INTO sales FROM public.pos_sale_items x WHERE x.id = ANY(ids);
  IF sales IS NULL OR (SELECT count(*) FROM public.pos_sale_items x WHERE x.id = ANY(ids)) <> cardinality(ids) THEN RAISE EXCEPTION 'Produto não disponível para esta conta'; END IF;
  PERFORM s.id FROM public.pos_sales s WHERE s.id = ANY(sales) ORDER BY s.id FOR UPDATE;
  IF (SELECT count(*) FROM public.pos_sales s WHERE s.id = ANY(sales)) <> cardinality(sales) THEN RAISE EXCEPTION 'Pedido não disponível para esta conta'; END IF;
  SELECT min(x::text)::uuid INTO anchor FROM unnest(sales) x;
  -- Repetir a mesma tentativa (queda de rede, clique duplo) devolve a mesma resposta e não move de novo.
  SELECT e.details->'result' INTO prior FROM public.pos_expedition_events e WHERE e.sale_id = anchor AND e.created_by = (SELECT auth.uid()) AND e.kind = 'waiting_arrived' AND e.details->>'request_id' = p_request_id::text LIMIT 1;
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  left_qty := p_qty;
  FOR i IN SELECT x.* FROM public.pos_sale_items x JOIN public.pos_sales s ON s.id = x.sale_id
    WHERE x.id = ANY(ids) AND s.expedition_stage IN ('separacao','conferencia','aguardando') AND s.status NOT IN ('cancelled','cancelado')
      AND s.status_cancelamento::text <> 'cancelado' AND s.expedition_deleted_at IS NULL AND coalesce(x.expedition_waiting_qty,0) > 0
    ORDER BY array_position(ids, x.id) FOR UPDATE OF x LOOP
    EXIT WHEN left_qty <= 0;
    take := least(i.expedition_waiting_qty, left_qty);
    -- O par que chegou vai para a Conferência, onde a caixa continua sendo bipada.
    UPDATE public.pos_sale_items SET expedition_waiting_qty = expedition_waiting_qty - take, expedition_conference_qty = coalesce(expedition_conference_qty,0) + take WHERE id = i.id;
    moved := moved + take; left_qty := left_qty - take; touched := array_append(touched, i.sale_id);
  END LOOP;
  SELECT coalesce(sum(coalesce(x.expedition_waiting_qty,0)),0) INTO still FROM public.pos_sale_items x WHERE x.id = ANY(ids);
  IF moved = 0 THEN RETURN jsonb_build_object('status','nothing','moved',0,'remaining',still); END IF;
  -- Mesma regra de etapa da Separação por bipe: par ainda não separado mantém a venda na Separação.
  WITH target AS (SELECT s.id, CASE
    WHEN EXISTS(SELECT 1 FROM public.pos_sale_items x WHERE x.sale_id=s.id AND x.quantity-coalesce(x.expedition_conference_qty,0)-coalesce(x.expedition_waiting_qty,0)-coalesce(x.expedition_completed_qty,0)>0) THEN 'separacao'
    WHEN EXISTS(SELECT 1 FROM public.pos_sale_items x WHERE x.sale_id=s.id AND coalesce(x.expedition_conference_qty,0)>0) THEN 'conferencia'
    ELSE 'aguardando' END AS stage FROM public.pos_sales s WHERE s.id=ANY(touched))
  UPDATE public.pos_sales s SET expedition_stage=t.stage FROM target t WHERE s.id=t.id AND s.expedition_stage IS DISTINCT FROM t.stage;
  UPDATE public.pos_sales s SET expedition_waiting_products=q.missing FROM (
    SELECT x.sale_id, bool_or(coalesce(x.expedition_conference_qty,0)+coalesce(x.expedition_completed_qty,0)<coalesce(x.quantity,0)) missing
    FROM public.pos_sale_items x WHERE x.sale_id=ANY(touched) GROUP BY x.sale_id) q
  WHERE s.id=q.sale_id AND s.expedition_waiting_products IS DISTINCT FROM q.missing;
  answer := jsonb_build_object('status','ok','moved',moved,'remaining',still,'sales',(SELECT count(DISTINCT t) FROM unnest(touched) t));
  PERFORM public._expedition_log_event(anchor,'waiting_arrived',jsonb_build_object('request_id',p_request_id,'requested',p_qty,'result',answer,'item_ids',ids,'affected_sales',(SELECT array_agg(DISTINCT t) FROM unnest(touched) t)));
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.expedition_waiting_arrived(uuid[],integer,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_waiting_arrived(uuid[],integer,uuid) TO authenticated, service_role;
