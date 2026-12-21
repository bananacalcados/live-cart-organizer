DO $patch$
DECLARE d text; n text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO d FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'public' AND p.proname = 'central_group_reverse_prepare';
  IF d IS NULL THEN RAISE EXCEPTION 'central_group_reverse_prepare não encontrada'; END IF;
  IF position('_support_request_anchor' in d) = 0 THEN
    n := replace(d, E'now()>d.delivered_at+interval ''7 days''',
      E'coalesce(public._support_request_anchor(public.support_shipment_group(sale_ids[1]),d.delivered_at),now())>d.delivered_at+interval ''7 days''');
    IF n = d THEN RAISE EXCEPTION 'envio agrupado (reversa): prazo não encontrado'; END IF;
    EXECUTE n;
  END IF;
END $patch$;