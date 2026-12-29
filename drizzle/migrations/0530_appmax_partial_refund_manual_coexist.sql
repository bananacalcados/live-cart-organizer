-- AppMax partial refunds: manual and system rows may coexist on the same charge,
-- bounded by the captured amount. Other gateways keep one-manual-and-nothing-else.
DROP INDEX IF EXISTS public.gateway_refunds_manual_payment_unique;
CREATE UNIQUE INDEX gateway_refunds_manual_payment_unique ON public.gateway_refunds USING btree (payment_id)
  WHERE (status = 'concluido_manual'::text AND gateway <> 'appmax'::text);

CREATE OR REPLACE FUNCTION public.refund_manual_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.payment_id,0));
 IF NEW.status='concluido_manual' THEN
  IF NEW.manual_reference IS NULL OR length(btrim(NEW.manual_reference)) NOT BETWEEN 4 AND 80 OR NEW.manual_done_at IS NULL OR NEW.manual_done_at>now() OR NEW.manual_registered_by IS NULL THEN RAISE EXCEPTION 'Protocolo, data ou administrador inválido'; END IF;
  IF NEW.gateway='appmax' THEN
   IF EXISTS(SELECT 1 FROM public.gateway_refunds g WHERE g.payment_id=NEW.payment_id AND g.id<>NEW.id AND g.status IN ('aguardando_aprovacao','processando','verificar')) THEN RAISE EXCEPTION 'Existe estorno em andamento para este pagamento'; END IF;
  ELSIF EXISTS(SELECT 1 FROM public.gateway_refunds g WHERE g.payment_id=NEW.payment_id AND g.id<>NEW.id AND g.status IN ('aguardando_aprovacao','processando','verificar','concluido','concluido_manual')) THEN RAISE EXCEPTION 'Existe estorno em andamento ou concluído para este pagamento'; END IF;
 ELSIF NEW.gateway IS DISTINCT FROM 'appmax' AND NEW.status IN ('aguardando_aprovacao','processando','verificar','concluido') AND EXISTS(SELECT 1 FROM public.gateway_refunds g WHERE g.payment_id=NEW.payment_id AND g.id<>NEW.id AND g.status='concluido_manual') THEN RAISE EXCEPTION 'Pagamento já registrado como estornado manualmente'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.register_manual_refund(p_row jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_id uuid; v_pending public.gateway_refunds; v_payment text:=p_row->>'payment_id';
 v_appmax boolean:=(p_row->>'gateway')='appmax'; v_captured numeric:=(p_row->>'captured_amount')::numeric; v_done numeric;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(v_payment,0));
 IF v_appmax THEN
  IF EXISTS(SELECT 1 FROM public.gateway_refunds WHERE payment_id=v_payment AND status IN ('processando','verificar')) THEN RAISE EXCEPTION 'Existe estorno em andamento para este pagamento'; END IF;
  IF v_captured IS NULL OR v_captured<=0 THEN RAISE EXCEPTION 'Valor cobrado não informado'; END IF;
  SELECT COALESCE(sum(amount),0) INTO v_done FROM public.gateway_refunds WHERE payment_id=v_payment AND gateway='appmax' AND status IN ('concluido','concluido_manual');
  IF v_done+(p_row->>'amount')::numeric>v_captured+0.009 THEN RAISE EXCEPTION 'Valor excede o que ainda não foi estornado desta cobrança'; END IF;
 ELSIF EXISTS(SELECT 1 FROM public.gateway_refunds WHERE payment_id=v_payment AND status IN ('processando','verificar','concluido','concluido_manual')) THEN RAISE EXCEPTION 'Existe estorno em andamento ou concluído para este pagamento'; END IF;
 SELECT * INTO v_pending FROM public.gateway_refunds WHERE payment_id=v_payment AND status='aguardando_aprovacao' FOR UPDATE;
 IF v_pending.id IS NOT NULL THEN
  IF v_pending.gateway<>p_row->>'gateway' OR (p_row->>'amount')::numeric>v_pending.amount THEN RAISE EXCEPTION 'Solicitação pendente não confere ou valor excede o solicitado'; END IF;
  UPDATE public.gateway_refunds SET status='concluido_manual',amount=(p_row->>'amount')::numeric,refund_type=p_row->>'refund_type',reason=p_row->>'reason',reason_text=p_row->>'reason_text',manual_reference=p_row->>'manual_reference',manual_done_at=(p_row->>'manual_done_at')::timestamptz,manual_registered_by=(p_row->>'manual_registered_by')::uuid,approved_by=(p_row->>'manual_registered_by')::uuid,approved_at=now(),completed_at=(p_row->>'manual_done_at')::timestamptz,error_message=NULL,updated_at=now(),fiscal_override_by=(p_row->>'fiscal_override_by')::uuid,fiscal_override_reason=p_row->>'fiscal_override_reason',fiscal_override_at=(p_row->>'fiscal_override_at')::timestamptz WHERE id=v_pending.id RETURNING id INTO v_id;
 ELSE
  INSERT INTO public.gateway_refunds(gateway,source,source_id,payment_id,mp_account_id,amount,refund_type,reason,reason_text,status,idempotency_key,card_brand,card_last4,installments,requested_by,approved_by,approved_at,completed_at,manual_reference,manual_done_at,manual_registered_by,fiscal_override_by,fiscal_override_reason,fiscal_override_at)
  VALUES(p_row->>'gateway',p_row->>'source',(p_row->>'source_id')::uuid,v_payment,(p_row->>'mp_account_id')::uuid,(p_row->>'amount')::numeric,p_row->>'refund_type',p_row->>'reason',p_row->>'reason_text','concluido_manual',gen_random_uuid()::text,p_row->>'card_brand',p_row->>'card_last4',(p_row->>'installments')::int,(p_row->>'manual_registered_by')::uuid,(p_row->>'manual_registered_by')::uuid,now(),(p_row->>'manual_done_at')::timestamptz,p_row->>'manual_reference',(p_row->>'manual_done_at')::timestamptz,(p_row->>'manual_registered_by')::uuid,(p_row->>'fiscal_override_by')::uuid,p_row->>'fiscal_override_reason',(p_row->>'fiscal_override_at')::timestamptz) RETURNING id INTO v_id;
 END IF;
 RETURN v_id;
END $function$;