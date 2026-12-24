CREATE TABLE public.support_agency_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  phone_key text NOT NULL,
  whatsapp_number_id uuid,
  channel text NOT NULL DEFAULT 'whatsapp',
  customer_name text,
  message_row_id uuid,
  excerpt text NOT NULL,
  last_message text,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  detected_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','assumido','resolvido')),
  assumido_por uuid,
  assumido_por_nome text,
  assumido_em timestamptz,
  segundos_ate_assumir integer,
  resolvido_por uuid,
  resolvido_por_nome text,
  resolvido_em timestamptz,
  resolucao text,
  resolucao_obs text,
  ai_replied_at timestamptz
);
CREATE UNIQUE INDEX support_agency_alerts_open_uidx ON public.support_agency_alerts
  (phone_key, (coalesce(whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid))) WHERE status <> 'resolvido';
CREATE INDEX support_agency_alerts_detected_idx ON public.support_agency_alerts (detected_at DESC);
GRANT SELECT ON public.support_agency_alerts TO authenticated;
GRANT ALL ON public.support_agency_alerts TO service_role;
ALTER TABLE public.support_agency_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe lê alertas da agência" ON public.support_agency_alerts FOR SELECT TO authenticated
  USING ((select public.is_team_member((select auth.uid()))));

CREATE TABLE public.support_correios_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opened_at timestamptz NOT NULL DEFAULT now(),
  clientes integer NOT NULL DEFAULT 2,
  status text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','normalizado')),
  normalizado_por uuid,
  normalizado_por_nome text,
  normalizado_em timestamptz
);
CREATE UNIQUE INDEX support_correios_incidents_open_uidx ON public.support_correios_incidents ((true)) WHERE status = 'aberto';
GRANT SELECT ON public.support_correios_incidents TO authenticated;
GRANT ALL ON public.support_correios_incidents TO service_role;
ALTER TABLE public.support_correios_incidents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe lê aviso geral dos Correios" ON public.support_correios_incidents FOR SELECT TO authenticated
  USING ((select public.is_team_member((select auth.uid()))));

ALTER PUBLICATION supabase_realtime ADD TABLE public.support_agency_alerts;
ALTER PUBLICATION supabase_realtime ADD TABLE public.support_correios_incidents;

-- Regra de texto simples (sem IA): contrato/cartão suspenso, código cancelado/recusado/inválido,
-- não conseguir postar, ou "estou no correio/agência" junto de problema com código/postagem.
CREATE OR REPLACE FUNCTION public.support_agency_text_match(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT t ~ '\m(contrato|cartao|conta)\M.{0,40}\m(suspens|bloquead|cancelad)'
      OR t ~ '\msuspens\w*.{0,25}\m(contrato|cartao|correio)'
      OR t ~ '\mcodigo\M.{0,80}\m(cancelad|invalid|recusad|rejeitad|suspens)'
      OR t ~ '\mcodigo\M.{0,30}\m(nao|n) (foi |e |esta |ta |esta sendo |ta sendo )?(aceit|pass|funcion|reconhec|valid)'
      OR t ~ '\m(nao|n) (\w+ )?(aceit\w*|reconhec\w*) (o |esse |este |meu |meus |os |nosso )?(codigo|qr ?code)'
      OR t ~ '\m(recus\w*|rejeit\w*) (o |esse |este |meu |os )?(codigo|qr ?code)'
      OR t ~ '\m(nao|n) (consigo|consegui|conseguimos|estou conseguindo|to conseguindo|tou conseguindo|deixaram|deixam|deixou) (\w+ )?postar'
      OR ( t ~ '\m(estou|to|tou|estamos|vim|fui|cheguei|aqui) (aqui |ate )?(no|nos|na|nas|ao|aos|a|em|n[oa] agencia d[oe]s?) (correio\w*|agencia)'
           AND t ~ '\m(codigo|postar|postagem|qr ?code|etiqueta|reversa)'
           AND t ~ '\m(nao|recus\w*|rejeit\w*|suspens\w*|cancel\w*|invalid\w*|erro|errad\w*|problema|bloque\w*|negad\w*|negou)\M' )
  FROM (SELECT public.support_normalize_text(p) t) x
$$;
REVOKE ALL ON FUNCTION public.support_agency_text_match(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agency_text_match(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.support_agency_detect(p_message_id uuid, p_phone text, p_number uuid, p_channel text, p_text text, p_media text, p_sender text, p_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  k text := right(regexp_replace(coalesce(p_phone,''),'\D','','g'),8);
  z constant uuid := '00000000-0000-0000-0000-000000000000';
  v_at timestamptz := coalesce(p_at, now());
  hit boolean; v_excerpt text; v_id uuid; v_last timestamptz; v_n integer;
BEGIN
  -- Mensagem antiga reimportada não é cliente na agência agora.
  IF length(k) < 8 OR v_at < now() - interval '30 minutes' THEN RETURN NULL; END IF;
  hit := public.support_agency_text_match(p_text);
  v_excerpt := p_text;
  IF NOT hit AND coalesce(p_media,'') ~* '^(image|imagem|photo|foto)' THEN
    SELECT max(resolvido_em) INTO v_last FROM public.support_agency_alerts WHERE phone_key = k;
    SELECT m.message INTO v_excerpt FROM public.whatsapp_messages m
     WHERE m.phone = p_phone AND m.direction = 'incoming'
       AND m.created_at >= v_at - interval '10 minutes' AND m.created_at <= v_at
       AND m.id IS DISTINCT FROM p_message_id
       AND (v_last IS NULL OR m.created_at > v_last)
       AND public.support_agency_text_match(m.message)
     ORDER BY m.created_at DESC LIMIT 1;
    hit := FOUND;
  END IF;
  IF NOT coalesce(hit,false) THEN RETURN NULL; END IF;

  UPDATE public.support_agency_alerts
     SET last_message = left(coalesce(p_text,''),500), last_message_at = v_at,
         customer_name = coalesce(customer_name, nullif(trim(p_sender),''))
   WHERE phone_key = k AND coalesce(whatsapp_number_id, z) = coalesce(p_number, z) AND status <> 'resolvido'
   RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  INSERT INTO public.support_agency_alerts(phone, phone_key, whatsapp_number_id, channel, customer_name, message_row_id, excerpt, last_message, last_message_at)
  VALUES (p_phone, k, p_number, coalesce(p_channel,'whatsapp'), nullif(trim(p_sender),''), p_message_id,
          left(coalesce(v_excerpt,''),300), left(coalesce(p_text,''),500), v_at)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN NULL; END IF;

  PERFORM public._support_move_to_support_line(p_phone, p_number, NULL);

  -- 2+ clientes diferentes em 60 min: aviso geral de possível problema no contrato.
  SELECT count(DISTINCT phone_key) INTO v_n FROM public.support_agency_alerts WHERE detected_at > now() - interval '60 minutes';
  IF v_n >= 2 THEN
    INSERT INTO public.support_correios_incidents(clientes) VALUES (v_n) ON CONFLICT DO NOTHING;
    UPDATE public.support_correios_incidents SET clientes = v_n WHERE status = 'aberto' AND clientes < v_n;
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.support_agency_detect(uuid,text,uuid,text,text,text,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_agency_detect(uuid,text,uuid,text,text,text,text,timestamptz) TO service_role;

-- Estende o gatilho de suporte que já existe (nenhum gatilho novo em whatsapp_messages).
CREATE OR REPLACE FUNCTION public.support_auto_detect_trigger()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    PERFORM public.support_agency_detect(NEW.id,NEW.phone,NEW.whatsapp_number_id,NEW.channel,NEW.message,NEW.media_type,NEW.sender_name,NEW.created_at);
  EXCEPTION WHEN others THEN RAISE WARNING 'support_agency_detect: %',SQLERRM; END;
  IF NEW.channel='instagram' AND coalesce(NEW.message,'') LIKE '💬 Comentário%' THEN RETURN NULL; END IF;
  BEGIN
    IF NEW.direction='incoming' AND NEW.is_group IS NOT TRUE AND NEW.source IS DISTINCT FROM 'instagram_backfill' AND public.pickup_shipping_question(NEW.message) THEN
      PERFORM public.invalidate_pickup_on_shipping_question(NEW.phone,NEW.created_at);
    END IF;
  EXCEPTION WHEN others THEN RAISE WARNING 'pickup_invalidation: %',SQLERRM; END;
  BEGIN
    IF coalesce(NEW.media_type,'') !~* '^(sticker|reaction|reacao|figurinha)$' THEN
      PERFORM public.support_ai_enqueue(NEW.id,NEW.phone,NEW.whatsapp_number_id,NEW.channel,NEW.message);
    END IF;
  EXCEPTION WHEN others THEN RAISE WARNING 'support_auto_detect: %',SQLERRM;
  END;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public._support_agency_actor_name(p_uid uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(
    (SELECT nullif(trim(display_name),'') FROM public.profiles WHERE user_id = p_uid LIMIT 1),
    (SELECT split_part(email,'@',1) FROM auth.users WHERE id = p_uid),
    'Equipe')
$$;
REVOKE ALL ON FUNCTION public._support_agency_actor_name(uuid) FROM PUBLIC, anon, authenticated;

-- Uma leitura só para modal, cards e faixa.
CREATE OR REPLACE FUNCTION public.support_agency_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN jsonb_build_object(
    'alerts', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.detected_at) FROM (
        SELECT a.id, a.phone, a.whatsapp_number_id, a.channel, a.customer_name, a.excerpt, a.last_message,
               a.last_message_at, a.detected_at, a.status, a.assumido_por_nome, a.assumido_em, n.label AS instance_label
          FROM public.support_agency_alerts a LEFT JOIN public.whatsapp_numbers n ON n.id = a.whatsapp_number_id
         WHERE a.status <> 'resolvido' ORDER BY a.detected_at LIMIT 50) x), '[]'::jsonb),
    'incident', (SELECT jsonb_build_object('id', i.id, 'opened_at', i.opened_at, 'clientes', i.clientes)
                   FROM public.support_correios_incidents i WHERE i.status = 'aberto' LIMIT 1));
END $$;
REVOKE ALL ON FUNCTION public.support_agency_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agency_state() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.support_agency_claim(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE a public.support_agency_alerts%ROWTYPE;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.support_agency_alerts
     SET status = 'assumido', assumido_por = auth.uid(), assumido_por_nome = public._support_agency_actor_name(auth.uid()),
         assumido_em = now(), segundos_ate_assumir = greatest(0, extract(epoch FROM (now() - detected_at))::int)
   WHERE id = p_id AND status = 'aberto' RETURNING * INTO a;
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'assumido_por_nome', a.assumido_por_nome); END IF;
  SELECT * INTO a FROM public.support_agency_alerts WHERE id = p_id;
  RETURN jsonb_build_object('ok', false, 'status', a.status, 'assumido_por_nome', a.assumido_por_nome);
END $$;
REVOKE ALL ON FUNCTION public.support_agency_claim(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agency_claim(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.support_agency_resolve(p_id uuid, p_how text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_name text; n integer;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_how IS NULL OR p_how NOT IN ('novo_codigo','codigo_funcionou','frenet','cliente_desistiu','alarme_falso','outro') THEN RAISE EXCEPTION 'informe como foi resolvido'; END IF;
  v_name := public._support_agency_actor_name(auth.uid());
  UPDATE public.support_agency_alerts
     SET status = 'resolvido', resolvido_por = auth.uid(), resolvido_por_nome = v_name, resolvido_em = now(),
         resolucao = p_how, resolucao_obs = nullif(left(trim(coalesce(p_note,'')),500),''),
         assumido_por = coalesce(assumido_por, auth.uid()), assumido_por_nome = coalesce(assumido_por_nome, v_name),
         assumido_em = coalesce(assumido_em, now()),
         segundos_ate_assumir = coalesce(segundos_ate_assumir, greatest(0, extract(epoch FROM (now() - detected_at))::int))
   WHERE id = p_id AND status <> 'resolvido';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', n > 0);
END $$;
REVOKE ALL ON FUNCTION public.support_agency_resolve(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agency_resolve(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.support_correios_incident_normalize()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  IF NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.support_correios_incidents
     SET status = 'normalizado', normalizado_por = auth.uid(), normalizado_por_nome = public._support_agency_actor_name(auth.uid()), normalizado_em = now()
   WHERE status = 'aberto';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', n > 0);
END $$;
REVOKE ALL ON FUNCTION public.support_correios_incident_normalize() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_correios_incident_normalize() TO authenticated;

-- IA: enquanto houver alerta sem resolver (até 24h), só uma resposta curta e depois silêncio.
CREATE OR REPLACE FUNCTION public.support_agency_ai_state(p_phone text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k text := right(regexp_replace(coalesce(p_phone,''),'\D','','g'),8); a record;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT id, bool_or(ai_replied_at IS NOT NULL) OVER () AS replied INTO a FROM public.support_agency_alerts
   WHERE phone_key = k AND status <> 'resolvido' AND detected_at > now() - interval '24 hours'
   ORDER BY detected_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('open', false); END IF;
  RETURN jsonb_build_object('open', true, 'id', a.id, 'replied', a.replied);
END $$;
REVOKE ALL ON FUNCTION public.support_agency_ai_state(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_agency_ai_state(text) TO service_role;

CREATE OR REPLACE FUNCTION public.support_agency_ai_replied(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.support_agency_alerts SET ai_replied_at = now() WHERE id = p_id AND ai_replied_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.support_agency_ai_replied(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_agency_ai_replied(uuid) TO service_role;