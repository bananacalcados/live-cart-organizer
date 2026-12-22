DO $$
DECLARE
  fn text; def text; newdef text;
  needle text := 'v_diff := round(v_rep - v_dev, 2);';
  patch text := 'v_dev := COALESCE((SELECT round(sum(x.valor_pago * COALESCE(i.quantidade, 1)), 2)
      FROM public.exchange_returned_paid_items(ARRAY[t.id]) x
      JOIN public.trocas_devolucoes_itens i ON i.id = x.item_id), v_dev);
  v_diff := round(v_rep - v_dev, 2);';
BEGIN
  FOREACH fn IN ARRAY ARRAY['exchange_create_difference_link', 'exchange_mark_difference_paid'] LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT def FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = fn;
    IF position('exchange_returned_paid_items' in def) > 0 THEN CONTINUE; END IF;
    IF (length(def) - length(replace(def, needle, ''))) / length(needle) <> 1 THEN
      RAISE EXCEPTION 'Trecho esperado não encontrado uma única vez em %', fn;
    END IF;
    newdef := replace(def, needle, patch);
    EXECUTE newdef;
  END LOOP;
END $$;

ALTER TABLE public.live_code_settings ALTER COLUMN mode SET DEFAULT 'active';