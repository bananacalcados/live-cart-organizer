CREATE TABLE public.pos_commission_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.pos_commission_people(id) ON DELETE CASCADE,
  amount numeric(12,2) NOT NULL CHECK (amount <> 0),
  ref_date date NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  sale_id uuid,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.pos_commission_adjustments IS
  'Crédito de meta por pessoa da folha. Soma só no total da pessoa (canal "ajuste" do computePayroll); nunca altera pos_sales, loja, live, caixa ou DRE. sale_id é só referência.';

CREATE UNIQUE INDEX pos_commission_adjustments_person_sale_uidx
  ON public.pos_commission_adjustments (person_id, sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX pos_commission_adjustments_ref_date_idx
  ON public.pos_commission_adjustments (ref_date);
CREATE INDEX pos_commission_adjustments_person_idx
  ON public.pos_commission_adjustments (person_id);

REVOKE ALL ON public.pos_commission_adjustments FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pos_commission_adjustments TO authenticated;
GRANT ALL ON public.pos_commission_adjustments TO service_role;

ALTER TABLE public.pos_commission_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Equipe lê os créditos de meta" ON public.pos_commission_adjustments
  FOR SELECT TO authenticated
  USING (
    (select public.has_role((select auth.uid()), 'admin'::public.app_role))
    OR (select public.has_role((select auth.uid()), 'manager'::public.app_role))
    OR (select public.has_module_access((select auth.uid()), 'pos'::text))
    OR (select public.has_module_access((select auth.uid()), 'management'::text))
  );

CREATE POLICY "Só admin cria crédito de meta" ON public.pos_commission_adjustments
  FOR INSERT TO authenticated
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

CREATE POLICY "Só admin altera crédito de meta" ON public.pos_commission_adjustments
  FOR UPDATE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)))
  WITH CHECK ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));

CREATE POLICY "Só admin apaga crédito de meta" ON public.pos_commission_adjustments
  FOR DELETE TO authenticated
  USING ((select public.has_role((select auth.uid()), 'admin'::public.app_role)));