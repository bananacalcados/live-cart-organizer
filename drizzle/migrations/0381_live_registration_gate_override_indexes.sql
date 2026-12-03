CREATE INDEX live_registration_gate_overrides_event_idx ON public.live_registration_gate_overrides (event_id);
CREATE INDEX live_registration_gate_overrides_order_idx ON public.live_registration_gate_overrides (order_id);
CREATE INDEX live_registration_gate_overrides_consumed_order_idx ON public.live_registration_gate_overrides (consumed_order_id);
DROP POLICY "Equipe consulta exceções de cadastro" ON public.live_registration_gate_overrides;
CREATE POLICY "Equipe consulta exceções de cadastro" ON public.live_registration_gate_overrides
  FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));