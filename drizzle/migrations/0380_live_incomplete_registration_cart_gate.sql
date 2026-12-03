CREATE TABLE public.live_registration_gate_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  created_by uuid,
  reason text NOT NULL DEFAULT 'Cliente concluindo o cadastro durante a live',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  consumed_at timestamptz,
  consumed_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL
);
GRANT SELECT ON public.live_registration_gate_overrides TO authenticated;
GRANT ALL ON public.live_registration_gate_overrides TO service_role;
ALTER TABLE public.live_registration_gate_overrides ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe consulta exceções de cadastro" ON public.live_registration_gate_overrides
  FOR SELECT TO authenticated USING (public.is_team_member(auth.uid()));
CREATE INDEX live_registration_gate_override_active_idx
  ON public.live_registration_gate_overrides (customer_id, event_id, order_id, created_by, expires_at DESC)
  WHERE consumed_at IS NULL;

CREATE OR REPLACE FUNCTION public.live_registration_gate(
  p_event_id uuid,
  p_customer_id uuid,
  p_order_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_past_count integer := 0;
  v_current_incomplete boolean := false;
  v_pending jsonb := '[]'::jsonb;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_module_access(auth.uid(), 'events')) THEN
    RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'order_id', x.id,
      'event_name', x.event_name,
      'created_at', x.created_at,
      'stage', x.stage,
      'reason', x.reason
    ) ORDER BY x.created_at DESC), '[]'::jsonb)
  INTO v_past_count, v_pending
  FROM (
    SELECT o.id, o.created_at, o.stage, coalesce(e.name, 'Live anterior') AS event_name,
      CASE WHEN r.order_id IS NULL THEN 'Cadastro não iniciado' ELSE 'Cadastro com dados faltando' END AS reason
    FROM public.orders o
    LEFT JOIN public.events e ON e.id = o.event_id
    LEFT JOIN public.customer_registrations r ON r.order_id = o.id
      AND nullif(btrim(r.full_name), '') IS NOT NULL
      AND nullif(btrim(r.cpf), '') IS NOT NULL
      AND nullif(btrim(r.email), '') IS NOT NULL
      AND nullif(btrim(r.whatsapp), '') IS NOT NULL
      AND nullif(btrim(r.cep), '') IS NOT NULL
      AND nullif(btrim(r.address), '') IS NOT NULL
      AND nullif(btrim(r.address_number), '') IS NOT NULL
      AND nullif(btrim(r.neighborhood), '') IS NOT NULL
      AND nullif(btrim(r.city), '') IS NOT NULL
      AND nullif(btrim(r.state), '') IS NOT NULL
    WHERE o.customer_id = p_customer_id
      AND o.event_id IS DISTINCT FROM p_event_id
      AND jsonb_typeof(o.products) = 'array'
      AND jsonb_array_length(o.products) > 0
      AND r.order_id IS NULL
    ORDER BY o.created_at DESC
    LIMIT 200
  ) x;

  IF p_order_id IS NOT NULL THEN
    SELECT NOT EXISTS (
      SELECT 1 FROM public.customer_registrations r
      WHERE r.order_id = o.id
        AND nullif(btrim(r.full_name), '') IS NOT NULL
        AND nullif(btrim(r.cpf), '') IS NOT NULL
        AND nullif(btrim(r.email), '') IS NOT NULL
        AND nullif(btrim(r.whatsapp), '') IS NOT NULL
        AND nullif(btrim(r.cep), '') IS NOT NULL
        AND nullif(btrim(r.address), '') IS NOT NULL
        AND nullif(btrim(r.address_number), '') IS NOT NULL
        AND nullif(btrim(r.neighborhood), '') IS NOT NULL
        AND nullif(btrim(r.city), '') IS NOT NULL
        AND nullif(btrim(r.state), '') IS NOT NULL
    ) INTO v_current_incomplete
    FROM public.orders o
    WHERE o.id = p_order_id AND o.customer_id = p_customer_id;
    v_current_incomplete := coalesce(v_current_incomplete, false);
  END IF;

  RETURN jsonb_build_object(
    'blocked', v_past_count > 0 OR v_current_incomplete,
    'past_count', v_past_count,
    'current_incomplete', v_current_incomplete,
    'pending_orders', v_pending
  );
END;
$$;
REVOKE ALL ON FUNCTION public.live_registration_gate(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_registration_gate(uuid, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.live_registration_gate_override(
  p_event_id uuid,
  p_customer_id uuid,
  p_order_id uuid DEFAULT NULL,
  p_reason text DEFAULT 'Cliente concluindo o cadastro durante a live'
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gate jsonb;
  v_id uuid;
  v_expires timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_module_access(auth.uid(), 'events') THEN
    RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501';
  END IF;
  v_gate := public.live_registration_gate(p_event_id, p_customer_id, p_order_id);
  IF NOT coalesce((v_gate->>'blocked')::boolean, false) THEN
    RETURN jsonb_build_object('ok', true, 'needed', false);
  END IF;
  INSERT INTO public.live_registration_gate_overrides (event_id, customer_id, order_id, created_by, reason)
  VALUES (p_event_id, p_customer_id, p_order_id, auth.uid(), left(coalesce(nullif(btrim(p_reason), ''), 'Cliente concluindo o cadastro durante a live'), 300))
  RETURNING id, expires_at INTO v_id, v_expires;
  RETURN jsonb_build_object('ok', true, 'needed', true, 'override_id', v_id, 'expires_at', v_expires);
END;
$$;
REVOKE ALL ON FUNCTION public.live_registration_gate_override(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_registration_gate_override(uuid, uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.live_order_product_quantity(p_products jsonb)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(sum(
    CASE WHEN coalesce(item.value->>'quantity', '') ~ '^[0-9]+([.][0-9]+)?$'
      THEN (item.value->>'quantity')::numeric ELSE 1 END
  ), 0)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_products) = 'array' THEN p_products ELSE '[]'::jsonb END) AS item(value);
$$;
REVOKE ALL ON FUNCTION public.live_order_product_quantity(jsonb) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.live_registration_cart_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gate jsonb;
  v_override_id uuid;
BEGIN
  IF NEW.event_id IS NULL OR NEW.customer_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF public.live_order_product_quantity(NEW.products) <= 0 THEN RETURN NEW; END IF;
  ELSIF OLD.products IS NOT DISTINCT FROM NEW.products
    OR public.live_order_product_quantity(NEW.products) <= public.live_order_product_quantity(OLD.products) THEN
    RETURN NEW;
  END IF;

  v_gate := public.live_registration_gate(NEW.event_id, NEW.customer_id, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE NEW.id END);
  IF NOT coalesce((v_gate->>'blocked')::boolean, false) THEN RETURN NEW; END IF;

  SELECT o.id INTO v_override_id
  FROM public.live_registration_gate_overrides o
  WHERE o.event_id = NEW.event_id AND o.customer_id = NEW.customer_id
    AND o.order_id IS NOT DISTINCT FROM (CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE NEW.id END)
    AND o.created_by = auth.uid() AND o.consumed_at IS NULL AND o.expires_at > now()
  ORDER BY o.created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF v_override_id IS NOT NULL THEN
    UPDATE public.live_registration_gate_overrides
    SET consumed_at = now(), consumed_order_id = NEW.id
    WHERE id = v_override_id AND consumed_at IS NULL;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'CADASTRO_PENDENTE: esta cliente tem cadastro incompleto. Complete o cadastro ou use Liberar mesmo assim.'
    USING ERRCODE = 'P0001', DETAIL = v_gate::text;
END;
$$;
REVOKE ALL ON FUNCTION public.live_registration_cart_guard() FROM PUBLIC, anon;
CREATE TRIGGER trg_live_registration_cart_insert
  BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.live_registration_cart_guard();
CREATE TRIGGER trg_live_registration_cart_add
  BEFORE UPDATE OF products ON public.orders FOR EACH ROW
  WHEN (OLD.products IS DISTINCT FROM NEW.products)
  EXECUTE FUNCTION public.live_registration_cart_guard();

CREATE OR REPLACE FUNCTION public.get_ig_handle_summaries(_event_id uuid, _handles text[])
RETURNS TABLE (
  handle text,
  customer_id uuid,
  whatsapp text,
  open_other integer,
  unconfirmed_other integer,
  paid_other integer,
  cancelled_other integer,
  paid_other_events text[],
  cancelled_other_events text[],
  purchases jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND (auth.uid() IS NULL OR NOT public.has_module_access(auth.uid(), 'events')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(_handles, 1), 0) > 600 THEN
    RAISE EXCEPTION 'too_many_handles' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH req AS (
    SELECT DISTINCT public.ig_handle_norm(h) AS handle
    FROM unnest(coalesce(_handles, '{}'::text[])) AS h
    WHERE public.ig_handle_norm(h) IS NOT NULL
  ),
  resolved AS MATERIALIZED (
    SELECT r.customer_id, r.handle
    FROM public.resolve_ig_handles((SELECT array_agg(req.handle) FROM req)) AS r
  ),
  customer_base AS (
    SELECT req.handle, r.customer_id,
      coalesce(nullif(btrim(c.whatsapp), ''), nullif(btrim(reg.whatsapp), '')) AS whatsapp
    FROM req
    LEFT JOIN resolved r ON r.handle = req.handle
    LEFT JOIN public.customers c ON c.id = r.customer_id
    LEFT JOIN LATERAL (
      SELECT cr.whatsapp FROM public.customer_registrations cr
      WHERE cr.customer_id = r.customer_id
        AND nullif(btrim(c.whatsapp), '') IS NULL
        AND nullif(btrim(cr.whatsapp), '') IS NOT NULL
      ORDER BY cr.created_at DESC LIMIT 1
    ) reg ON true
  ),
  relevant_orders AS MATERIALIZED (
    SELECT o.id, o.customer_id, o.event_id, o.products, o.stage,
      o.is_paid, o.paid_externally, o.paid_at, o.created_at
    FROM public.orders o
    JOIN resolved r ON r.customer_id = o.customer_id
  ),
  classified_orders AS (
    SELECT o.*,
      (o.stage <> 'cancelled' AND (
        coalesce(o.is_paid, false) OR coalesce(o.paid_externally, false)
        OR o.stage IN ('paid', 'awaiting_shipping', 'awaiting_mototaxi', 'awaiting_pickup', 'shipped', 'completed')
      )) AS paid
    FROM relevant_orders o
  ),
  other_status AS (
    SELECT o.customer_id,
      count(*) FILTER (
        WHERE NOT o.paid AND o.stage IN (
          'new', 'contacted', 'no_response', 'awaiting_confirmation',
          'incomplete_order', 'awaiting_payment', 'endereco', 'confirmar_endereco',
          'dados_pessoais', 'forma_pagamento', 'aguardando_pix', 'aguardando_cartao', 'aguardando_boleto'
        )
      )::integer AS open_other,
      count(*) FILTER (
        WHERE jsonb_typeof(o.products) = 'array' AND jsonb_array_length(o.products) > 0
          AND NOT EXISTS (
            SELECT 1 FROM public.customer_registrations r
            WHERE r.order_id = o.id
              AND nullif(btrim(r.full_name), '') IS NOT NULL
              AND nullif(btrim(r.cpf), '') IS NOT NULL
              AND nullif(btrim(r.email), '') IS NOT NULL
              AND nullif(btrim(r.whatsapp), '') IS NOT NULL
              AND nullif(btrim(r.cep), '') IS NOT NULL
              AND nullif(btrim(r.address), '') IS NOT NULL
              AND nullif(btrim(r.address_number), '') IS NOT NULL
              AND nullif(btrim(r.neighborhood), '') IS NOT NULL
              AND nullif(btrim(r.city), '') IS NOT NULL
              AND nullif(btrim(r.state), '') IS NOT NULL
          )
      )::integer AS unconfirmed_other,
      count(*) FILTER (WHERE o.paid)::integer AS paid_other,
      count(*) FILTER (WHERE o.stage = 'cancelled')::integer AS cancelled_other,
      coalesce(array_agg(DISTINCT coalesce(e.name, 'Evento anterior')) FILTER (WHERE o.paid), '{}'::text[]) AS paid_other_events,
      coalesce(array_agg(DISTINCT coalesce(e.name, 'Evento anterior')) FILTER (WHERE o.stage = 'cancelled'), '{}'::text[]) AS cancelled_other_events
    FROM classified_orders o
    LEFT JOIN public.events e ON e.id = o.event_id
    WHERE o.event_id IS DISTINCT FROM _event_id
    GROUP BY o.customer_id
  ),
  paid_orders AS (
    SELECT o.id AS order_id, o.customer_id, coalesce(o.paid_at, o.created_at) AS purchase_at,
      coalesce(e.name, 'Evento anterior') AS event_name, o.products
    FROM classified_orders o
    LEFT JOIN public.events e ON e.id = o.event_id
    WHERE o.paid
  ),
  purchase_rows AS (
    SELECT p.order_id, p.customer_id, p.purchase_at, p.event_name, coalesce(items.items, '[]'::jsonb) AS items
    FROM paid_orders p
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'title', left(coalesce(nullif(btrim(item.value->>'title'), ''), nullif(btrim(item.value->>'name'), ''), 'Produto'), 160),
        'variant', left(coalesce(item.value->>'variant', ''), 80),
        'quantity', greatest(coalesce(nullif(item.value->>'quantity', '')::numeric, 1), 0)
      ) ORDER BY item.ord) AS items
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.products) = 'array' THEN p.products ELSE '[]'::jsonb END) WITH ORDINALITY AS item(value, ord)
    ) items ON true
  ),
  purchases_by_customer AS (
    SELECT p.customer_id,
      jsonb_agg(jsonb_build_object(
        'order_id', p.order_id, 'event_name', p.event_name, 'paid_at', p.purchase_at, 'items', p.items
      ) ORDER BY p.purchase_at DESC, p.order_id DESC) AS purchases
    FROM purchase_rows p GROUP BY p.customer_id
  )
  SELECT cb.handle, cb.customer_id, cb.whatsapp,
    coalesce(s.open_other, 0), coalesce(s.unconfirmed_other, 0),
    coalesce(s.paid_other, 0), coalesce(s.cancelled_other, 0),
    coalesce(s.paid_other_events, '{}'::text[]), coalesce(s.cancelled_other_events, '{}'::text[]),
    coalesce(pc.purchases, '[]'::jsonb)
  FROM customer_base cb
  LEFT JOIN other_status s ON s.customer_id = cb.customer_id
  LEFT JOIN purchases_by_customer pc ON pc.customer_id = cb.customer_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_ig_handle_summaries(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ig_handle_summaries(uuid, text[]) TO authenticated;
COMMENT ON FUNCTION public.get_ig_handle_summaries(uuid, text[]) IS 'Resumo em lote por Instagram; cadastro pendente de outra live inclui qualquer status e exige acesso ao módulo de eventos.';
COMMENT ON TABLE public.live_registration_gate_overrides IS 'Exceções manuais, individuais e de uso único para a trava de cadastro incompleto em carrinhos da live.';