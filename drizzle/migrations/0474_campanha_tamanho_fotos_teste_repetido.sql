-- Teste individual repetido no mesmo dia: zera também as marcas de fotos, para o teste se comportar como uma cliente nova.
DO $$
DECLARE d text; f regprocedure := 'public.campanha_oferta_publico_montar(text, uuid, text, text[], numeric, integer, text)'::regprocedure;
BEGIN
  d := pg_get_functiondef(f);
  IF position('fotos_at = NULL' IN d) > 0 THEN RETURN; END IF;
  d := replace(d, 'link_sent_at = NULL, nao_quero_at = NULL;', 'link_sent_at = NULL, nao_quero_at = NULL, fotos_at = NULL, aceite_tipo = NULL, fotos_enviadas = 0;');
  IF position('fotos_at = NULL' IN d) = 0 THEN RAISE EXCEPTION 'teste individual não foi ajustado'; END IF;
  EXECUTE d;
END $$;
