DROP POLICY "Equipe gerencia ajustes da vitrine de ofertas" ON public.campanha_oferta_vitrine_ajustes;
CREATE POLICY "Equipe gerencia ajustes da vitrine de ofertas" ON public.campanha_oferta_vitrine_ajustes
  FOR ALL TO authenticated
  USING ((SELECT public.is_team_member((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_team_member((SELECT auth.uid()))));

DROP POLICY "Equipe lê itens de oferta dos pedidos" ON public.campanha_oferta_pedido_itens;
CREATE POLICY "Equipe lê itens de oferta dos pedidos" ON public.campanha_oferta_pedido_itens
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

DROP POLICY "Admin lê público das ofertas" ON public.campanha_oferta_publico;
CREATE POLICY "Admin lê público das ofertas" ON public.campanha_oferta_publico
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));