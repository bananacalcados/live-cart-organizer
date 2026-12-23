-- Expedição: aviso de outros pedidos abertos da mesma cliente ao concluir e unificação automática ao entrar na Preparação.
ALTER TABLE public.pos_expedition_events DROP CONSTRAINT IF EXISTS pos_expedition_events_kind_check;
ALTER TABLE public.pos_expedition_events ADD CONSTRAINT pos_expedition_events_kind_check
  CHECK (kind = ANY (ARRAY['partial_shipment'::text, 'reopen'::text, 'shipping_note'::text, 'separate_shipment'::text, 'auto_unified'::text, 'unify_undone'::text]));

-- Mesmo destino: retirada na mesma loja, ou CEP + número + logradouro iguais. Sem CEP válido não há chave (nunca une sozinho).
CREATE OR REPLACE FUNCTION public._exp_ship_key(p_pickup boolean, p_store uuid, p_address jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE
    WHEN coalesce(p_pickup, false) THEN 'retirada|' || coalesce(p_store::text, '')
    WHEN length(regexp_replace(coalesce(p_address->>'cep', ''), '\D', '', 'g')) = 8
      AND regexp_replace(coalesce(p_address->>'cep', ''), '\D', '', 'g') <> '00000000'
    THEN regexp_replace(p_address->>'cep', '\D', '', 'g')
      || '|' || lower(btrim(coalesce(p_address->>'number', '')))
      || '|' || lower(btrim(regexp_replace(coalesce(nullif(btrim(p_address->>'street'), ''), p_address->>'address', ''), '\s+', ' ', 'g')))
    ELSE NULL END
$$;
REVOKE ALL ON FUNCTION public._exp_ship_key(boolean, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._exp_ship_key(boolean, uuid, jsonb) TO authenticated, service_role;

-- Vendas abertas da mesma cliente (cadastro, telefone ou CPF) das vendas informadas. Cada chave usa o seu índice.
CREATE OR REPLACE FUNCTION public._exp_same_customer_open(p_sale_ids uuid[])
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE
  v_customers uuid[]; v_phones text[]; v_cpfs text[];
  v_open CONSTANT text[] := ARRAY['novo','preparacao','separacao','aguardando','conferencia'];
BEGIN
  SELECT array_agg(DISTINCT s.customer_id) FILTER (WHERE s.customer_id IS NOT NULL),
         array_agg(DISTINCT k.phone) FILTER (WHERE length(k.phone) = 8 AND k.phone !~ '^(\d)\1{7}$'),
         array_agg(DISTINCT k.cpf) FILTER (WHERE length(k.cpf) = 11 AND k.cpf !~ '^(\d)\1{10}$')
    INTO v_customers, v_phones, v_cpfs
  FROM public.pos_sales s
  CROSS JOIN LATERAL (SELECT right(regexp_replace(coalesce(s.customer_phone, ''), '\D', '', 'g'), 8) AS phone,
                             regexp_replace(coalesce(s.customer_cpf, ''), '\D', '', 'g') AS cpf) k
  WHERE s.id = ANY(p_sale_ids);

  RETURN QUERY
  SELECT x.id FROM (
    SELECT s.id FROM public.pos_sales s
     WHERE v_customers IS NOT NULL AND s.customer_id = ANY(v_customers) AND s.expedition_stage = ANY(v_open)
    UNION
    SELECT s.id FROM public.pos_sales s
     WHERE v_phones IS NOT NULL AND right(regexp_replace(s.customer_phone, '\D', '', 'g'), 8) = ANY(v_phones)
       AND s.status_cancelamento = 'ativo' AND s.expedition_stage = ANY(v_open)
    UNION
    SELECT s.id FROM public.pos_sales s
     WHERE v_cpfs IS NOT NULL AND s.customer_cpf IS NOT NULL AND regexp_replace(s.customer_cpf, '\D', '', 'g') = ANY(v_cpfs)
       AND s.expedition_stage = ANY(v_open)
  ) x
  JOIN public.pos_sales s ON s.id = x.id
  WHERE s.status IS DISTINCT FROM 'cancelled' AND s.status_cancelamento = 'ativo' AND s.expedition_deleted_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public._exp_same_customer_open(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._exp_same_customer_open(uuid[]) TO authenticated, service_role;

-- Ao concluir: outros pedidos abertos da mesma cliente que ficaram fora deste envio.
CREATE OR REPLACE FUNCTION public.expedition_customer_open_orders(p_sale_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE v_out jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF coalesce(array_length(p_sale_ids, 1), 0) = 0 THEN RETURN '[]'::jsonb; END IF;
  IF array_length(p_sale_ids, 1) > 50 THEN RAISE EXCEPTION 'Muitos pedidos de uma vez'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at), '[]'::jsonb) INTO v_out FROM (
    SELECT s.id, s.created_at, s.expedition_stage AS stage, s.customer_name, s.total,
           (SELECT coalesce(sum(greatest(coalesce(i.quantity, 0) - coalesce(i.expedition_completed_qty, 0), 0)), 0)
              FROM public.pos_sale_items i WHERE i.sale_id = s.id) AS pairs,
           coalesce(public._exp_ship_key(s.is_store_pickup, coalesce(s.pickup_store_id, s.store_id), s.shipping_address) IN (
             SELECT public._exp_ship_key(b.is_store_pickup, coalesce(b.pickup_store_id, b.store_id), b.shipping_address) FROM public.pos_sales b WHERE b.id = ANY(p_sale_ids)), false) AS same_address
    FROM public.pos_sales s
    WHERE s.id IN (SELECT public._exp_same_customer_open(p_sale_ids))
      AND s.id <> ALL(p_sale_ids)
      AND (s.expedition_group_id IS NULL OR s.expedition_group_id NOT IN (
        SELECT b.expedition_group_id FROM public.pos_sales b WHERE b.id = ANY(p_sale_ids) AND b.expedition_group_id IS NOT NULL))
    ORDER BY s.created_at
    LIMIT 20
  ) r;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.expedition_customer_open_orders(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_customer_open_orders(uuid[]) TO authenticated, service_role;

-- Ao entrar na Preparação: une num envio os pedidos da mesma cliente, mesma live e mesmo destino.
-- Só une pedidos que ainda estão na Preparação: unir com um pedido já separado ou conferido travaria a conclusão dele.
-- Nunca une endereço diferente, pedido de outra live, envio (o grupo inteiro) que já teve pacote despachado nem o que a equipe desfez.
CREATE OR REPLACE FUNCTION public.expedition_auto_unify(p_sale_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE
  b record; v_ids uuid[]; v_gid uuid; v_done uuid[] := '{}'; v_changed int := 0; v_groups int := 0; v_n int;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF coalesce(array_length(p_sale_ids, 1), 0) = 0 THEN RETURN jsonb_build_object('unified', 0, 'groups', 0); END IF;
  IF array_length(p_sale_ids, 1) > 200 THEN RAISE EXCEPTION 'Muitos pedidos de uma vez'; END IF;
  FOR b IN
    SELECT s.id, s.event_id, public._exp_ship_key(s.is_store_pickup, coalesce(s.pickup_store_id, s.store_id), s.shipping_address) AS ship_key
    FROM public.pos_sales s
    WHERE s.id = ANY(p_sale_ids) AND s.expedition_stage = 'preparacao' AND s.event_id IS NOT NULL
      AND s.status IS DISTINCT FROM 'cancelled' AND s.status_cancelamento = 'ativo' AND s.expedition_deleted_at IS NULL
    ORDER BY s.id
  LOOP
    CONTINUE WHEN b.id = ANY(v_done) OR b.ship_key IS NULL;
    SELECT array_agg(c.id ORDER BY c.id) INTO v_ids FROM (
      SELECT s.id FROM public.pos_sales s
      WHERE s.id IN (SELECT public._exp_same_customer_open(ARRAY[b.id]))
        AND s.expedition_stage = 'preparacao'
        AND s.event_id = b.event_id
        AND public._exp_ship_key(s.is_store_pickup, coalesce(s.pickup_store_id, s.store_id), s.shipping_address) = b.ship_key
        AND NOT EXISTS (SELECT 1 FROM public.pos_sale_packages p WHERE p.sale_id = s.id)
        AND (s.expedition_group_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.pos_sale_packages p JOIN public.pos_sales g ON g.id = p.sale_id
           WHERE g.expedition_group_id = s.expedition_group_id))
        AND NOT EXISTS (SELECT 1 FROM public.pos_expedition_events e WHERE e.sale_id = s.id AND e.kind = 'unify_undone')
      ORDER BY s.id
      FOR UPDATE OF s
    ) c;
    v_done := v_done || coalesce(v_ids, '{}'::uuid[]);
    CONTINUE WHEN coalesce(array_length(v_ids, 1), 0) < 2 OR NOT (b.id = ANY(v_ids));
    SELECT s.expedition_group_id INTO v_gid FROM public.pos_sales s
     WHERE s.id = ANY(v_ids) AND s.expedition_group_id IS NOT NULL ORDER BY s.expedition_group_id::text LIMIT 1;
    v_gid := coalesce(v_gid, gen_random_uuid());
    UPDATE public.pos_sales s SET expedition_group_id = v_gid
     WHERE s.id = ANY(v_ids) AND s.expedition_group_id IS DISTINCT FROM v_gid;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      v_changed := v_changed + v_n; v_groups := v_groups + 1;
      PERFORM public._expedition_log_event(b.id, 'auto_unified', jsonb_build_object('group_id', v_gid, 'sale_ids', to_jsonb(v_ids)));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('unified', v_changed, 'groups', v_groups);
END $$;
REVOKE ALL ON FUNCTION public.expedition_auto_unify(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_auto_unify(uuid[]) TO authenticated, service_role;

-- Desfazer a unificação fica registrado, para o sistema não unir de novo sozinho o que a equipe separou.
CREATE OR REPLACE FUNCTION public.expedition_undo_unify(p_sale_ids uuid[])
RETURNS integer LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE v_id uuid; v_n int := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Sem permissão'; END IF;
  IF coalesce(array_length(p_sale_ids, 1), 0) = 0 THEN RETURN 0; END IF;
  IF array_length(p_sale_ids, 1) > 50 THEN RAISE EXCEPTION 'Muitos pedidos de uma vez'; END IF;
  FOR v_id IN
    UPDATE public.pos_sales s SET expedition_group_id = NULL
     WHERE s.id = ANY(p_sale_ids) AND s.expedition_group_id IS NOT NULL RETURNING s.id
  LOOP
    v_n := v_n + 1;
    PERFORM public._expedition_log_event(v_id, 'unify_undone', '{}'::jsonb);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.expedition_undo_unify(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_undo_unify(uuid[]) TO authenticated, service_role;
