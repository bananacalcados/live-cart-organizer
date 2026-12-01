ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'registrado';
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS photo_path text;
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS reviewed_by uuid;
ALTER TABLE public.product_defect_reports ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
UPDATE public.product_defect_reports SET status = 'historico' WHERE source <> 'suporte_ia' AND status = 'registrado';
ALTER TABLE public.product_defect_reports ADD CONSTRAINT product_defect_reports_status_chk CHECK (status IN ('historico','registrado','aguardando_aprovacao','aprovado','recusado'));
CREATE INDEX IF NOT EXISTS product_defect_reports_sale_approved_idx ON public.product_defect_reports (sale_id) WHERE status = 'aprovado';
CREATE INDEX IF NOT EXISTS product_defect_reports_pending_idx ON public.product_defect_reports (occurred_at DESC) WHERE status = 'aguardando_aprovacao';
CREATE TABLE public.exchange_late_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL,
  fee_sale_id uuid NOT NULL UNIQUE,
  amount numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.exchange_late_fees TO authenticated;
GRANT ALL ON public.exchange_late_fees TO service_role;
ALTER TABLE public.exchange_late_fees ENABLE ROW LEVEL SECURITY;
CREATE POLICY "equipe lê frete de troca fora do prazo" ON public.exchange_late_fees FOR SELECT TO authenticated USING ((select is_team_member((select auth.uid()))));
CREATE INDEX exchange_late_fees_sale_idx ON public.exchange_late_fees (sale_id, created_at DESC);
