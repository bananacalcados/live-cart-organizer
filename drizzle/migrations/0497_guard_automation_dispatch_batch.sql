CREATE OR REPLACE FUNCTION public.guard_automation_dispatch_batch(
  p_flow_id uuid,
  p_phones text[],
  p_tipo_comunicacao text,
  p_provider text DEFAULT 'uazapi',
  p_template_category text DEFAULT 'default'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_shadow boolean;
  v_cat text := COALESCE(lower(p_template_category), 'default');
  v_cost numeric;
  v_phone text;
  v_uid uuid;
  v_map jsonb := '{}'::jsonb;      -- telefone -> unified_id
  v_cands jsonb := '[]'::jsonb;
  v_seen uuid[] := '{}';
  v_res jsonb := '{}'::jsonb;      -- unified_id -> resultado
  v_out jsonb := '{}'::jsonb;      -- telefone -> resultado
  v_row record;
BEGIN
  IF p_flow_id IS NULL THEN
    RAISE EXCEPTION 'p_flow_id obrigatório';
  END IF;
  IF COALESCE(array_length(p_phones, 1), 0) > 200 THEN
    RAISE EXCEPTION 'máximo de 200 telefones por chamada';
  END IF;

  SELECT COALESCE(shadow_mode, true) INTO v_shadow
    FROM public.automation_flows WHERE id = p_flow_id;
  v_cost := public.get_provider_cost(p_provider, v_cat);

  FOREACH v_phone IN ARRAY COALESCE(p_phones, '{}'::text[]) LOOP
    IF v_phone IS NULL OR v_map ? v_phone THEN CONTINUE; END IF;
    v_uid := public.resolve_or_create_unified_customer(v_phone, NULL);
    v_map := v_map || jsonb_build_object(v_phone, v_uid);
    IF v_uid IS NOT NULL AND NOT (v_uid = ANY (v_seen)) THEN
      v_seen := v_seen || v_uid;
      v_cands := v_cands || jsonb_build_object('unified_id', v_uid, 'phone', v_phone);
    END IF;
  END LOOP;

  IF jsonb_array_length(v_cands) > 0 THEN
    FOR v_row IN
      SELECT * FROM public.check_touch_quota(v_cands, p_tipo_comunicacao, p_provider, NULL)
    LOOP
      v_res := v_res || jsonb_build_object(v_row.unified_id::text, jsonb_build_object(
        'eligible', COALESCE(v_row.eligible, false),
        'reason', COALESCE(v_row.reason, 'sem_dado'),
        'toques_no_mes', COALESCE(v_row.toques_no_mes, 0),
        'classificacao', COALESCE(v_row.classificacao, 'sem_classificacao')
      ));
    END LOOP;
  END IF;

  FOR v_phone IN SELECT jsonb_object_keys(v_map) LOOP
    v_uid := NULLIF(v_map->>v_phone, '')::uuid;
    v_out := v_out || jsonb_build_object(v_phone,
      CASE WHEN v_uid IS NULL THEN
        jsonb_build_object('eligible', false, 'reason', 'sem_telefone_valido', 'unified_id', NULL)
      ELSE
        COALESCE(v_res->(v_uid::text),
          jsonb_build_object('eligible', false, 'reason', 'sem_dado', 'toques_no_mes', 0, 'classificacao', 'sem_classificacao'))
        || jsonb_build_object('unified_id', v_uid)
      END
      || jsonb_build_object('shadow_mode', v_shadow, 'template_category', v_cat, 'unit_cost_brl', v_cost, 'provider', p_provider)
    );
  END LOOP;

  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_automation_dispatch_batch(uuid, text[], text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_automation_dispatch_batch(uuid, text[], text, text, text) TO service_role;