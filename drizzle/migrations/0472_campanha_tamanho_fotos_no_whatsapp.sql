-- Campanha por tamanho — "ao aceitar: enviar fotos no WhatsApp" (17/12/2026).
-- Só acrescenta: colunas com padrão "link", uma tabela nova e funções novas. Nada muda para quem não escolher "fotos".
SET LOCAL lock_timeout = '800ms';

ALTER TABLE public.campanha_tamanho_rotinas
  ADD COLUMN IF NOT EXISTS ao_aceitar text NOT NULL DEFAULT 'link',
  ADD COLUMN IF NOT EXISTS fotos_qtd integer NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS fotos_repetir_dias integer NOT NULL DEFAULT 30;
ALTER TABLE public.campanha_tamanho_rotinas
  ADD CONSTRAINT campanha_tamanho_rotinas_ao_aceitar_chk CHECK (ao_aceitar IN ('link', 'fotos')),
  ADD CONSTRAINT campanha_tamanho_rotinas_fotos_qtd_chk CHECK (fotos_qtd BETWEEN 1 AND 10),
  ADD CONSTRAINT campanha_tamanho_rotinas_fotos_dias_chk CHECK (fotos_repetir_dias BETWEEN 1 AND 365);

ALTER TABLE public.campanha_oferta_publico
  ADD COLUMN IF NOT EXISTS aceite_tipo text,
  ADD COLUMN IF NOT EXISTS fotos_at timestamptz,
  ADD COLUMN IF NOT EXISTS fotos_enviadas integer NOT NULL DEFAULT 0;

-- Uma linha por foto reservada para uma cliente. A reserva é gravada ANTES do envio; envio incerto nunca é repetido.
CREATE TABLE public.campanha_oferta_fotos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES public.campanha_oferta_publico(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  phone_key text NOT NULL,
  product_id uuid NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  posicao integer NOT NULL,
  preco_cheio numeric,
  preco_oferta numeric,
  status text NOT NULL DEFAULT 'reservado' CHECK (status IN ('reservado', 'enviado', 'falhou', 'incerto', 'sem_lote', 'nao_enviado')),
  message_id text,
  erro text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX campanha_oferta_fotos_phone_idx ON public.campanha_oferta_fotos (phone_key, product_id, created_at DESC);
CREATE INDEX campanha_oferta_fotos_member_idx ON public.campanha_oferta_fotos (member_id);
ALTER TABLE public.campanha_oferta_fotos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campanha_oferta_fotos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.campanha_oferta_fotos TO authenticated;
GRANT ALL ON public.campanha_oferta_fotos TO service_role;
CREATE POLICY "Administrador vê as fotos enviadas" ON public.campanha_oferta_fotos FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- Opção da campanha (só administrador). Separada do salvar para não mexer na função que já existe.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_aceite(p_id uuid, p_modo text, p_qtd integer DEFAULT 6, p_dias integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  IF p_modo IS NULL OR p_modo NOT IN ('link', 'fotos') THEN RAISE EXCEPTION 'Escolha: enviar link ou enviar fotos.'; END IF;
  IF COALESCE(p_qtd, 6) NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'A quantidade de fotos fica entre 1 e 10.'; END IF;
  IF COALESCE(p_dias, 30) NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION 'O intervalo para repetir um produto fica entre 1 e 365 dias.'; END IF;
  UPDATE public.campanha_tamanho_rotinas SET ao_aceitar = p_modo, fotos_qtd = COALESCE(p_qtd, 6), fotos_repetir_dias = COALESCE(p_dias, 30), updated_at = now()
   WHERE id = p_id RETURNING * INTO r;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_aceite(uuid, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_aceite(uuid, text, integer, integer) TO authenticated, service_role;

-- Resposta em TEXTO ("sim", "quero"...): só vale para quem recebeu a campanha há pouco, ainda não respondeu,
-- na mesma instância, e em campanha com "enviar fotos". Uma busca pequena por índice; sem campanha assim, devolve falso.
CREATE OR REPLACE FUNCTION public.campanha_oferta_texto_pendente(p_phone text, p_whatsapp_number_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_key text := public.automation_phone_key(p_phone); m record; v_desde timestamptz;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF length(v_key) <> 10 OR p_whatsapp_number_id IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  SELECT pm.id, pm.is_test, pm.created_at, pm.quero_at, pm.nao_quero_at, pm.dispatch_id, pm.event_id, e.whatsapp_number_id, e.size_offer_buttons_enabled
    INTO m FROM public.campanha_oferta_publico pm JOIN public.events e ON e.id = pm.event_id
   WHERE pm.phone_key = v_key AND pm.grupo = 'envio' AND pm.created_at > now() - interval '3 days'
   ORDER BY pm.created_at DESC LIMIT 1;
  IF m.id IS NULL OR m.quero_at IS NOT NULL OR m.nao_quero_at IS NOT NULL OR NOT COALESCE(m.size_offer_buttons_enabled, false)
     OR m.whatsapp_number_id IS DISTINCT FROM p_whatsapp_number_id
     OR NOT EXISTS (SELECT 1 FROM public.campanha_tamanho_rotinas r WHERE r.event_id = m.event_id AND r.ao_aceitar = 'fotos') THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  IF m.is_test THEN
    v_desde := m.created_at;
  ELSE
    SELECT max(dr.sent_at) INTO v_desde FROM public.dispatch_recipients dr
     WHERE dr.dispatch_id = m.dispatch_id AND public.automation_phone_key(dr.phone) = v_key
       AND dr.status = ANY (ARRAY['sent', 'delivered', 'read']) AND dr.sent_at > now() - interval '48 hours';
  END IF;
  IF v_desde IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  RETURN jsonb_build_object('ok', true, 'desde', v_desde, 'member_id', m.id);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_texto_pendente(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_texto_pendente(text, uuid) TO service_role;

-- Reserva das fotos de uma cliente: uma vez só por envio da campanha, produtos do número dela na oferta do dia,
-- maior desconto primeiro, um de cada modelo antes de repetir modelo, sem repetir o mesmo produto antes de X dias.
CREATE OR REPLACE FUNCTION public.campanha_oferta_fotos_reservar(p_member_id uuid, p_tipo text DEFAULT 'botao')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record; r record; v_out jsonb;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT pm.id, pm.event_id, pm.tamanho, pm.phone_key, pm.is_test, pm.fotos_at INTO m
    FROM public.campanha_oferta_publico pm WHERE pm.id = p_member_id FOR UPDATE;
  IF m.id IS NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_cliente'); END IF;
  SELECT x.ao_aceitar, x.fotos_qtd, x.fotos_repetir_dias INTO r FROM public.campanha_tamanho_rotinas x WHERE x.event_id = m.event_id ORDER BY x.created_at DESC LIMIT 1;
  UPDATE public.campanha_oferta_publico SET aceite_tipo = COALESCE(aceite_tipo, p_tipo) WHERE id = m.id;
  IF r.ao_aceitar IS DISTINCT FROM 'fotos' THEN RETURN jsonb_build_object('modo', 'link'); END IF;
  IF m.fotos_at IS NOT NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'fotos_ja_enviadas'); END IF;

  WITH cand AS (
    SELECT v.*, row_number() OVER (PARTITION BY COALESCE(v.master_id::text, v.product_id::text) ORDER BY v.desconto_pct DESC, v.product_id) AS rn
      FROM public.campanha_vitrine_itens(m.event_id, m.tamanho, 200, 0) v
     WHERE v.pares_restantes > 0 AND v.imagem IS NOT NULL
       AND (m.is_test OR NOT EXISTS (
            SELECT 1 FROM public.campanha_oferta_fotos f
             WHERE f.phone_key = m.phone_key AND f.product_id = v.product_id AND NOT f.is_test
               AND f.status IN ('reservado', 'enviado', 'incerto')
               AND f.created_at > now() - make_interval(days => r.fotos_repetir_dias)))
  ), pick AS (
    SELECT c.*, row_number() OVER (ORDER BY c.rn, c.desconto_pct DESC, c.product_id) AS pos FROM cand c
     ORDER BY c.rn, c.desconto_pct DESC, c.product_id LIMIT r.fotos_qtd
  ), ins AS (
    INSERT INTO public.campanha_oferta_fotos (member_id, event_id, phone_key, product_id, is_test, posicao, preco_cheio, preco_oferta)
    SELECT m.id, m.event_id, m.phone_key, p.product_id, m.is_test, p.pos, p.preco_cheio, p.preco_oferta FROM pick p
    RETURNING id, product_id
  )
  SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', p.product_id, 'produto', p.produto, 'cor', p.cor, 'tamanho', p.tamanho,
           'preco_cheio', p.preco_cheio, 'preco_oferta', p.preco_oferta, 'desconto_pct', p.desconto_pct, 'imagem', p.imagem) ORDER BY p.pos)
    INTO v_out FROM ins i JOIN pick p ON p.product_id = i.product_id;
  IF v_out IS NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_produto_novo'); END IF;
  UPDATE public.campanha_oferta_publico SET fotos_at = now() WHERE id = m.id;
  RETURN jsonb_build_object('modo', 'fotos', 'fotos', v_out);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_fotos_reservar(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_fotos_reservar(uuid, text) TO service_role;

-- Conferência na hora de enviar cada foto: o lote ainda existe? Devolve o preço de agora. Lote acabou = não envia.
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_conferir(p_foto_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f record; v record;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.id, x.event_id, x.product_id, x.status INTO f FROM public.campanha_oferta_fotos x WHERE x.id = p_foto_id FOR UPDATE;
  IF f.id IS NULL OR f.status <> 'reservado' THEN RETURN jsonb_build_object('ok', false, 'reason', 'nao_reservada'); END IF;
  SELECT i.produto, i.cor, i.tamanho, i.preco_cheio, i.preco_oferta, i.desconto_pct, i.imagem, i.pares_restantes INTO v
    FROM public.campanha_vitrine_itens(f.event_id, NULL, 1, 0, ARRAY[f.product_id]) i;
  IF v.preco_oferta IS NULL OR COALESCE(v.pares_restantes, 0) <= 0 OR v.imagem IS NULL THEN
    UPDATE public.campanha_oferta_fotos SET status = 'sem_lote' WHERE id = f.id;
    RETURN jsonb_build_object('ok', false, 'reason', 'sem_lote');
  END IF;
  UPDATE public.campanha_oferta_fotos SET preco_cheio = v.preco_cheio, preco_oferta = v.preco_oferta WHERE id = f.id;
  RETURN jsonb_build_object('ok', true, 'product_id', f.product_id, 'produto', v.produto, 'cor', v.cor, 'tamanho', v.tamanho,
    'preco_cheio', v.preco_cheio, 'preco_oferta', v.preco_oferta, 'desconto_pct', v.desconto_pct, 'imagem', v.imagem);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_conferir(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_conferir(uuid) TO service_role;

-- Fecha o envio das fotos de uma cliente: conta as que saíram e marca como "não enviado" o que ficou só reservado.
CREATE OR REPLACE FUNCTION public.campanha_oferta_fotos_fechar(p_member_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.campanha_oferta_fotos SET status = 'nao_enviado' WHERE member_id = p_member_id AND status = 'reservado';
  SELECT count(*) INTO n FROM public.campanha_oferta_fotos WHERE member_id = p_member_id AND status = 'enviado';
  UPDATE public.campanha_oferta_publico SET fotos_enviadas = n WHERE id = p_member_id;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_fotos_fechar(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_fotos_fechar(uuid) TO service_role;

-- Funil: o histórico da campanha passa a mostrar quantas aceitaram e quantas fotos saíram (mesma função, duas contagens a mais).
DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.campanha_tamanho_painel()'::regprocedure);
  IF position('''aceitaram''' IN d) > 0 THEN RETURN; END IF;
  d := replace(d, E'''pedidos'', COALESCE(o.pedidos, 0),',
    E'''aceitaram'', (SELECT count(*) FROM public.campanha_oferta_publico am WHERE am.dispatch_id = x.dispatch_id AND x.dispatch_id IS NOT NULL AND am.quero_at IS NOT NULL AND NOT am.is_test),\n'
    || E'            ''fotos'', (SELECT COALESCE(sum(am.fotos_enviadas), 0) FROM public.campanha_oferta_publico am WHERE am.dispatch_id = x.dispatch_id AND x.dispatch_id IS NOT NULL AND NOT am.is_test),\n'
    || E'            ''pedidos'', COALESCE(o.pedidos, 0),');
  IF position('''aceitaram''' IN d) = 0 THEN RAISE EXCEPTION 'funil da campanha não foi ajustado'; END IF;
  EXECUTE d;
END $$;
