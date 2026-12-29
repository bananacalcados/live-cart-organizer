-- Faturamento da vendedora: troca aberta não tira a venda da meta, cancelar a troca devolve a venda,
-- e toda mudança no que conta para a meta fica registrada em pos_sale_revenue_log.

-- 1) Trava: abrir TROCA nunca marca a venda original como cancelada (abas antigas incluídas).
--    Silenciosa de propósito: a abertura da troca continua funcionando; cancelamento real
--    (status = 'cancelled'), estorno e devolução não passam por aqui.
CREATE OR REPLACE FUNCTION public.pos_sales_troca_keeps_revenue()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
BEGIN
  NEW.status_cancelamento := OLD.status_cancelamento;
  NEW.motivo_cancelamento := OLD.motivo_cancelamento;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.pos_sales_troca_keeps_revenue() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_sales_troca_keeps_revenue() TO service_role;

-- O nome começa com "ab_" para rodar antes de trg_pos_sales_cancel_leaves_expedition e
-- trg_pos_sales_exchange_lock_upd: assim a venda também não sai da Expedição.
DROP TRIGGER IF EXISTS ab_pos_sales_troca_keeps_revenue ON public.pos_sales;
CREATE TRIGGER ab_pos_sales_troca_keeps_revenue
BEFORE UPDATE OF status_cancelamento ON public.pos_sales
FOR EACH ROW
WHEN (NEW.status_cancelamento = 'cancelado'
  AND OLD.status_cancelamento IS DISTINCT FROM NEW.status_cancelamento
  AND NEW.motivo_cancelamento = 'troca'
  AND NEW.status <> 'cancelled')
EXECUTE FUNCTION public.pos_sales_troca_keeps_revenue();

-- 2) Histórico do faturamento.
CREATE TABLE public.pos_sale_revenue_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL,
  store_id uuid,
  old_seller_id uuid,
  new_seller_id uuid,
  customer_name text,
  value_before numeric NOT NULL DEFAULT 0,
  value_after numeric NOT NULL DEFAULT 0,
  difference numeric NOT NULL DEFAULT 0,
  changed_fields text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pos_sale_revenue_log_store_changed_idx ON public.pos_sale_revenue_log (store_id, changed_at DESC);
CREATE INDEX pos_sale_revenue_log_sale_idx ON public.pos_sale_revenue_log (sale_id);
REVOKE ALL ON public.pos_sale_revenue_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pos_sale_revenue_log TO authenticated;
GRANT ALL ON public.pos_sale_revenue_log TO service_role;
ALTER TABLE public.pos_sale_revenue_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe lê o histórico do faturamento" ON public.pos_sale_revenue_log
FOR SELECT TO authenticated
USING (
  (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
  OR (SELECT public.has_role((SELECT auth.uid()), 'manager'::public.app_role))
  OR (SELECT public.has_module_access((SELECT auth.uid()), 'pos'))
  OR (SELECT public.has_module_access((SELECT auth.uid()), 'management'))
);

-- Valor que a venda soma no faturamento (sem frete, mesma conta de saleNet); NULL = não conta.
CREATE OR REPLACE FUNCTION public._pos_sale_revenue_value(s public.pos_sales)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $fn$
  SELECT CASE
    WHEN s.status IN ('completed','pending_sync','paid')
     AND s.status_cancelamento::text <> 'cancelado'
     AND s.revenue_attribution::text <> 'site_pickup_only'
    THEN greatest(0, coalesce(s.total, 0) - CASE
      WHEN coalesce(nullif(s.payment_details->>'shipping_amount','')::numeric, 0) > 0
       AND abs(coalesce(s.total,0) - (coalesce(s.subtotal,0) - coalesce(s.discount,0) + (s.payment_details->>'shipping_amount')::numeric)) <= 0.02
        THEN (s.payment_details->>'shipping_amount')::numeric
      WHEN coalesce(s.shipping_cost, 0) > 0
       AND abs(coalesce(s.total,0) - (coalesce(s.subtotal,0) - coalesce(s.discount,0) + s.shipping_cost)) <= 0.02
        THEN s.shipping_cost
      ELSE 0 END)
  END
$fn$;
REVOKE ALL ON FUNCTION public._pos_sale_revenue_value(public.pos_sales) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._pos_sale_revenue_value(public.pos_sales) TO service_role;

CREATE OR REPLACE FUNCTION public.pos_sale_revenue_log_trg()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  v_old numeric; v_new numeric; v_fields text[] := '{}'; v_reason text; v_parts text[] := '{}';
  v_from text; v_to text;
BEGIN
  -- O registro nunca pode impedir a venda: qualquer falha vira só um aviso.
  BEGIN
    v_old := public._pos_sale_revenue_value(OLD);
    IF TG_OP = 'DELETE' THEN
      IF v_old IS NOT NULL THEN
        INSERT INTO public.pos_sale_revenue_log(sale_id, store_id, old_seller_id, new_seller_id, customer_name,
          value_before, value_after, difference, changed_fields, reason, changed_by)
        VALUES (OLD.id, OLD.store_id, OLD.seller_id, NULL, OLD.customer_name, v_old, 0, -v_old,
          ARRAY['excluida'], 'Venda apagada', auth.uid());
      END IF;
      RETURN OLD;
    END IF;

    v_new := public._pos_sale_revenue_value(NEW);
    IF v_old IS NULL AND v_new IS NULL THEN RETURN NEW; END IF;
    -- Pagamento normal de venda nova (pendente -> pago) não é mudança de faturamento.
    IF v_old IS NULL AND OLD.status IS DISTINCT FROM NEW.status
       AND OLD.status NOT IN ('completed','pending_sync','paid','cancelled') THEN RETURN NEW; END IF;
    IF v_old IS NOT NULL AND v_new IS NOT NULL AND v_old = v_new
       AND OLD.seller_id IS NOT DISTINCT FROM NEW.seller_id THEN RETURN NEW; END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN v_fields := array_append(v_fields, 'status'); END IF;
    IF OLD.status_cancelamento IS DISTINCT FROM NEW.status_cancelamento THEN v_fields := array_append(v_fields, 'status_cancelamento'); END IF;
    IF OLD.total IS DISTINCT FROM NEW.total THEN v_fields := array_append(v_fields, 'total'); END IF;
    IF OLD.seller_id IS DISTINCT FROM NEW.seller_id THEN v_fields := array_append(v_fields, 'seller_id'); END IF;
    IF OLD.revenue_attribution IS DISTINCT FROM NEW.revenue_attribution THEN v_fields := array_append(v_fields, 'revenue_attribution'); END IF;

    IF v_new IS NULL THEN
      v_reason := CASE
        WHEN NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status THEN
          CASE NEW.motivo_cancelamento::text WHEN 'devolucao' THEN 'Devolução concluída: venda cancelada'
            WHEN 'troca' THEN 'Venda cancelada por troca' ELSE 'Venda cancelada' END
        WHEN NEW.status_cancelamento::text = 'cancelado' AND OLD.status_cancelamento IS DISTINCT FROM NEW.status_cancelamento THEN
          CASE NEW.motivo_cancelamento::text WHEN 'devolucao' THEN 'Devolução: venda saiu do faturamento'
            WHEN 'troca' THEN 'Troca: venda saiu do faturamento' ELSE 'Venda marcada como cancelada' END
        WHEN NEW.revenue_attribution::text = 'site_pickup_only' AND OLD.revenue_attribution IS DISTINCT FROM NEW.revenue_attribution THEN
          'Venda passou a contar só como retirada do site'
        ELSE 'Venda deixou de estar paga' END;
    ELSIF v_old IS NULL THEN
      v_reason := 'Venda voltou a contar no faturamento';
    ELSE
      IF v_old <> v_new THEN
        v_parts := array_append(v_parts, 'Valor da venda mudou de R$ ' || replace(to_char(v_old, 'FM999999990.00'), '.', ',')
          || ' para R$ ' || replace(to_char(v_new, 'FM999999990.00'), '.', ','));
      END IF;
      IF OLD.seller_id IS DISTINCT FROM NEW.seller_id THEN
        SELECT name INTO v_from FROM public.pos_sellers WHERE id = OLD.seller_id;
        SELECT name INTO v_to FROM public.pos_sellers WHERE id = NEW.seller_id;
        v_parts := array_append(v_parts, 'Vendedora trocada: ' || coalesce(v_from, 'sem vendedora') || ' → ' || coalesce(v_to, 'sem vendedora'));
      END IF;
      v_reason := array_to_string(v_parts, ' · ');
    END IF;

    INSERT INTO public.pos_sale_revenue_log(sale_id, store_id, old_seller_id, new_seller_id, customer_name,
      value_before, value_after, difference, changed_fields, reason, changed_by)
    VALUES (NEW.id, NEW.store_id, OLD.seller_id, NEW.seller_id, NEW.customer_name,
      coalesce(v_old, 0), coalesce(v_new, 0), coalesce(v_new, 0) - coalesce(v_old, 0), v_fields, v_reason, auth.uid());
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pos_sale_revenue_log: registro não gravado para a venda % (%)', coalesce(NEW.id, OLD.id), SQLERRM;
  END;
  RETURN coalesce(NEW, OLD);
END $fn$;
REVOKE ALL ON FUNCTION public.pos_sale_revenue_log_trg() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_sale_revenue_log_trg() TO service_role;

DROP TRIGGER IF EXISTS trg_pos_sales_revenue_log_upd ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_revenue_log_upd
AFTER UPDATE ON public.pos_sales
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status
   OR OLD.status_cancelamento IS DISTINCT FROM NEW.status_cancelamento
   OR OLD.total IS DISTINCT FROM NEW.total
   OR OLD.seller_id IS DISTINCT FROM NEW.seller_id
   OR OLD.revenue_attribution IS DISTINCT FROM NEW.revenue_attribution)
EXECUTE FUNCTION public.pos_sale_revenue_log_trg();

DROP TRIGGER IF EXISTS trg_pos_sales_revenue_log_del ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_revenue_log_del
AFTER DELETE ON public.pos_sales
FOR EACH ROW EXECUTE FUNCTION public.pos_sale_revenue_log_trg();

-- 3) Cancelar a troca/devolução devolve a venda original ao faturamento quando nada mais a segura.
CREATE OR REPLACE FUNCTION public.exchange_cancel(p_troca_id uuid, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); t record; d_id uuid; d_status text;
BEGIN
  IF NOT public._exchange_desk_staff(v_uid) THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF length(trim(COALESCE(p_motivo,''))) < 3 THEN RAISE EXCEPTION 'Informe o motivo do cancelamento'; END IF;
  SELECT * INTO t FROM public.trocas_devolucoes WHERE id = p_troca_id FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'Troca não encontrada'; END IF;
  IF t.status::text IN ('concluida','cancelada') THEN RAISE EXCEPTION 'Essa troca já foi encerrada'; END IF;
  IF t.status::text = 'aguardando_envio' THEN RAISE EXCEPTION 'Troca já finalizada no PDV; não pode ser cancelada aqui'; END IF;
  IF t.voucher_id IS NOT NULL OR t.gateway_refund_id IS NOT NULL THEN RAISE EXCEPTION 'Troca com voucher/estorno gerado não pode ser cancelada'; END IF;
  IF t.diferenca_venda_id IS NOT NULL THEN
    SELECT id, status INTO d_id, d_status FROM public.pos_sales WHERE id = t.diferenca_venda_id FOR UPDATE;
    IF d_id IS NOT NULL AND d_status NOT IN ('online_pending','pending','payment_failed','cancelled') THEN
      RAISE EXCEPTION 'A diferença já foi paga; essa troca não pode ser cancelada aqui';
    END IF;
  END IF;
  IF t.pedido_novo_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.pos_sales WHERE id = t.pedido_novo_id AND (shipped_at IS NOT NULL OR expedition_stage = 'concluido')) THEN
    RAISE EXCEPTION 'O produto da troca já foi enviado';
  END IF;

  UPDATE public.trocas_devolucoes SET status = 'cancelada', cancelada_em = now(), cancelada_por = v_uid,
    motivo_cancelamento_troca = trim(p_motivo), updated_at = now() WHERE id = t.id;
  IF d_id IS NOT NULL AND d_status <> 'cancelled' THEN
    UPDATE public.pos_sales SET status = 'cancelled', notes = COALESCE(notes,'') || ' · troca cancelada' WHERE id = d_id;
  END IF;
  IF t.pedido_novo_id IS NOT NULL THEN
    UPDATE public.pos_sales SET status = 'cancelled', expedition_deleted_at = now(), expedition_deleted_by = v_uid,
      notes = COALESCE(notes,'') || ' · troca cancelada: ' || trim(p_motivo)
     WHERE id = t.pedido_novo_id AND status <> 'cancelled';
  END IF;
  -- libera a reserva do produto de reposição, exista ou não pedido novo na expedição
  UPDATE public.trocas_devolucoes_itens SET estado_estoque = NULL, updated_at = now()
   WHERE troca_devolucao_id = t.id AND direcao = 'reposicao' AND estado_estoque::text = 'reservado';
  -- A venda original volta a contar no faturamento quando só esta troca/devolução a tinha tirado:
  -- não é cancelamento real, não tem estorno em andamento/feito e nenhuma outra troca/devolução a segura.
  IF t.pedido_original_id IS NOT NULL THEN
    UPDATE public.pos_sales s SET status_cancelamento = 'ativo', motivo_cancelamento = NULL
     WHERE s.id = t.pedido_original_id
       AND s.status_cancelamento::text = 'cancelado'
       AND s.status <> 'cancelled'
       AND s.motivo_cancelamento IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.gateway_refunds g
            WHERE g.status NOT IN ('recusado','falhou')
              AND ((g.source = 'pos_sale' AND g.source_id = s.id)
                OR (g.source = 'order' AND g.source_id = s.source_order_id)))
       AND NOT EXISTS (SELECT 1 FROM public.trocas_devolucoes o
            WHERE o.pedido_original_id = s.id AND o.id <> t.id
              AND (o.status::text NOT IN ('concluida','cancelada')
                OR (o.tipo::text = 'devolucao' AND o.status::text = 'concluida')));
  END IF;
END $function$;
