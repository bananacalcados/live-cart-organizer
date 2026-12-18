CREATE TABLE public.product_photo_ai_jobs (
  job_id text PRIMARY KEY CHECK (char_length(job_id) BETWEEN 1 AND 120),
  master_id uuid NOT NULL REFERENCES public.products_master(id) ON DELETE CASCADE,
  color_key text NOT NULL,
  color text NOT NULL,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','concluido','falhou','descartado')),
  saved integer,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
COMMENT ON TABLE public.product_photo_ai_jobs IS 'Gerações de foto por IA pedidas ao serviço de fotos; pendente até a foto pronta ser vinculada à cor.';
CREATE INDEX idx_product_photo_ai_jobs_pending ON public.product_photo_ai_jobs (master_id) WHERE status = 'pendente';

GRANT SELECT, INSERT, UPDATE ON public.product_photo_ai_jobs TO authenticated;
GRANT ALL ON public.product_photo_ai_jobs TO service_role;
ALTER TABLE public.product_photo_ai_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "inventory users view ai photo jobs" ON public.product_photo_ai_jobs FOR SELECT TO authenticated
  USING ((SELECT public.has_module_access((SELECT auth.uid()), 'inventory')) OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY "inventory users insert ai photo jobs" ON public.product_photo_ai_jobs FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_module_access((SELECT auth.uid()), 'inventory')) OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY "inventory users update ai photo jobs" ON public.product_photo_ai_jobs FOR UPDATE TO authenticated
  USING ((SELECT public.has_module_access((SELECT auth.uid()), 'inventory')) OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)))
  WITH CHECK ((SELECT public.has_module_access((SELECT auth.uid()), 'inventory')) OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));