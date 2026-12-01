DROP POLICY IF EXISTS "equipe lê defeitos" ON public.product_defect_reports;
CREATE POLICY "equipe lê defeitos" ON public.product_defect_reports FOR SELECT TO authenticated USING ((select public.is_team_member((select auth.uid()))));
INSERT INTO public.support_agent_scripts (version, body)
SELECT version + 1, replace(body,
  '4. Defeito/avaria, fora do prazo, entrega sem confirmação, vários pedidos sem identificação, irritação/Procon/Reclame Aqui, novo pedido de estorno/dinheiro ou assunto não entendido: pessoa da equipe.',
  '4. Defeito/avaria: mandar o link normal de troca/devolução (prazo de até 90 dias da entrega) e pedir foto do defeito se ela ainda não mandou. Pessoa da equipe só para: fora do prazo, entrega sem confirmação, vários pedidos sem identificação, Procon/advogado/Reclame Aqui/processo, contestação no cartão, cliente agressiva, pedido de indenização, Correios recusando o código, ou assunto não entendido.')
FROM public.support_agent_scripts ORDER BY version DESC LIMIT 1;