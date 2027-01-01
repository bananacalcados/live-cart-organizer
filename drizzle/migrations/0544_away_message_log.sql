CREATE TABLE public.whatsapp_away_message_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  whatsapp_number_id uuid NOT NULL REFERENCES public.whatsapp_numbers(id) ON DELETE CASCADE,
  phone_key text NOT NULL,
  phone text NOT NULL,
  period_key text NOT NULL,
  status text NOT NULL DEFAULT 'sending',
  error text,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT whatsapp_away_message_log_once UNIQUE (whatsapp_number_id, phone_key, period_key)
);
GRANT SELECT ON public.whatsapp_away_message_log TO authenticated;
GRANT ALL ON public.whatsapp_away_message_log TO service_role;
ALTER TABLE public.whatsapp_away_message_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Team reads away message log" ON public.whatsapp_away_message_log
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));