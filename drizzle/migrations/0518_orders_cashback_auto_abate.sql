SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.orders_cashback_auto_abate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $b$
declare c record; v_sub numeric; v_other numeric; v_amt numeric;
begin
  -- Cashback retirado sem devolver o desconto (ex.: entrou item em promoção): tira o abatimento junto.
  if NEW.cashback_id is null then
    if NEW.discount_type = 'fixed' then
      NEW.discount_value := round(greatest(coalesce(NEW.discount_value,0) - NEW.cashback_amount, 0), 2);
      if NEW.discount_value <= 0 then NEW.discount_type := null; NEW.discount_value := 0; end if;
    end if;
    NEW.cashback_amount := 0;
    return NEW;
  end if;
  -- Pedido já pago sem abatimento: não consome o cashback da cliente.
  if NEW.is_paid is true or NEW.paid_externally is true then
    NEW.cashback_id := null;
    return NEW;
  end if;
  select k.cashback_amount, coalesce(k.min_purchase,0) as minimo into c from public.internal_cashback k
   where k.id = NEW.cashback_id and k.is_used = false and k.expires_at > now()
     and not exists (select 1 from public.orders o where o.cashback_id = k.id and o.id <> NEW.id and o.stage <> 'cancelled')
     and not exists (select 1 from public.pos_sales s where s.cashback_id = k.id and coalesce(s.status,'') not in ('cancelled','refunded'));
  if not found then NEW.cashback_id := null; return NEW; end if;
  select coalesce(sum(coalesce((p->>'price')::numeric,0) * coalesce((p->>'quantity')::numeric,1)),0) into v_sub
    from jsonb_array_elements(coalesce(NEW.products,'[]'::jsonb)) p;
  v_other := case when NEW.discount_type is null then 0
                  when NEW.discount_type = 'percentage' then v_sub * coalesce(NEW.discount_value,0) / 100
                  else coalesce(NEW.discount_value,0) end;
  v_amt := round(least(c.cashback_amount, greatest(v_sub - v_other, 0)), 2);
  if v_sub - v_other < c.minimo or v_amt <= 0 then NEW.cashback_id := null; return NEW; end if;
  NEW.discount_type := 'fixed';
  NEW.discount_value := round(v_other + v_amt, 2);
  NEW.cashback_amount := v_amt;
  return NEW;
exception when others then
  raise warning 'cashback automatico nao aplicado no pedido %: %', NEW.id, sqlerrm;
  NEW.cashback_id := OLD.cashback_id; NEW.cashback_amount := OLD.cashback_amount;
  return NEW;
end $b$;

REVOKE ALL ON FUNCTION public.orders_cashback_auto_abate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_cashback_auto ON public.orders;
CREATE TRIGGER trg_orders_cashback_auto
BEFORE UPDATE OF cashback_id ON public.orders FOR EACH ROW
WHEN (NEW.cashback_id IS DISTINCT FROM OLD.cashback_id AND (
  (NEW.cashback_id IS NOT NULL AND coalesce(NEW.cashback_amount,0) = 0)
  OR (NEW.cashback_id IS NULL AND coalesce(NEW.cashback_amount,0) > 0
      AND NEW.cashback_amount IS NOT DISTINCT FROM OLD.cashback_amount
      AND NEW.is_paid IS NOT TRUE AND NEW.paid_externally IS NOT TRUE)))
EXECUTE FUNCTION public.orders_cashback_auto_abate();