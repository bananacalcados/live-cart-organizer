CREATE OR REPLACE FUNCTION public.orders_block_banned_customer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c record; s8 text; b record;
BEGIN
  SELECT id, instagram_handle, whatsapp, is_banned, ban_reason INTO c FROM customers WHERE id = NEW.customer_id;
  IF c.is_banned THEN
    RAISE EXCEPTION 'CLIENTE_BANIDO: % está banida (%)', c.instagram_handle, coalesce(c.ban_reason,'sem motivo') USING ERRCODE='P0001';
  END IF;
  s8 := right(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),8);
  IF length(s8) = 8 THEN
    SELECT instagram_handle, ban_reason INTO b FROM customers
     WHERE right(regexp_replace(coalesce(whatsapp,''),'\D','','g'),8) = s8 AND is_banned AND id <> c.id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'CLIENTE_BANIDO: mesmo WhatsApp de % banida (%)', b.instagram_handle, coalesce(b.ban_reason,'sem motivo') USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.orders_block_banned_customer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_block_banned ON public.orders;
CREATE TRIGGER trg_orders_block_banned BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_block_banned_customer();
DROP TRIGGER IF EXISTS trg_orders_block_banned_reassign ON public.orders;
CREATE TRIGGER trg_orders_block_banned_reassign BEFORE UPDATE OF customer_id ON public.orders
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id AND NOT NEW.is_paid)
  EXECUTE FUNCTION public.orders_block_banned_customer();

CREATE OR REPLACE FUNCTION public.customers_block_phone_handle_duplicate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE d text; ex text;
BEGIN
  d := regexp_replace(coalesce(NEW.instagram_handle,''),'^@','');
  IF d ~ '^[0-9 ()+-]{10,16}$' THEN
    d := regexp_replace(d,'\D','','g');
    SELECT instagram_handle INTO ex FROM customers
     WHERE right(regexp_replace(coalesce(whatsapp,''),'\D','','g'),8) = right(d,8)
       AND id <> NEW.id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'TELEFONE_NO_ARROBA: esse WhatsApp já é da cliente %', ex USING ERRCODE='P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.customers_block_phone_handle_duplicate() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_customers_block_phone_handle ON public.customers;
CREATE TRIGGER trg_customers_block_phone_handle BEFORE INSERT ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.customers_block_phone_handle_duplicate();