CREATE TABLE public.stock_label_print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  sheet_format text NOT NULL CHECK (sheet_format IN ('a4','letter30')),
  total_labels integer NOT NULL,
  start_pos integer NOT NULL,
  end_pos integer NOT NULL,
  next_pos integer NOT NULL,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.stock_label_print_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  store_id uuid NOT NULL,
  sheet_format text NOT NULL CHECK (sheet_format IN ('a4','letter30')),
  batch_id uuid REFERENCES public.stock_label_batches(id) ON DELETE SET NULL,
  variant_id uuid,
  variant_code text NOT NULL,
  product_name text NOT NULL DEFAULT '',
  variant_label text NOT NULL DEFAULT '',
  price numeric,
  qty integer NOT NULL CHECK (qty > 0),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  printed_at timestamptz,
  print_job_id uuid REFERENCES public.stock_label_print_jobs(id) ON DELETE SET NULL
);
CREATE INDEX slpq_pending_idx ON public.stock_label_print_queue (store_id, sheet_format, seq) WHERE printed_at IS NULL;
CREATE INDEX slpq_batch_idx ON public.stock_label_print_queue (batch_id);
CREATE INDEX slpq_job_idx ON public.stock_label_print_queue (print_job_id);
CREATE INDEX slpj_store_idx ON public.stock_label_print_jobs (store_id, sheet_format, created_at DESC);

GRANT SELECT ON public.stock_label_print_queue, public.stock_label_print_jobs TO authenticated;
GRANT ALL ON public.stock_label_print_queue, public.stock_label_print_jobs TO service_role;
GRANT USAGE ON SEQUENCE public.stock_label_print_queue_seq_seq TO service_role;
ALTER TABLE public.stock_label_print_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_label_print_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY slpq_read ON public.stock_label_print_queue FOR SELECT TO authenticated
  USING ((select public.has_module_access((select auth.uid()), 'inventory')));
CREATE POLICY slpj_read ON public.stock_label_print_jobs FOR SELECT TO authenticated
  USING ((select public.has_module_access((select auth.uid()), 'inventory')));

CREATE OR REPLACE FUNCTION public.label_queue_add(p_store_id uuid, p_sheet_format text, p_batch_id uuid, p_items jsonb, p_user_name text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF NOT public.has_module_access(auth.uid(), 'inventory') THEN RAISE EXCEPTION 'Sem acesso ao Estoque'; END IF;
  IF p_sheet_format NOT IN ('a4','letter30') THEN RAISE EXCEPTION 'Formato de folha inválido'; END IF;
  INSERT INTO public.stock_label_print_queue (store_id, sheet_format, batch_id, variant_id, variant_code, product_name, variant_label, price, qty, created_by, created_by_name)
  SELECT p_store_id, p_sheet_format, p_batch_id, NULLIF(i->>'variant_id','')::uuid, i->>'code', coalesce(i->>'name',''), coalesce(i->>'variant',''),
         NULLIF(i->>'price','')::numeric, (i->>'qty')::int, auth.uid(), p_user_name
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(i, ord)
  WHERE coalesce((i->>'qty')::int,0) > 0 AND coalesce(i->>'code','') <> ''
  ORDER BY ord;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.label_queue_remove(p_item_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_module_access(auth.uid(), 'inventory') THEN RAISE EXCEPTION 'Sem acesso ao Estoque'; END IF;
  DELETE FROM public.stock_label_print_queue WHERE id = p_item_id AND printed_at IS NULL;
END $$;

-- p_allocations: [{id, qty}] na ordem impressa. Item com qty menor que o pendente é dividido.
CREATE OR REPLACE FUNCTION public.label_queue_mark_printed(p_store_id uuid, p_sheet_format text, p_start_pos integer, p_allocations jsonb, p_user_name text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  per integer := CASE p_sheet_format WHEN 'a4' THEN 27 WHEN 'letter30' THEN 30 END;
  a record; q record; total integer := 0; job uuid; endp integer; nextp integer; st integer;
BEGIN
  IF NOT public.has_module_access(auth.uid(), 'inventory') THEN RAISE EXCEPTION 'Sem acesso ao Estoque'; END IF;
  IF per IS NULL THEN RAISE EXCEPTION 'Formato de folha inválido'; END IF;
  st := least(per, greatest(1, coalesce(p_start_pos,1)));
  INSERT INTO public.stock_label_print_jobs (store_id, sheet_format, total_labels, start_pos, end_pos, next_pos, created_by, created_by_name)
  VALUES (p_store_id, p_sheet_format, 0, st, st, st, auth.uid(), p_user_name) RETURNING id INTO job;
  FOR a IN SELECT (e->>'id')::uuid AS id, (e->>'qty')::int AS qty FROM jsonb_array_elements(p_allocations) e LOOP
    SELECT * INTO q FROM public.stock_label_print_queue WHERE id = a.id FOR UPDATE;
    IF q.id IS NULL OR q.printed_at IS NOT NULL OR q.store_id <> p_store_id OR q.sheet_format <> p_sheet_format OR a.qty <= 0 OR a.qty > q.qty THEN
      RAISE EXCEPTION 'A fila mudou enquanto imprimia. Abra a fila de novo.';
    END IF;
    IF a.qty = q.qty THEN
      UPDATE public.stock_label_print_queue SET printed_at = now(), print_job_id = job WHERE id = q.id;
    ELSE
      UPDATE public.stock_label_print_queue SET qty = q.qty - a.qty WHERE id = q.id;
      INSERT INTO public.stock_label_print_queue (store_id, sheet_format, batch_id, variant_id, variant_code, product_name, variant_label, price, qty, created_by, created_by_name, created_at, printed_at, print_job_id)
      VALUES (q.store_id, q.sheet_format, q.batch_id, q.variant_id, q.variant_code, q.product_name, q.variant_label, q.price, a.qty, q.created_by, q.created_by_name, q.created_at, now(), job);
    END IF;
    total := total + a.qty;
  END LOOP;
  IF total = 0 THEN RAISE EXCEPTION 'Nada para marcar.'; END IF;
  endp := ((st - 1 + total - 1) % per) + 1;
  nextp := ((st - 1 + total) % per) + 1;
  UPDATE public.stock_label_print_jobs SET total_labels = total, end_pos = endp, next_pos = nextp WHERE id = job;
  RETURN jsonb_build_object('job_id', job, 'total', total, 'next_pos', nextp);
END $$;

REVOKE EXECUTE ON FUNCTION public.label_queue_add(uuid, text, uuid, jsonb, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.label_queue_remove(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.label_queue_mark_printed(uuid, text, integer, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.label_queue_add(uuid, text, uuid, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.label_queue_remove(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.label_queue_mark_printed(uuid, text, integer, jsonb, text) TO authenticated, service_role;