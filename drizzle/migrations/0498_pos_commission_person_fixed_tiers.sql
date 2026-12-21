CREATE TABLE public.pos_commission_person_fixed_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.pos_commission_people(id) ON DELETE CASCADE,
  achievement_percent numeric NOT NULL,
  bonus_value numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (person_id, achievement_percent)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.pos_commission_person_fixed_tiers TO authenticated;
GRANT ALL ON public.pos_commission_person_fixed_tiers TO service_role;

ALTER TABLE public.pos_commission_person_fixed_tiers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated manage commission person fixed tiers"
  ON public.pos_commission_person_fixed_tiers FOR ALL TO authenticated
  USING (true) WITH CHECK (true);

CREATE TRIGGER trg_pos_commission_person_fixed_tiers_updated
  BEFORE UPDATE ON public.pos_commission_person_fixed_tiers
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

COMMENT ON TABLE public.pos_commission_person_fixed_tiers IS
  'Bônus fixo em R$ por degrau de atingimento da meta, por pessoa. Quem tem linha aqui recebe o bônus do maior degrau atingido no lugar da comissão em % (pos_commission_scale).';