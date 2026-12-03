CREATE OR REPLACE FUNCTION public.exchange_desk_action(p_id uuid, p_action text, p_reason text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_assignee uuid DEFAULT NULL::uuid, p_code text DEFAULT NULL::text, p_troca_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE uid uuid := auth.uid(); e record; newst text; nm text; rs text := nullif(trim(coalesce(p_reason,'')),''); nt text := nullif(trim(coalesce(p_note,'')),'');
BEGIN
  IF NOT public._exchange_desk_staff(uid) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF length(coalesce(rs,'')) > 300 OR length(coalesce(nt,'')) > 1000 THEN RAISE EXCEPTION 'Texto muito longo'; END IF;
  SELECT * INTO e FROM exchange_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitação não encontrada'; END IF;
  IF e.intent_confirmation_required AND p_action IN ('approve','link_troca','set_reverse') THEN
    RAISE EXCEPTION 'Confirme com a cliente: troca ou devolução antes de avançar';
  END IF;
  IF e.request_type = 'troca' AND e.replacement_product_id IS NULL AND p_action = 'link_troca' THEN
    RAISE EXCEPTION 'Escolha e separe o produto novo antes de abrir o registro da troca';
  END IF;
  SELECT coalesce(raw_user_meta_data->>'full_name', raw_user_meta_data->>'name', email) INTO nm FROM auth.users WHERE id = uid;
  newst := e.status::text;
  IF p_action = 'confirm_intent' THEN
    IF NOT e.intent_confirmation_required THEN RAISE EXCEPTION 'Esta solicitação não está aguardando confirmação'; END IF;
    UPDATE exchange_requests SET intent_confirmation_required=false,intent_confirmation_note=coalesce(nt,'Troca ou devolução confirmada pela equipe com a cliente'),updated_at=now() WHERE id=p_id;
  ELSIF p_action = 'assign' THEN
    UPDATE exchange_requests SET assigned_to = coalesce(p_assignee, uid), assigned_at = now(), updated_at = now() WHERE id = p_id;
  ELSIF p_action = 'approve' THEN
    IF e.status <> 'escalado' THEN RAISE EXCEPTION 'Só dá para aprovar solicitação que está com o atendente'; END IF;
    IF rs IS NULL OR length(rs) < 3 THEN RAISE EXCEPTION 'Informe o motivo da aprovação'; END IF;
    newst := 'aprovado';
    UPDATE exchange_requests SET status = 'aprovado', requires_human_review = false, decided_by = uid, decided_at = now(), decision_reason = rs, reviewed_by = nm, reviewed_at = now(), updated_at = now() WHERE id = p_id;
  ELSIF p_action = 'deny' THEN
    IF e.status NOT IN ('escalado','solicitado') THEN RAISE EXCEPTION 'Esta solicitação não pode mais ser negada'; END IF;
    IF rs IS NULL OR length(rs) < 3 THEN RAISE EXCEPTION 'Informe o motivo da negativa'; END IF;
    newst := 'recusado';
    UPDATE exchange_requests SET status = 'recusado', requires_human_review = false, decided_by = uid, decided_at = now(), decision_reason = rs, reviewed_by = nm, reviewed_at = now(), replacement_reserved_quantity = 0, updated_at = now() WHERE id = p_id;
  ELSIF p_action = 'request_info' THEN
    IF e.status NOT IN ('escalado','solicitado') THEN RAISE EXCEPTION 'Esta solicitação já foi decidida'; END IF;
    UPDATE exchange_requests SET desk_info_requested_at = now(), updated_at = now() WHERE id = p_id;
  ELSIF p_action = 'offer_size' OR p_action = 'note' OR p_action = 'open_whatsapp' THEN
    NULL;
  ELSIF p_action = 'link_troca' THEN
    IF e.status NOT IN ('aprovado','aguardando_postagem','em_transito','recebido') THEN RAISE EXCEPTION 'Só solicitação aprovada vira registro de troca'; END IF;
    IF e.trocas_devolucoes_id IS NOT NULL THEN RAISE EXCEPTION 'Esta solicitação já tem registro de troca'; END IF;
    IF p_troca_id IS NULL OR NOT EXISTS (SELECT 1 FROM trocas_devolucoes WHERE id = p_troca_id AND pedido_original_id = e.sale_id) THEN RAISE EXCEPTION 'Registro de troca inválido'; END IF;
    UPDATE exchange_requests SET trocas_devolucoes_id = p_troca_id, updated_at = now() WHERE id = p_id;
  ELSIF p_action = 'set_reverse' THEN
    IF e.status <> 'aprovado' THEN RAISE EXCEPTION 'Reversa só para solicitação aprovada'; END IF;
    IF e.reverse_shipping_code IS NOT NULL THEN RAISE EXCEPTION 'Esta solicitação já tem reversa'; END IF;
    IF p_code IS NULL OR p_code !~ '^[A-Z0-9]{6,20}$' THEN RAISE EXCEPTION 'Código de postagem inválido'; END IF;
    newst := 'aguardando_postagem';
    UPDATE exchange_requests SET reverse_shipping_code = p_code, status = 'aguardando_postagem', updated_at = now() WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Ação inválida';
  END IF;
  INSERT INTO exchange_request_events (request_id, actor, actor_name, action, from_status, to_status, reason, note)
  VALUES (p_id, uid, nm, p_action, e.status::text, newst, rs, coalesce(nt, CASE WHEN p_action='set_reverse' THEN p_code END));
  RETURN jsonb_build_object('ok', true, 'status', newst);
END $function$;

CREATE OR REPLACE FUNCTION public.exchange_desk_choose_product(p_id uuid, p_product uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE uid uuid := auth.uid(); e record; p record; sstore uuid; qty numeric; need int; nm text; nt text := nullif(trim(coalesce(p_note,'')),'');
BEGIN
  IF NOT public._exchange_desk_staff(uid) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF length(coalesce(nt,'')) > 1000 THEN RAISE EXCEPTION 'Texto muito longo'; END IF;
  SELECT * INTO e FROM exchange_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitação não encontrada'; END IF;
  IF e.intent_confirmation_required THEN RAISE EXCEPTION 'Confirme com a cliente: troca ou devolução. Não separe produto novo antes disso.'; END IF;
  IF e.request_type <> 'troca' THEN RAISE EXCEPTION 'Só troca tem produto novo'; END IF;
  IF e.trocas_devolucoes_id IS NOT NULL THEN RAISE EXCEPTION 'O registro da troca já foi aberto; troque o produto por lá'; END IF;
  IF e.status NOT IN ('escalado','solicitado','aprovado','aguardando_postagem','em_transito','recebido') THEN RAISE EXCEPTION 'Esta troca não aceita mais escolher produto'; END IF;
  SELECT store_id INTO sstore FROM pos_sales WHERE id = e.sale_id;
  SELECT * INTO p FROM pos_products WHERE id = p_product FOR UPDATE;
  IF NOT FOUND OR p.store_id IS DISTINCT FROM sstore THEN RAISE EXCEPTION 'Produto não é da loja da venda'; END IF;
  need := coalesce(e.requested_quantity,1);
  SELECT coalesce(sum(replacement_reserved_quantity),0) INTO qty FROM exchange_requests WHERE replacement_product_id = p.id AND id <> e.id AND status NOT IN ('concluido','cancelado','recusado');
  IF p.stock - qty < need AND public.get_restock_mode(p.sku) = 'nao_oferecer' THEN RAISE EXCEPTION 'Este produto não tem estoque livre'; END IF;
  SELECT coalesce(raw_user_meta_data->>'full_name', raw_user_meta_data->>'name', email) INTO nm FROM auth.users WHERE id = uid;
  UPDATE exchange_requests SET replacement_product_id = p.id, new_sku = p.sku, new_variant_id = p.id::text, desired_size = p.size,
    replacement_reserved_quantity = need, product_chosen_by = uid, product_chosen_at = now(), updated_at = now() WHERE id = p_id;
  INSERT INTO exchange_request_events (request_id, actor, actor_name, action, from_status, to_status, reason, note)
  VALUES (p_id, uid, nm, 'choose_product', e.status::text, e.status::text, NULL, coalesce(nt, p.name || ' nº ' || coalesce(p.size,'único')));
  RETURN jsonb_build_object('ok', true);
END $function$;