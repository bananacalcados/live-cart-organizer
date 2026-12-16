-- Campo "número que calça" (decisão do Matthews em 16/12/2026). Só acrescenta; nada existente muda.
-- O número continua na coluna que já existia na ficha (customers_unified.shoe_size); entram a origem e a data.
ALTER TABLE public.customers_unified
  ADD COLUMN IF NOT EXISTS shoe_size_source text,
  ADD COLUMN IF NOT EXISTS shoe_size_updated_at timestamptz;

ALTER TABLE public.customers_unified
  ADD CONSTRAINT customers_unified_shoe_size_source_chk
  CHECK (shoe_size_source IS NULL OR shoe_size_source IN ('cliente', 'equipe', 'inferido')) NOT VALID;
ALTER TABLE public.customers_unified VALIDATE CONSTRAINT customers_unified_shoe_size_source_chk;

COMMENT ON COLUMN public.customers_unified.shoe_size_source IS
  'Origem do número que calça: cliente (informado por ela), equipe (digitado na ficha) ou inferido (pelas compras). Vazio = número antigo sem origem registrada.';
COMMENT ON COLUMN public.customers_unified.shoe_size_updated_at IS 'Quando o número que calça foi informado/alterado pela última vez.';

-- Chave por evento, desligada por padrão: pergunta opcional no cadastro da live.
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS self_service_ask_shoe_size boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.events.self_service_ask_shoe_size IS
  'Cadastro da live pergunta "Qual número você calça?" (opcional, nunca impede o cadastro). Desligada por padrão.';

-- Grava o número informado pela cliente no cadastro da live. Só o servidor chama.
-- Faixa aceita: 17 a 46 (inteiro). Não sobrescreve número digitado pela equipe e não regrava linha igual.
CREATE OR REPLACE FUNCTION public.selfservice_save_shoe_size(p_phone_suffix8 text, p_ddd text, p_size integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $f$
DECLARE v_n integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_size IS NULL OR p_size < 17 OR p_size > 46
     OR COALESCE(p_phone_suffix8, '') !~ '^[0-9]{8}$' OR COALESCE(p_ddd, '') !~ '^[0-9]{2}$' THEN
    RETURN 0;
  END IF;
  UPDATE public.customers_unified c
     SET shoe_size = p_size::text, shoe_size_source = 'cliente', shoe_size_updated_at = now()
   WHERE c.phone_suffix8 = p_phone_suffix8 AND c.ddd = p_ddd
     AND c.shoe_size_source IS DISTINCT FROM 'equipe'
     AND (c.shoe_size IS DISTINCT FROM p_size::text OR c.shoe_size_source IS DISTINCT FROM 'cliente');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$f$;

REVOKE ALL ON FUNCTION public.selfservice_save_shoe_size(text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.selfservice_save_shoe_size(text, text, integer) TO service_role;
