-- Expedição do PDV (18/12/2026): envio só conclui inteiro, etapa por venda, rastreio único,
-- venda criada em dobro e cancelada fora da Expedição. Nenhuma regra de bipagem (02/12) muda.
SET LOCAL lock_timeout = '5s';

-- Consultas reais: rastreio repetido (gatilho abaixo) e irmãs do envio unificado (conclusão e sync_order_stage_from_expedition).
CREATE INDEX IF NOT EXISTS idx_pos_sales_tracking_norm ON public.pos_sales (upper(btrim(tracking_code))) WHERE tracking_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pos_sales_expedition_group ON public.pos_sales (expedition_group_id) WHERE expedition_group_id IS NOT NULL;

-- Registro de quem/quando: envio parcial e reabertura de envio concluído.
CREATE TABLE IF NOT EXISTS public.pos_expedition_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES public.pos_sales(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('partial_shipment','reopen')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pos_expedition_events_sale ON public.pos_expedition_events (sale_id, created_at DESC);
GRANT SELECT ON public.pos_expedition_events TO authenticated;
GRANT ALL ON public.pos_expedition_events TO service_role;
ALTER TABLE public.pos_expedition_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Equipe lê eventos da expedição" ON public.pos_expedition_events;
CREATE POLICY "Equipe lê eventos da expedição" ON public.pos_expedition_events FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

-- Irmãs ainda abertas do mesmo envio unificado (enxerga todas as lojas; devolve só ids).
CREATE OR REPLACE FUNCTION public._expedition_open_group_siblings(p_ids uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT CASE WHEN public.is_team_member((SELECT auth.uid())) THEN coalesce(array_agg(g.id), '{}'::uuid[]) ELSE '{}'::uuid[] END
  FROM public.pos_sales g
  WHERE g.expedition_group_id IN (SELECT x.expedition_group_id FROM public.pos_sales x WHERE x.id = ANY(p_ids) AND x.expedition_group_id IS NOT NULL)
    AND NOT (g.id = ANY(p_ids))
    AND g.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia')
    AND g.status <> 'cancelled' AND g.status_cancelamento::text <> 'cancelado' AND g.expedition_deleted_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public._expedition_open_group_siblings(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._expedition_open_group_siblings(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._expedition_log_event(p_sale uuid, p_kind text, p_details jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF NOT public.is_team_member((SELECT auth.uid())) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  INSERT INTO public.pos_expedition_events(sale_id, kind, details, created_by) VALUES (p_sale, p_kind, coalesce(p_details,'{}'::jsonb), (SELECT auth.uid()));
END $$;
REVOKE ALL ON FUNCTION public._expedition_log_event(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._expedition_log_event(uuid, text, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pos_expedition_transition(p_orders jsonb, p_mode text, p_target text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_shipping jsonb DEFAULT '{}'::jsonb, p_finished_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE ids uuid[]; locked public.pos_sales%rowtype; wanted jsonb; item jsonb; actual public.pos_sale_items%rowtype; all_done boolean; has_check boolean; has_wait boolean; summary text;
  v_bad text; v_trk text; v_prev jsonb; v_partial boolean := false; r record; v_stage text; v_stages jsonb := '{}'::jsonb;
BEGIN
IF NOT public.is_team_member((SELECT auth.uid())) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
IF jsonb_typeof(p_orders)<>'array' OR jsonb_array_length(p_orders) NOT BETWEEN 1 AND 100 OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)>200 THEN RAISE EXCEPTION 'Lote inválido'; END IF;
IF p_mode NOT IN ('advance','items','waiting','finish','back','bulk_back') THEN RAISE EXCEPTION 'Ação inválida'; END IF;
IF p_mode<>'finish' AND (p_target IS NULL OR p_target NOT IN ('novo','preparacao','separacao','aguardando','conferencia','concluido')) THEN RAISE EXCEPTION 'Etapa inválida'; END IF;
SELECT array_agg(DISTINCT (o->>'id')::uuid ORDER BY (o->>'id')::uuid) INTO ids FROM jsonb_array_elements(p_orders) o;
IF cardinality(ids)<>jsonb_array_length(p_orders) OR (SELECT count(DISTINCT i->>'id') FROM jsonb_array_elements(p_items) i)<>jsonb_array_length(p_items) THEN RAISE EXCEPTION 'Pedidos ou itens duplicados'; END IF;
FOR locked IN SELECT * FROM public.pos_sales WHERE id=ANY(ids) ORDER BY id FOR UPDATE LOOP
SELECT o INTO wanted FROM jsonb_array_elements(p_orders) o WHERE (o->>'id')::uuid=locked.id;
IF locked.expedition_stage IS DISTINCT FROM wanted->>'stage' OR (wanted->>'updated_at' IS NOT NULL AND locked.updated_at IS DISTINCT FROM (wanted->>'updated_at')::timestamptz) THEN RAISE EXCEPTION 'Já foi movido por outra pessoa' USING HINT='expedition_conflict'; END IF;
IF p_mode='advance' AND locked.expedition_stage='novo' AND coalesce(locked.payment_details->>'is_avulso','false')='true' AND coalesce(locked.payment_details->>'avulso_completed','false')<>'true' THEN RAISE EXCEPTION 'Complete o pedido avulso na versão completa'; END IF;
END LOOP;
IF (SELECT count(*) FROM public.pos_sales WHERE id=ANY(ids))<>cardinality(ids) THEN RAISE EXCEPTION 'Pedido inexistente ou sem permissão'; END IF;
FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
SELECT * INTO actual FROM public.pos_sale_items WHERE id=(item->>'id')::uuid AND sale_id=ANY(ids) FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'Item não pertence ao pedido'; END IF;
IF actual.quantity IS DISTINCT FROM (item->>'total_qty')::numeric OR coalesce(actual.expedition_conference_qty,0)<>(item->>'conference')::numeric OR coalesce(actual.expedition_waiting_qty,0)<>(item->>'waiting')::numeric OR coalesce(actual.expedition_completed_qty,0)<>(item->>'completed')::numeric OR coalesce(actual.expedition_picked_qty,0)<>(item->>'picked')::numeric THEN RAISE EXCEPTION 'Já foi movido por outra pessoa' USING HINT='expedition_conflict'; END IF;
IF (item->>'qty')::numeric<0 OR (item->>'qty')::numeric>actual.quantity THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
END LOOP;
IF p_mode='finish' THEN
-- O envio é o grupo inteiro: nenhuma venda aberta da mesma cliente pode ficar de fora.
IF cardinality(public._expedition_open_group_siblings(ids))>0 THEN RAISE EXCEPTION 'Este envio tem mais pedidos da mesma cliente: confira todos antes de concluir' USING HINT='expedition_group_incomplete'; END IF;
IF jsonb_array_length(p_items)=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) i WHERE coalesce((i->>'scanned')::boolean,false)=false OR coalesce((i->>'feet_ok')::boolean,false)=false) THEN RAISE EXCEPTION 'Bipe e confira todos os itens'; END IF;
IF coalesce(p_shipping->>'carrier','')='' THEN RAISE EXCEPTION 'Selecione a forma de envio'; END IF;
v_trk:=nullif(btrim(p_shipping->>'tracking'),'');
-- Restante de envio parcial exige etiqueta nova: o código do que já saiu não pode ser reaproveitado.
IF v_trk IS NOT NULL THEN
SELECT e.details INTO v_prev FROM public.pos_expedition_events e WHERE e.sale_id IN (SELECT g.id FROM public.pos_sales g WHERE g.id=ANY(ids) OR g.expedition_group_id IN (SELECT x.expedition_group_id FROM public.pos_sales x WHERE x.id=ANY(ids) AND x.expedition_group_id IS NOT NULL)) AND e.kind='partial_shipment' AND upper(btrim(e.details->>'tracking'))=upper(v_trk) ORDER BY e.created_at DESC LIMIT 1;
IF v_prev IS NOT NULL THEN RAISE EXCEPTION 'O restante deste pedido precisa de etiqueta nova: o código % é do envio parcial de %', v_trk, coalesce(v_prev->>'date','antes') USING HINT='expedition_partial_label'; END IF;
END IF;
DELETE FROM public.pos_expedition_checks WHERE sale_id=ANY(ids);
INSERT INTO public.pos_expedition_checks(sale_id,sale_item_id,barcode,scanned,feet_ok,has_defect) SELECT check_item.sale_id,check_item.id,check_item.barcode,(i->>'scanned')::boolean,(i->>'feet_ok')::boolean,coalesce((i->>'has_defect')::boolean,false) FROM jsonb_array_elements(p_items) i JOIN public.pos_sale_items check_item ON check_item.id=(i->>'id')::uuid;
FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
UPDATE public.pos_sale_items SET expedition_completed_qty=coalesce(expedition_completed_qty,0)+CASE WHEN coalesce(expedition_conference_qty,0)<>0 THEN expedition_conference_qty ELSE (item->>'qty')::numeric END,expedition_conference_qty=0 WHERE id=(item->>'id')::uuid;
END LOOP;
-- Cobertura: tudo que não saiu agora precisa estar explicitamente em "aguardando".
SELECT string_agg(i.product_name, ', ') INTO v_bad FROM public.pos_sale_items i WHERE i.sale_id=ANY(ids) AND coalesce(i.quantity,0)-coalesce(i.expedition_completed_qty,0)-coalesce(i.expedition_waiting_qty,0)>0;
IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'Ainda há produtos deste envio fora da conferência: %. Bipe todos antes de concluir, ou marque o que falta como aguardando.', v_bad USING HINT='expedition_incomplete'; END IF;
v_partial:=EXISTS(SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id=ANY(ids) AND coalesce(i.quantity,0)>coalesce(i.expedition_completed_qty,0));
-- Tela nova manda partial=true|false; a tela antiga (sem a chave) segue podendo enviar o que está pronto com o resto em aguardando.
IF v_partial AND p_shipping ? 'partial' AND NOT coalesce((p_shipping->>'partial')::boolean,false) THEN RAISE EXCEPTION 'Este envio tem produtos aguardando. Para enviar só o que está pronto, use "Enviar parcial".' USING HINT='expedition_partial_confirm'; END IF;
-- Etapa e rastreio por venda: cada uma só com os próprios itens.
FOR r IN SELECT s.id,
    coalesce(bool_and(coalesce(i.expedition_completed_qty,0)>=coalesce(i.quantity,0)),true) AS done,
    coalesce(bool_or(coalesce(i.expedition_conference_qty,0)>0),false) AS chk,
    coalesce(bool_or(coalesce(i.expedition_waiting_qty,0)>0),false) AS wait,
    coalesce(bool_or(i.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(p_items) x)),false) AS shipped_now
  FROM public.pos_sales s LEFT JOIN public.pos_sale_items i ON i.sale_id=s.id WHERE s.id=ANY(ids) GROUP BY s.id ORDER BY s.id LOOP
  v_stage:=CASE WHEN r.done THEN 'concluido' WHEN r.chk THEN 'conferencia' WHEN r.wait THEN 'aguardando' ELSE 'separacao' END;
  v_stages:=v_stages||jsonb_build_object(r.id::text,v_stage);
  IF r.done OR r.shipped_now THEN
    UPDATE public.pos_sales SET expedition_stage=v_stage,expedition_finished_at=CASE WHEN r.done THEN coalesce(p_finished_at,now()) ELSE NULL END,expedition_waiting_products=NOT r.done,shipping_carrier=p_shipping->>'carrier',tracking_carrier=p_shipping->>'tracking_carrier',tracking_code=v_trk,tracking_url=nullif(btrim(p_shipping->>'tracking_url'),''),delivery_days=nullif(btrim(p_shipping->>'delivery_days'),''),courier_name=nullif(btrim(p_shipping->>'courier'),'') WHERE id=r.id;
  ELSE
    -- Nada desta venda saiu: não recebe rastreio nem transportadora, e perde o código deste envio se já estava gravado nela.
    UPDATE public.pos_sales SET expedition_stage=v_stage,expedition_finished_at=NULL,expedition_waiting_products=true,
      tracking_url=CASE WHEN v_trk IS NOT NULL AND upper(btrim(coalesce(tracking_code,'')))=upper(v_trk) THEN NULL ELSE tracking_url END,
      tracking_code=CASE WHEN v_trk IS NOT NULL AND upper(btrim(coalesce(tracking_code,'')))=upper(v_trk) THEN NULL ELSE tracking_code END
    WHERE id=r.id AND (expedition_stage IS DISTINCT FROM v_stage OR expedition_waiting_products IS DISTINCT FROM true OR expedition_finished_at IS NOT NULL OR (v_trk IS NOT NULL AND upper(btrim(coalesce(tracking_code,'')))=upper(v_trk)));
  END IF;
  -- Envio parcial: toda venda que saiu agora registra o envio (quem/quando), mesmo a que ficou concluída.
  IF v_partial AND r.shipped_now THEN
    PERFORM public._expedition_log_event(r.id,'partial_shipment',jsonb_build_object('tracking',v_trk,'carrier',p_shipping->>'carrier','date',to_char(now() AT TIME ZONE 'America/Sao_Paulo','DD/MM'),
      'items',(SELECT jsonb_agg(jsonb_build_object('id',x->>'id','qty',x->>'qty')) FROM jsonb_array_elements(p_items) x JOIN public.pos_sale_items pi ON pi.id=(x->>'id')::uuid AND pi.sale_id=r.id)));
  END IF;
END LOOP;
SELECT bool_and(coalesce(expedition_completed_qty,0)>=coalesce(quantity,0)),bool_or(coalesce(expedition_conference_qty,0)>0),bool_or(coalesce(expedition_waiting_qty,0)>0) INTO all_done,has_check,has_wait FROM public.pos_sale_items WHERE sale_id=ANY(ids);
summary:=CASE WHEN all_done THEN 'concluido' WHEN has_check THEN 'conferencia' WHEN has_wait THEN 'aguardando' ELSE 'separacao' END;
RETURN jsonb_build_object('stage',summary,'allCompleted',all_done,'partial',v_partial,'stages',v_stages);
ELSIF p_mode IN ('items','waiting') THEN
FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
IF p_mode='waiting' THEN
UPDATE public.pos_sale_items SET expedition_waiting_qty=greatest(0,coalesce(expedition_waiting_qty,0)-(item->>'qty')::numeric),expedition_conference_qty=coalesce(expedition_conference_qty,0)+(item->>'qty')::numeric,expedition_picked_qty=coalesce(expedition_conference_qty,0)+(item->>'qty')::numeric+greatest(0,coalesce(expedition_waiting_qty,0)-(item->>'qty')::numeric)+coalesce(expedition_completed_qty,0) WHERE id=(item->>'id')::uuid;
ELSE
UPDATE public.pos_sale_items SET expedition_picked_qty=coalesce(expedition_conference_qty,0)+CASE WHEN p_target='conferencia' THEN (item->>'qty')::numeric ELSE 0 END+coalesce(expedition_waiting_qty,0)+CASE WHEN p_target='aguardando' THEN (item->>'qty')::numeric ELSE 0 END+coalesce(expedition_completed_qty,0),expedition_conference_qty=coalesce(expedition_conference_qty,0)+CASE WHEN p_target='conferencia' THEN (item->>'qty')::numeric ELSE 0 END,expedition_waiting_qty=coalesce(expedition_waiting_qty,0)+CASE WHEN p_target='aguardando' THEN (item->>'qty')::numeric ELSE 0 END WHERE id=(item->>'id')::uuid;
END IF; END LOOP;
-- Venda com todos os itens já concluídos não é arrastada para outra etapa aberta por causa das outras do lote.
UPDATE public.pos_sales s SET expedition_stage=p_target WHERE s.id=ANY(ids) AND NOT (EXISTS(SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id=s.id) AND NOT EXISTS(SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id=s.id AND coalesce(i.expedition_completed_qty,0)<coalesce(i.quantity,0)));
UPDATE public.pos_sales s SET expedition_waiting_products=true WHERE s.id=ANY(ids) AND s.expedition_waiting_products=false AND EXISTS(SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id=s.id AND coalesce(i.expedition_conference_qty,0)+coalesce(i.expedition_completed_qty,0)<coalesce(i.quantity,0));
UPDATE public.pos_sales s SET expedition_waiting_products=false WHERE s.id=ANY(ids) AND s.expedition_waiting_products=true AND NOT EXISTS(SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id=s.id AND coalesce(i.expedition_conference_qty,0)+coalesce(i.expedition_completed_qty,0)<coalesce(i.quantity,0));
ELSIF p_mode IN ('back','bulk_back') THEN
IF p_mode='back' THEN
FOR wanted IN SELECT value FROM jsonb_array_elements(p_orders) LOOP
IF wanted->>'stage'='aguardando' THEN
FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP UPDATE public.pos_sale_items SET expedition_waiting_qty=0,expedition_picked_qty=coalesce(expedition_conference_qty,0)+coalesce(expedition_completed_qty,0) WHERE id=(item->>'id')::uuid AND sale_id=(wanted->>'id')::uuid; END LOOP;
ELSIF p_target IN ('novo','preparacao','separacao') THEN UPDATE public.pos_sale_items SET expedition_conference_qty=0,expedition_waiting_qty=0,expedition_picked_qty=0 WHERE sale_id=(wanted->>'id')::uuid AND expedition_completed_qty=0; END IF; END LOOP;
END IF;
-- Reabrir envio com tudo concluído: os concluídos são zerados de forma explícita e fica registrado quem/quando.
IF p_target<>'concluido' THEN
FOR r IN SELECT s.id, s.expedition_stage AS old_stage, jsonb_agg(jsonb_build_object('id',i.id,'completed',i.expedition_completed_qty)) AS snap
  FROM public.pos_sales s JOIN public.pos_sale_items i ON i.sale_id=s.id WHERE s.id=ANY(ids) GROUP BY s.id, s.expedition_stage
  HAVING bool_and(coalesce(i.expedition_completed_qty,0)>=coalesce(i.quantity,0)) AND bool_or(coalesce(i.quantity,0)>0) LOOP
  PERFORM public._expedition_log_event(r.id,'reopen',jsonb_build_object('from',r.old_stage,'to',p_target,'items',r.snap));
  IF p_target='conferencia' THEN
    UPDATE public.pos_sale_items SET expedition_conference_qty=coalesce(expedition_completed_qty,0),expedition_completed_qty=0,expedition_waiting_qty=0,expedition_picked_qty=coalesce(expedition_completed_qty,0) WHERE sale_id=r.id;
  ELSIF p_target='aguardando' THEN
    UPDATE public.pos_sale_items SET expedition_waiting_qty=coalesce(expedition_completed_qty,0),expedition_completed_qty=0,expedition_conference_qty=0,expedition_picked_qty=coalesce(expedition_completed_qty,0) WHERE sale_id=r.id;
  ELSE
    UPDATE public.pos_sale_items SET expedition_completed_qty=0,expedition_conference_qty=0,expedition_waiting_qty=0,expedition_picked_qty=0 WHERE sale_id=r.id;
  END IF;
END LOOP;
END IF;
IF p_mode='back' AND p_target IN ('novo','preparacao','separacao') THEN UPDATE public.pos_sales SET expedition_stage=p_target,expedition_finished_at=NULL,expedition_waiting_products=false WHERE id=ANY(ids); ELSE UPDATE public.pos_sales SET expedition_stage=p_target,expedition_finished_at=NULL WHERE id=ANY(ids); END IF;
ELSIF p_target='concluido' THEN UPDATE public.pos_sales SET expedition_stage=p_target,expedition_finished_at=coalesce(p_finished_at,now()) WHERE id=ANY(ids);
ELSE UPDATE public.pos_sales SET expedition_stage=p_target WHERE id=ANY(ids); END IF;
RETURN jsonb_build_object('stage',p_target);
END; $function$;

-- Rastreio único: mesma função que já normalizava o código colado como link.
CREATE OR REPLACE FUNCTION public.pos_sales_normalize_tracking()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE r record; v_norm text; d record;
BEGIN
  IF NEW.tracking_code ~ '/' THEN
    SELECT * INTO r FROM public.parse_tracking_input(NEW.tracking_code);
    IF r.code IS NOT NULL AND r.code <> NEW.tracking_code THEN
      NEW.tracking_code := r.code;
      IF nullif(trim(coalesce(NEW.tracking_carrier,'')),'') IS NULL AND r.carrier IS NOT NULL THEN NEW.tracking_carrier := r.carrier; END IF;
      IF nullif(trim(coalesce(NEW.tracking_url,'')),'') IS NULL AND r.url IS NOT NULL THEN NEW.tracking_url := r.url; END IF;
    END IF;
  END IF;
  NEW.tracking_code := nullif(btrim(NEW.tracking_code), '');
  IF NEW.tracking_code IS NULL THEN RETURN NEW; END IF;
  -- Correios é sempre maiúsculo; outros códigos ficam como a transportadora escreve e só a comparação ignora caixa.
  IF upper(NEW.tracking_code) ~ '^[A-Z]{2}[0-9]{9}BR$' THEN NEW.tracking_code := upper(NEW.tracking_code); END IF;
  v_norm := upper(NEW.tracking_code);
  IF TG_OP = 'UPDATE' AND upper(btrim(coalesce(OLD.tracking_code,''))) = v_norm THEN RETURN NEW; END IF;
  IF NEW.status = 'cancelled' OR NEW.status_cancelamento::text = 'cancelado' THEN RETURN NEW; END IF;
  SELECT s.id, s.customer_name, s.created_at INTO d FROM public.pos_sales s
   WHERE s.tracking_code IS NOT NULL AND upper(btrim(s.tracking_code)) = v_norm AND s.id <> NEW.id
     AND s.status <> 'cancelled' AND s.status_cancelamento::text <> 'cancelado'
     AND (NEW.expedition_group_id IS NULL OR s.expedition_group_id IS DISTINCT FROM NEW.expedition_group_id)
   ORDER BY s.created_at DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Este código de rastreio já está no pedido % de % (%). Confira a etiqueta: cada envio tem o seu código.', upper(left(d.id::text,8)), coalesce(nullif(btrim(d.customer_name),''),'cliente sem nome'), to_char(d.created_at AT TIME ZONE 'America/Sao_Paulo','DD/MM')
      USING ERRCODE = 'P0001', HINT = 'tracking_duplicate';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_pos_sales_normalize_tracking ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_normalize_tracking BEFORE INSERT OR UPDATE OF tracking_code ON public.pos_sales
  FOR EACH ROW WHEN (NEW.tracking_code IS NOT NULL) EXECUTE FUNCTION public.pos_sales_normalize_tracking();

-- Cancelada sai da Expedição (e volta para "novo" se for reativada). Com item já concluído fica onde está, para conferência.
CREATE OR REPLACE FUNCTION public.pos_sales_cancel_leaves_expedition()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_cancel boolean := NEW.status = 'cancelled' OR NEW.status_cancelamento::text = 'cancelado';
BEGIN
  IF v_cancel AND NEW.expedition_stage IN ('novo','preparacao','separacao','aguardando','conferencia') THEN
    IF NOT EXISTS (SELECT 1 FROM public.pos_sale_items i WHERE i.sale_id = NEW.id AND coalesce(i.expedition_completed_qty,0) > 0) THEN
      NEW.expedition_stage := 'cancelado'; NEW.expedition_waiting_products := false;
    END IF;
  ELSIF NOT v_cancel AND NEW.expedition_stage = 'cancelado' AND NEW.sale_type IN ('live','online') THEN
    NEW.expedition_stage := 'novo';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_pos_sales_cancel_leaves_expedition ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_cancel_leaves_expedition BEFORE UPDATE OF status, status_cancelamento ON public.pos_sales
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.status_cancelamento IS DISTINCT FROM NEW.status_cancelamento)
  EXECUTE FUNCTION public.pos_sales_cancel_leaves_expedition();

-- Venda criada em dobro: chave por tentativa (tela nova) + trava dos mesmos dados em poucos segundos (qualquer tela).
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS creation_key text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_sales_creation_key ON public.pos_sales (creation_key) WHERE creation_key IS NOT NULL;
CREATE OR REPLACE FUNCTION public.pos_sales_duplicate_guard()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_suf text := right(regexp_replace(coalesce(NEW.customer_phone,''),'\D','','g'),8); d record;
BEGIN
  IF length(v_suf) < 8 THEN RETURN NEW; END IF;
  -- Dois cliques no mesmo instante esperam um pelo outro e o segundo enxerga a primeira venda.
  PERFORM pg_advisory_xact_lock(hashtextextended('pos_sale_dup:' || coalesce(NEW.store_id::text,'') || ':' || v_suf, 0));
  SELECT s.id, s.created_at INTO d FROM public.pos_sales s
   WHERE s.phone_suffix8 = v_suf AND s.created_at > now() - interval '20 seconds'
     AND s.store_id IS NOT DISTINCT FROM NEW.store_id AND s.sale_type IS NOT DISTINCT FROM NEW.sale_type
     AND s.total IS NOT DISTINCT FROM NEW.total AND s.status <> 'cancelled'
     AND s.source_order_id IS NULL AND s.external_source IS NULL
     AND coalesce(s.payment_details->>'link_origin','') = coalesce(NEW.payment_details->>'link_origin','')
   ORDER BY s.created_at DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Esta venda acabou de ser criada (pedido %). Confira antes de criar de novo.', upper(left(d.id::text,8)) USING ERRCODE = 'P0001', HINT = 'sale_duplicate';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS trg_pos_sales_duplicate_guard ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_duplicate_guard BEFORE INSERT ON public.pos_sales
  FOR EACH ROW WHEN (NEW.source_order_id IS NULL AND NEW.external_source IS NULL AND NEW.customer_phone IS NOT NULL
    AND coalesce(NEW.payment_details->>'exchange_replacement','') <> 'true' AND coalesce(NEW.payment_details->>'link_origin','') <> 'troca')
  EXECUTE FUNCTION public.pos_sales_duplicate_guard();
