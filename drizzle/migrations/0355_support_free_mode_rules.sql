CREATE TABLE public.support_ai_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo text NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 120),
  texto text NOT NULL CHECK (char_length(texto) BETWEEN 1 AND 800),
  ativo boolean NOT NULL DEFAULT true,
  ordem integer NOT NULL DEFAULT 100,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.support_ai_rules TO authenticated;
GRANT ALL ON public.support_ai_rules TO service_role;
ALTER TABLE public.support_ai_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins leem regras IA" ON public.support_ai_rules FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY "Admins criam regras IA" ON public.support_ai_rules FOR INSERT TO authenticated WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY "Admins editam regras IA" ON public.support_ai_rules FOR UPDATE TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'))) WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY "Admins apagam regras IA" ON public.support_ai_rules FOR DELETE TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

INSERT INTO public.support_ai_rules (titulo, texto, ordem) VALUES
('Prazo normal', 'Troca ou devolução em até 7 dias corridos contados da entrega.', 10),
('8º ao 14º dia', 'Do 8º ao 14º dia após a entrega, sem defeito, só troca, com o frete pago pela cliente (valor do frete configurado no sistema). Depois do 14º dia o prazo está encerrado.', 20),
('Defeito', 'Defeito pode ser tratado até 90 dias da entrega, somente com foto real do defeito e aprovação da equipe. "Não serviu" ou tamanho nunca é defeito.', 30),
('Compra presencial', 'Compra feita na loja física: só troca, feita presencialmente na loja.', 40),
('Retirada na loja', 'Pedido retirado na loja: o prazo conta a partir da data de conclusão da Expedição (retirada).', 50),
('Estorno', 'O estorno é feito na mesma forma de pagamento, depois que a devolução chega na loja. Pix: em até 48h. Cartão: estornamos e a operadora tem por lei até 2 faturas para aparecer, mas geralmente ocorre antes.', 60),
('Correios recusou o código', 'Se a agência recusar o código de postagem: confirmar o código e a validade, informar que o contrato está ativo e pedir para tentar de novo. Se recusarem de novo, pedir foto do motivo e passar para a equipe.', 70),
('CPF em público', 'Nunca pedir nem mencionar CPF em comentário público.', 80);

ALTER TABLE public.support_settings
  ADD COLUMN free_mode_pct integer NOT NULL DEFAULT 20 CHECK (free_mode_pct BETWEEN 0 AND 100),
  ADD COLUMN ai_disclosure_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.support_ai_attempts DROP CONSTRAINT support_ai_attempts_kind_check;
ALTER TABLE public.support_ai_attempts ADD CONSTRAINT support_ai_attempts_kind_check CHECK (kind = ANY (ARRAY['triagem','agente','conversa_livre']));
ALTER TABLE public.support_ai_attempts
  ADD COLUMN response_text text,
  ADD COLUMN tools_used jsonb,
  ADD COLUMN outcome text;

CREATE OR REPLACE FUNCTION public.support_ai_finish_service(p_phone text, p_whatsapp_number_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k text := right(regexp_replace(coalesce(p_phone,''),'\D','','g'),8); v_reason text := left(coalesce(nullif(btrim(p_reason),''),'IA: cliente encerrou'),200); n int;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  IF length(k)<8 THEN RETURN jsonb_build_object('ok',false,'reason','telefone'); END IF;
  DELETE FROM public.chat_conversation_lanes WHERE phone_key=k AND lane='support'
    AND (whatsapp_number_id='' OR whatsapp_number_id=coalesce(p_whatsapp_number_id::text,''));
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.support_finalizations(phone_key,whatsapp_number_id,finished_at,finished_by,finished_by_name,reason)
  VALUES (k,p_whatsapp_number_id,now(),NULL,'Agente IA',v_reason)
  ON CONFLICT (phone_key, coalesce(whatsapp_number_id,'00000000-0000-0000-0000-000000000000'::uuid))
  DO UPDATE SET finished_at=now(),finished_by=NULL,finished_by_name='Agente IA',reason=EXCLUDED.reason;
  INSERT INTO public.support_finalization_log(phone_key,whatsapp_number_id,finished_by,finished_by_name,reason) VALUES (k,p_whatsapp_number_id,NULL,'Agente IA',v_reason);
  RETURN jsonb_build_object('ok',true,'removed_from_lane',n>0);
END $$;
REVOKE EXECUTE ON FUNCTION public.support_ai_finish_service(text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_ai_finish_service(text,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.support_free_mode_report(p_days integer DEFAULT 7)
RETURNS TABLE(outcome text, total bigint) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT coalesce(a.outcome,'sem_resultado'), count(*) FROM public.support_ai_attempts a
   WHERE a.kind='conversa_livre' AND a.created_at >= now() - make_interval(days => least(greatest(coalesce(p_days,7),1),90))
   GROUP BY 1 ORDER BY 2 DESC LIMIT 200;
END $$;
REVOKE EXECUTE ON FUNCTION public.support_free_mode_report(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_free_mode_report(integer) TO authenticated, service_role;