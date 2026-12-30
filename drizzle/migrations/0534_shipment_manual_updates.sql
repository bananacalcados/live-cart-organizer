-- Atualizações manuais do acompanhamento do pedido (30/12/2026). Só acrescenta: nada de rastreio real, etapa ou entrega muda.

ALTER TABLE public.shipment_simulations ADD COLUMN IF NOT EXISTS shipped_confirmation jsonb;
COMMENT ON COLUMN public.shipment_simulations.shipped_confirmation IS 'Confirmação da equipe de que o pedido saiu da loja sem código de rastreio: {method, by, by_name, at}. Gravada só por shipment_manual_update.';
COMMENT ON COLUMN public.shipment_simulations.incidents IS 'Atualizações manuais do acompanhamento. Novas (v=2): {id,v,type,at,city,state,reason,note,created_by,created_by_name,created_at,updated_*}; antigas: {id,type,at}. Gravar só por shipment_manual_update; incident_type/incident_at espelham a mais recente.';

CREATE TABLE IF NOT EXISTS public.shipment_manual_update_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES public.shipment_simulations(id) ON DELETE CASCADE,
  item_id text,
  action text NOT NULL CHECK (action IN ('criou', 'editou', 'apagou', 'confirmou_saida')),
  actor_id uuid,
  actor_name text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  before jsonb,
  after jsonb
);
CREATE INDEX IF NOT EXISTS idx_shipment_manual_update_log_shipment ON public.shipment_manual_update_log (shipment_id, at DESC);
REVOKE ALL ON public.shipment_manual_update_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shipment_manual_update_log TO authenticated;
GRANT ALL ON public.shipment_manual_update_log TO service_role;
ALTER TABLE public.shipment_manual_update_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Equipe lê o histórico das atualizações" ON public.shipment_manual_update_log;
CREATE POLICY "Equipe lê o histórico das atualizações" ON public.shipment_manual_update_log
  FOR SELECT TO authenticated USING ((SELECT public._exchange_desk_staff((SELECT auth.uid()))));

CREATE OR REPLACE FUNCTION public._shipment_ts(p text) RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $$
BEGIN RETURN p::timestamptz; EXCEPTION WHEN others THEN RETURN NULL; END $$;

CREATE OR REPLACE FUNCTION public._shipment_incidents_sorted(p jsonb) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(jsonb_agg(i.item ORDER BY public._shipment_ts(i.item->>'at') NULLS FIRST, i.item->>'id'), '[]'::jsonb)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END) i(item)
$$;

-- Escrita direta na lista (tela antiga, que regrava a lista inteira): só mexe nos avisos antigos.
-- As atualizações novas e a confirmação de saída só mudam pela função única.
CREATE OR REPLACE FUNCTION public.shipment_incidents_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v jsonb; v_last jsonb;
BEGIN
  IF current_setting('app.shipment_manual_rpc', true) = '1' THEN RETURN NEW; END IF;
  NEW.shipped_confirmation := OLD.shipped_confirmation;
  IF NEW.incidents IS DISTINCT FROM OLD.incidents THEN
    SELECT public._shipment_incidents_sorted(COALESCE(jsonb_agg(x.item), '[]'::jsonb)) INTO v FROM (
      SELECT o.item FROM jsonb_array_elements(CASE WHEN jsonb_typeof(OLD.incidents) = 'array' THEN OLD.incidents ELSE '[]'::jsonb END) o(item)
       WHERE o.item->>'v' = '2'
      UNION ALL
      SELECT jsonb_build_object('id', n.item->>'id', 'type', n.item->>'type', 'at', n.item->>'at')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.incidents) = 'array' THEN NEW.incidents ELSE '[]'::jsonb END) n(item)
       WHERE n.item->>'type' IN ('extraviado', 'atraso_rota', 'cancelado', 'greve_correios', 'conferencia_endereco')
         AND COALESCE(n.item->>'id', '') <> '' AND public._shipment_ts(n.item->>'at') IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(OLD.incidents) = 'array' THEN OLD.incidents ELSE '[]'::jsonb END) o2(item)
                          WHERE o2.item->>'v' = '2' AND o2.item->>'id' = n.item->>'id')
    ) x;
    NEW.incidents := v;
    v_last := v -> (jsonb_array_length(v) - 1);
    NEW.incident_type := v_last->>'type';
    NEW.incident_at := public._shipment_ts(v_last->>'at');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_shipment_incidents_guard ON public.shipment_simulations;
CREATE TRIGGER trg_shipment_incidents_guard BEFORE UPDATE OF incidents, shipped_confirmation ON public.shipment_simulations
  FOR EACH ROW WHEN (OLD.incidents IS DISTINCT FROM NEW.incidents OR OLD.shipped_confirmation IS DISTINCT FROM NEW.shipped_confirmation)
  EXECUTE FUNCTION public.shipment_incidents_guard();

-- Regra de saída: código real de rastreio OU confirmação da equipe; venda cancelada sem código nunca libera.
CREATE OR REPLACE FUNCTION public._shipment_manual_gate(p_shipment_id uuid, p_sale_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'has_code', g.has_code, 'cancelled', g.cancelled, 'confirmed', g.confirmed,
    'released', g.has_code OR (g.confirmed AND NOT g.cancelled),
    'block_reason', CASE WHEN g.has_code OR (g.confirmed AND NOT g.cancelled) THEN NULL WHEN g.cancelled THEN 'cancelada' ELSE 'sem_saida' END)
  FROM (
    SELECT NULLIF(btrim(COALESCE(s.real_tracking_code, '')), '') IS NOT NULL AS has_code,
           s.shipped_confirmation IS NOT NULL AS confirmed,
           EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.id IN (p_sale_id, s.sale_id)
                    AND (ps.status = 'cancelled' OR ps.status_cancelamento::text = 'cancelado')) AS cancelled
      FROM public.shipment_simulations s WHERE s.id = p_shipment_id
  ) g
$$;

CREATE OR REPLACE FUNCTION public._shipment_manual_state(p_shipment_id uuid, p_sale_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public._shipment_manual_gate(s.id, p_sale_id) || jsonb_build_object(
    'shipment_id', s.id, 'tracking_code', s.tracking_code, 'real_tracking_code', s.real_tracking_code, 'fulfillment', s.fulfillment,
    'shipped_confirmation', s.shipped_confirmation,
    'updates', public._shipment_incidents_sorted(s.incidents),
    'cities', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('city', c.city, 'state', c.state) ORDER BY c.city) FROM (
        SELECT DISTINCT ON (lower(q.city)) initcap(lower(q.city)) AS city, q.state FROM (
          SELECT btrim(regexp_replace(l.loc, '\s*[/-]\s*[A-Za-z]{2}\s*$', '')) AS city, upper(substring(l.loc FROM '[/-]\s*([A-Za-z]{2})\s*$')) AS state
            FROM (SELECT COALESCE(e.ev->>'location', e.ev->>'EventLocation', '') AS loc
                    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.real_events) = 'array' THEN s.real_events ELSE '[]'::jsonb END) e(ev)) l
          UNION ALL
          SELECT i.item->>'city', i.item->>'state'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.incidents) = 'array' THEN s.incidents ELSE '[]'::jsonb END) i(item)
        ) q WHERE COALESCE(q.city, '') <> '' AND char_length(q.city) <= 80
        ORDER BY lower(q.city), q.state NULLS LAST
        LIMIT 40
      ) c), '[]'::jsonb),
    'log', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'action', l.action, 'actor_name', l.actor_name, 'at', l.at,
               'type', COALESCE(l.after->>'type', l.before->>'type'), 'city', COALESCE(l.after->>'city', l.before->>'city'),
               'method', l.after->>'method') ORDER BY l.at DESC)
        FROM (SELECT * FROM public.shipment_manual_update_log x WHERE x.shipment_id = s.id ORDER BY x.at DESC LIMIT 100) l), '[]'::jsonb))
  FROM public.shipment_simulations s WHERE s.id = p_shipment_id
$$;

-- Função única: lê, lança, edita e apaga UMA atualização por vez (linha travada), e confirma a saída da loja.
CREATE OR REPLACE FUNCTION public.shipment_manual_update(p_sale_id uuid, p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid uuid := auth.uid(); v_name text;
  s public.shipment_simulations%ROWTYPE; p public.shipment_simulations%ROWTYPE;
  v_guard int := 0; g jsonb; v_released boolean;
  v_list jsonb; v_item jsonb; v_old jsonb; v_last jsonb;
  v_id text; v_type text; v_at timestamptz; v_city text; v_state text; v_note text; v_reason text; v_method text;
  v_now timestamptz := clock_timestamp(); v_iso text;
  c_a CONSTANT text[] := ARRAY['passou_cidade', 'correcao_rota', 'tentativa_entrega', 'atraso_rota', 'extraviado', 'avaria', 'voltando_loja', 'greve_correios'];
  c_b CONSTANT text[] := ARRAY['atraso_separacao', 'produto_reposicao', 'erro_envio', 'conferencia_endereco', 'cancelado'];
  c_uf CONSTANT text[] := ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
BEGIN
  IF NOT COALESCE(public._exchange_desk_staff(v_uid), false) THEN
    RAISE EXCEPTION 'Entre com seu usuário da equipe para atualizar o acompanhamento.' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('get', 'add', 'edit', 'delete', 'confirm_shipped') THEN RAISE EXCEPTION 'Ação inválida.'; END IF;

  SELECT * INTO s FROM public.shipment_simulations WHERE sale_id = p_sale_id;
  WHILE s.merged_into_id IS NOT NULL AND v_guard < 5 LOOP
    SELECT * INTO p FROM public.shipment_simulations WHERE id = s.merged_into_id;
    EXIT WHEN p.id IS NULL;
    s := p; v_guard := v_guard + 1;
  END LOOP;
  IF s.id IS NULL THEN
    IF p_action = 'get' THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'Acompanhamento não encontrado.';
  END IF;
  IF p_action = 'get' THEN RETURN public._shipment_manual_state(s.id, p_sale_id); END IF;

  SELECT * INTO s FROM public.shipment_simulations WHERE id = s.id FOR UPDATE;
  v_name := public._support_agency_actor_name(v_uid);
  g := public._shipment_manual_gate(s.id, p_sale_id);
  v_released := (g->>'released')::boolean;
  v_list := public._shipment_incidents_sorted(s.incidents);
  p_payload := COALESCE(p_payload, '{}'::jsonb);
  PERFORM set_config('app.shipment_manual_rpc', '1', true);

  IF p_action = 'confirm_shipped' THEN
    IF (g->>'has_code')::boolean OR s.shipped_confirmation IS NOT NULL THEN
      PERFORM set_config('app.shipment_manual_rpc', '', true);
      RETURN public._shipment_manual_state(s.id, p_sale_id);
    END IF;
    IF (g->>'cancelled')::boolean THEN RAISE EXCEPTION 'Venda cancelada sem código de rastreio: não dá para confirmar a saída.'; END IF;
    v_method := p_payload->>'method';
    IF v_method IS NULL OR v_method NOT IN ('mototaxi', 'onibus', 'entregador_proprio', 'transportadora_sem_codigo', 'codigo_nao_lancado') THEN
      RAISE EXCEPTION 'Escolha como o pedido foi enviado.';
    END IF;
    v_item := jsonb_build_object('method', v_method, 'by', v_uid, 'by_name', v_name, 'at', v_now);
    UPDATE public.shipment_simulations SET shipped_confirmation = v_item WHERE id = s.id;
    INSERT INTO public.shipment_manual_update_log(shipment_id, action, actor_id, actor_name, at, after) VALUES (s.id, 'confirmou_saida', v_uid, v_name, v_now, v_item);
    PERFORM set_config('app.shipment_manual_rpc', '', true);
    RETURN public._shipment_manual_state(s.id, p_sale_id);
  END IF;

  v_id := NULLIF(p_payload->>'id', '');
  IF p_action IN ('edit', 'delete') THEN
    IF v_id IS NULL THEN RAISE EXCEPTION 'Atualização não informada.'; END IF;
    SELECT i.item INTO v_old FROM jsonb_array_elements(v_list) i(item) WHERE i.item->>'id' = v_id LIMIT 1;
    IF v_old IS NULL THEN
      IF p_action = 'delete' THEN
        PERFORM set_config('app.shipment_manual_rpc', '', true);
        RETURN public._shipment_manual_state(s.id, p_sale_id);
      END IF;
      RAISE EXCEPTION 'Essa atualização já foi apagada por outra pessoa.';
    END IF;
  END IF;

  IF p_action = 'delete' THEN
    SELECT COALESCE(jsonb_agg(i.item), '[]'::jsonb) INTO v_list FROM jsonb_array_elements(v_list) i(item) WHERE i.item->>'id' <> v_id;
    INSERT INTO public.shipment_manual_update_log(shipment_id, item_id, action, actor_id, actor_name, at, before) VALUES (s.id, v_id, 'apagou', v_uid, v_name, v_now, v_old);
  ELSE
    v_type := p_payload->>'type';
    IF v_type IS NULL OR NOT (v_type = ANY (c_a || c_b)) THEN RAISE EXCEPTION 'Escolha o tipo da atualização.'; END IF;
    v_at := public._shipment_ts(p_payload->>'at');
    IF v_at IS NULL THEN RAISE EXCEPTION 'Informe uma data e hora válidas.'; END IF;
    IF v_at > v_now + interval '2 minutes' THEN RAISE EXCEPTION 'A data não pode estar no futuro.'; END IF;
    IF v_at < v_now - interval '2 years' THEN RAISE EXCEPTION 'A data está muito antiga. Confira o ano.'; END IF;
    v_note := NULLIF(btrim(regexp_replace(COALESCE(p_payload->>'note', ''), '[\x01-\x1F\x7F]+', ' ', 'g')), '');
    IF char_length(v_note) > 300 THEN RAISE EXCEPTION 'A observação pode ter no máximo 300 letras.'; END IF;
    v_city := NULLIF(btrim(regexp_replace(COALESCE(p_payload->>'city', ''), '[\x01-\x1F\x7F\s]+', ' ', 'g')), '');
    v_state := NULLIF(upper(btrim(COALESCE(p_payload->>'state', ''))), '');
    IF char_length(v_city) > 80 THEN RAISE EXCEPTION 'O nome da cidade está muito grande.'; END IF;
    IF v_state IS NOT NULL AND NOT (v_state = ANY (c_uf)) THEN RAISE EXCEPTION 'Estado (UF) inválido.'; END IF;
    v_reason := NULL;

    IF v_type = ANY (c_a) THEN
      IF NOT v_released THEN
        -- Aviso antigo desse mesmo tipo pode ter a data e a observação corrigidas; cidade e tipo novo exigem a saída.
        IF p_action = 'edit' AND v_old->>'type' = v_type AND v_city IS NULL THEN
          v_state := NULL;
        ELSE
          RAISE EXCEPTION '%', CASE WHEN (g->>'cancelled')::boolean
            THEN 'Venda cancelada sem código de rastreio: só dá para lançar avisos gerais.'
            ELSE 'Esse tipo só vale para pedido que já saiu da loja. Lance o código de rastreio ou confirme que o pedido saiu.' END;
        END IF;
      END IF;
      IF v_type = 'passou_cidade' AND v_city IS NULL THEN RAISE EXCEPTION 'Informe a cidade por onde o pedido passou.'; END IF;
      IF v_city IS NULL THEN v_state := NULL; END IF;
      IF v_type = 'tentativa_entrega' THEN
        v_reason := p_payload->>'reason';
        IF v_reason IS NULL OR v_reason NOT IN ('ausente', 'endereco_errado', 'recusado', 'outro') THEN RAISE EXCEPTION 'Escolha o motivo da tentativa sem sucesso.'; END IF;
      END IF;
    ELSE
      v_city := NULL; v_state := NULL;
    END IF;

    v_iso := to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    IF p_action = 'add' THEN
      v_id := gen_random_uuid()::text;
      v_item := jsonb_build_object('id', v_id, 'v', 2, 'type', v_type, 'at', v_iso, 'city', v_city, 'state', v_state, 'reason', v_reason, 'note', v_note,
        'created_by', v_uid, 'created_by_name', v_name, 'created_at', v_now);
      v_list := v_list || jsonb_build_array(v_item);
      INSERT INTO public.shipment_manual_update_log(shipment_id, item_id, action, actor_id, actor_name, at, after) VALUES (s.id, v_id, 'criou', v_uid, v_name, v_now, v_item);
    ELSE
      v_item := (v_old - 'city' - 'state' - 'reason' - 'note') || jsonb_build_object('v', 2, 'type', v_type, 'at', v_iso, 'city', v_city, 'state', v_state,
        'reason', v_reason, 'note', v_note, 'updated_by', v_uid, 'updated_by_name', v_name, 'updated_at', v_now);
      SELECT jsonb_agg(CASE WHEN i.item->>'id' = v_id THEN v_item ELSE i.item END) INTO v_list FROM jsonb_array_elements(v_list) i(item);
      INSERT INTO public.shipment_manual_update_log(shipment_id, item_id, action, actor_id, actor_name, at, before, after) VALUES (s.id, v_id, 'editou', v_uid, v_name, v_now, v_old, v_item);
    END IF;
  END IF;

  v_list := public._shipment_incidents_sorted(v_list);
  v_last := v_list -> (jsonb_array_length(v_list) - 1);
  -- Só os três campos do aviso: código, eventos reais, etapa e entrega nunca são tocados aqui.
  UPDATE public.shipment_simulations
     SET incidents = v_list, incident_type = v_last->>'type', incident_at = public._shipment_ts(v_last->>'at')
   WHERE id = s.id;
  PERFORM set_config('app.shipment_manual_rpc', '', true);
  RETURN public._shipment_manual_state(s.id, p_sale_id) || jsonb_build_object('changed_id', v_id);
END $$;

REVOKE ALL ON FUNCTION public._shipment_ts(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._shipment_incidents_sorted(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.shipment_incidents_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._shipment_manual_gate(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._shipment_manual_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shipment_manual_update(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._shipment_ts(text), public._shipment_incidents_sorted(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._shipment_manual_gate(uuid, uuid), public._shipment_manual_state(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.shipment_manual_update(uuid, text, jsonb) TO authenticated, service_role;
