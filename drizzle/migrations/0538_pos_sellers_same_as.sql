-- Mesma vendedora em mais de uma loja (30/12/2026): as fichas continuam, mas toda venda cai sempre na ficha principal.
ALTER TABLE public.pos_sellers ADD COLUMN IF NOT EXISTS same_as_id uuid REFERENCES public.pos_sellers(id);
COMMENT ON COLUMN public.pos_sellers.same_as_id IS 'Ficha principal da mesma pessoa. Quando preenchida, vendas gravadas nesta ficha vão para a principal (trigger pos_sales_seller_same_as).';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pos_sellers_same_as_not_self') THEN
    ALTER TABLE public.pos_sellers ADD CONSTRAINT pos_sellers_same_as_not_self CHECK (same_as_id IS NULL OR same_as_id <> id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pos_sales_seller_same_as() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_main uuid; v_guard int := 0;
BEGIN
  LOOP
    SELECT same_as_id INTO v_main FROM public.pos_sellers WHERE id = NEW.seller_id;
    EXIT WHEN v_main IS NULL OR v_guard >= 3;
    NEW.seller_id := v_main; v_guard := v_guard + 1;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.pos_sales_seller_same_as() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_pos_sales_seller_same_as_ins ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_seller_same_as_ins BEFORE INSERT ON public.pos_sales
  FOR EACH ROW WHEN (NEW.seller_id IS NOT NULL) EXECUTE FUNCTION public.pos_sales_seller_same_as();
DROP TRIGGER IF EXISTS trg_pos_sales_seller_same_as_upd ON public.pos_sales;
CREATE TRIGGER trg_pos_sales_seller_same_as_upd BEFORE UPDATE OF seller_id ON public.pos_sales
  FOR EACH ROW WHEN (NEW.seller_id IS NOT NULL AND OLD.seller_id IS DISTINCT FROM NEW.seller_id) EXECUTE FUNCTION public.pos_sales_seller_same_as();

-- Emilly (Centro) -> Emilly (Pérola); Jessica (Centro) -> Jéssica (Pérola); Vitoria Assunção (Centro) -> Vitoria (Pérola).
UPDATE public.pos_sellers SET same_as_id = '240cf936-9410-47be-99fd-46199f87a650' WHERE id = '20bd6ccb-1af6-4aec-af74-98aa70515667' AND same_as_id IS DISTINCT FROM '240cf936-9410-47be-99fd-46199f87a650' AND EXISTS (SELECT 1 FROM public.pos_sellers WHERE id = '240cf936-9410-47be-99fd-46199f87a650');
UPDATE public.pos_sellers SET same_as_id = 'd59c1f61-03b1-4c19-a022-52845420b968' WHERE id = '9cf13547-2535-4b27-9c6a-bd320cf41622' AND same_as_id IS DISTINCT FROM 'd59c1f61-03b1-4c19-a022-52845420b968' AND EXISTS (SELECT 1 FROM public.pos_sellers WHERE id = 'd59c1f61-03b1-4c19-a022-52845420b968');
UPDATE public.pos_sellers SET same_as_id = '4cb7ca8f-3391-46fa-96a0-452ce45ab9a6' WHERE id = 'f24cbd5d-21f2-4c27-8b4b-26402e5d4738' AND same_as_id IS DISTINCT FROM '4cb7ca8f-3391-46fa-96a0-452ce45ab9a6' AND EXISTS (SELECT 1 FROM public.pos_sellers WHERE id = '4cb7ca8f-3391-46fa-96a0-452ce45ab9a6');
