-- Atualizações manuais do acompanhamento: quem é "equipe" segue a regra do projeto (is_team_member),
-- porque a mesma janela abre no chat do PDV e no histórico da cliente na live.
DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.shipment_manual_update(uuid, text, jsonb)'::regprocedure);
  d := replace(d, 'public._exchange_desk_staff(v_uid)', 'public.is_team_member(v_uid)');
  IF position('is_team_member(v_uid)' IN d) = 0 THEN RAISE EXCEPTION 'função não ajustada'; END IF;
  EXECUTE d;
END $$;
DROP POLICY IF EXISTS "Equipe lê o histórico das atualizações" ON public.shipment_manual_update_log;
CREATE POLICY "Equipe lê o histórico das atualizações" ON public.shipment_manual_update_log
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));
