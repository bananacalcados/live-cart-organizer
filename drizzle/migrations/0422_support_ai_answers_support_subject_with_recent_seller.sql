CREATE OR REPLACE FUNCTION public.support_human_bypass_subject(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $f$
  SELECT public.support_classify_intent(p) IS NOT NULL
      OR public.support_normalize_text(p) ~ '\m(defeito\w*|descol\w*|rasg\w*|avaria\w*|danificad\w*)|\mveio (errado|trocado|outro)\M|\mrastre\w*|\mnao chegou\M|\mcodigo de postagem\M'
$f$;
REVOKE ALL ON FUNCTION public.support_human_bypass_subject(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_human_bypass_subject(text) TO service_role;

DO $mig$
DECLARE
  def text := pg_get_functiondef('public.support_ai_enqueue(uuid,text,uuid,text,text)'::regprocedure);
  old text := $o$IF coalesce(p_text,'') !~ '[[:alnum:]]' OR public.support_cost_human(p_phone,p_channel) THEN RETURN NULL; END IF;$o$;
  new text := $n$IF coalesce(p_text,'') !~ '[[:alnum:]]' OR (public.support_cost_human(p_phone,p_channel) AND NOT public.support_human_bypass_subject(p_text)) THEN RETURN NULL; END IF;$n$;
  t text;
BEGIN
  IF position(old in def)=0 THEN RAISE EXCEPTION 'trecho da regra das 2 horas não encontrado'; END IF;
  EXECUTE replace(def, old, new);
  -- Regra do dono: troca, devolução, defeito e rastreio passam; venda não.
  FOREACH t IN ARRAY ARRAY['Oi o meu tênis acabou de chegar, mas não serviu','Eu realmente quero trocar.','Eu fiz uma devolução, preciso saber quando vou ter o reembolso','Como rastrear o pedido','Ainda não chegou o tenis samba tradicional','veio com defeito','Não identifiquei a conta que foi feito o estorno'] LOOP
    IF NOT public.support_human_bypass_subject(t) THEN RAISE EXCEPTION 'deveria passar: %', t; END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['Tem frete?','quero comprar o marrom 40','qual o valor da entrega?','me manda o código pix','Me encaminhe para pagamento','Estava por 229,00','Sim'] LOOP
    IF public.support_human_bypass_subject(t) THEN RAISE EXCEPTION 'não deveria passar: %', t; END IF;
  END LOOP;
END $mig$;