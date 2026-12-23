-- Cópia fiel da produção (drizzle 0380): tabela das liberações e trava do carrinho.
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
CREATE TRIGGER trg_live_registration_cart_insert
  BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION public.live_registration_cart_guard();
CREATE TRIGGER trg_live_registration_cart_add
  BEFORE UPDATE OF products ON public.orders FOR EACH ROW
  WHEN (OLD.products IS DISTINCT FROM NEW.products)
  EXECUTE FUNCTION public.live_registration_cart_guard();

