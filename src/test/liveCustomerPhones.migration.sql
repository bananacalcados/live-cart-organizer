-- Telefones da cliente da live: número da conversa + outros números guardados, com troca e exclusão pela equipe.
SET lock_timeout = '3s';
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS other_phones jsonb;

CREATE OR REPLACE FUNCTION public._live_other_phone_add(p_list jsonb, p_phone text, p_source text)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
  SELECT CASE
    WHEN d.v = '' OR coalesce(p_list,'[]'::jsonb) @> jsonb_build_array(jsonb_build_object('phone', d.v)) THEN p_list
    ELSE coalesce(p_list,'[]'::jsonb) || jsonb_build_array(jsonb_build_object('phone', d.v, 'source', p_source, 'at', now()))
  END
  FROM (SELECT regexp_replace(coalesce(p_phone,''),'\D','','g') AS v) d
$function$;
REVOKE ALL ON FUNCTION public._live_other_phone_add(jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._live_other_phone_add(jsonb, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.live_customer_phone_set(p_customer_id uuid, p_phone text, p_order_id uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_new text := regexp_replace(coalesce(p_phone,''),'\D','','g');
  v_old text; v_list jsonb; v_shared text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_module_access(auth.uid(), 'events') THEN
    RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501';
  END IF;
  IF length(v_new) IN (10, 11) THEN v_new := '55' || v_new; END IF;
  IF v_new !~ '^55[1-9][0-9][0-9]{8,9}$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'telefone_invalido'); END IF;
  SELECT regexp_replace(coalesce(c.whatsapp,''),'\D','','g'), coalesce(c.other_phones,'[]'::jsonb) INTO v_old, v_list
    FROM public.customers c WHERE c.id = p_customer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'cliente'); END IF;
  -- O número que vira o da conversa sai da lista de outros; o anterior entra nela.
  SELECT coalesce(jsonb_agg(e ORDER BY ord), '[]'::jsonb) INTO v_list
    FROM jsonb_array_elements(v_list) WITH ORDINALITY x(e, ord) WHERE e->>'phone' <> v_new;
  IF v_old <> v_new THEN v_list := coalesce(public._live_other_phone_add(v_list, v_old, 'anterior'), '[]'::jsonb); END IF;
  UPDATE public.customers SET whatsapp = v_new, other_phones = nullif(v_list, '[]'::jsonb), updated_at = now()
   WHERE id = p_customer_id AND (whatsapp IS DISTINCT FROM v_new OR other_phones IS DISTINCT FROM nullif(v_list, '[]'::jsonb));
  IF p_order_id IS NOT NULL THEN
    UPDATE public.customer_registrations r SET whatsapp = v_new
     WHERE r.order_id = p_order_id AND regexp_replace(coalesce(r.whatsapp,''),'\D','','g') NOT IN (v_new, substr(v_new, 3))
       AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = p_order_id AND o.customer_id = p_customer_id);
  END IF;
  SELECT array_agg(s.instagram_handle) INTO v_shared FROM (
    SELECT c.instagram_handle FROM public.customers c
     WHERE right(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'), 8) = right(v_new, 8) AND c.id <> p_customer_id
     ORDER BY c.updated_at DESC LIMIT 3) s;
  RETURN jsonb_build_object('ok', true, 'phone', v_new, 'previous', nullif(v_old, ''), 'other_phones', v_list, 'shared_with', coalesce(to_jsonb(v_shared), '[]'::jsonb));
END $function$;
REVOKE ALL ON FUNCTION public.live_customer_phone_set(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_customer_phone_set(uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.live_customer_phone_remove(p_customer_id uuid, p_phone text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_phone text := regexp_replace(coalesce(p_phone,''),'\D','','g'); v_list jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_module_access(auth.uid(), 'events') THEN
    RAISE EXCEPTION 'Acesso restrito à equipe da live' USING ERRCODE = '42501';
  END IF;
  IF length(v_phone) IN (10, 11) THEN v_phone := '55' || v_phone; END IF;
  SELECT coalesce(c.other_phones,'[]'::jsonb) INTO v_list FROM public.customers c WHERE c.id = p_customer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'cliente'); END IF;
  SELECT coalesce(jsonb_agg(e ORDER BY ord), '[]'::jsonb) INTO v_list
    FROM jsonb_array_elements(v_list) WITH ORDINALITY x(e, ord) WHERE e->>'phone' <> v_phone;
  UPDATE public.customers SET other_phones = nullif(v_list, '[]'::jsonb), updated_at = now()
   WHERE id = p_customer_id AND other_phones IS DISTINCT FROM nullif(v_list, '[]'::jsonb);
  RETURN jsonb_build_object('ok', true, 'other_phones', v_list);
END $function$;
REVOKE ALL ON FUNCTION public.live_customer_phone_remove(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_customer_phone_remove(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.selfservice_confirmation_order_ids(p_access_id uuid, p_phone text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_acc public.live_selfservice_accesses%ROWTYPE;
  v_key text:=public.event_phone_key(p_phone);
  v_entered_key text;
  v_original uuid[];
  v_keep uuid[];
  v_ig uuid[];
BEGIN
  SELECT * INTO v_acc FROM public.live_selfservice_accesses WHERE id=p_access_id;
  IF v_acc.id IS NULL THEN RETURN '{}'; END IF;
  v_original:=coalesce(v_acc.order_ids,'{}');
  v_entered_key:=public.event_phone_key(v_acc.entered_phone);

  SELECT array_agg(o.id ORDER BY o.created_at,o.id) INTO v_keep
  FROM public.orders o
  JOIN public.customers c ON c.id=o.customer_id
  WHERE o.id=ANY(v_original) AND o.event_id=v_acc.event_id
    AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL
    AND jsonb_array_length(CASE WHEN jsonb_typeof(o.products)='array' THEN o.products ELSE '[]'::jsonb END)>0
    AND (public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g')) IS NULL
         OR public.ig_handle_norm(regexp_replace(coalesce(c.instagram_handle,''),'\s','','g')) IS NULL
         OR public.ig_handle_norm(regexp_replace(coalesce(c.instagram_handle,''),'\s','','g'))=public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g')))
    AND (public.event_phone_key(c.whatsapp)=v_key
         OR (public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g')) IS NOT NULL
             AND public.ig_handle_norm(regexp_replace(coalesce(c.instagram_handle,''),'\s','','g'))=public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g')))
         OR (v_key IS NOT DISTINCT FROM v_entered_key AND nullif(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),'') IS NULL)
         -- Telefone digitado errado no cadastro (23/12/2026): o pedido só recebeu esse número porque
         -- este mesmo cadastro foi ligado a ele pelo final informado na live. Se quem mandou o código
         -- tem esse mesmo final, o pedido continua dela e passa a usar o número que realmente enviou.
         OR (v_acc.metadata ? 'autolink_last4_at'
             AND public.event_phone_key(c.whatsapp)=v_entered_key
             AND o.phone_last4=right(regexp_replace(coalesce(p_phone,''),'\D','','g'),4)
             AND NOT EXISTS (
               SELECT 1 FROM public.live_selfservice_accesses other
               WHERE other.event_id=v_acc.event_id AND other.id<>v_acc.id
                 AND other.whatsapp_confirmed_at IS NOT NULL AND other.order_ids @> ARRAY[o.id]
                 AND other.confirmed_phone_key IS DISTINCT FROM v_key)));

  IF coalesce(array_length(v_keep,1),0)>0 THEN RETURN v_keep; END IF;

  -- Ambiguous/empty initial match: Instagram is the second independent proof.
  -- Do not claim an order already confirmed by a different phone in another access.
  SELECT array_agg(o.id ORDER BY o.created_at,o.id) INTO v_ig
  FROM public.orders o
  JOIN public.customers c ON c.id=o.customer_id
  WHERE o.event_id=v_acc.event_id
    AND public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g')) IS NOT NULL
    AND public.ig_handle_norm(regexp_replace(coalesce(c.instagram_handle,''),'\s','','g'))=public.ig_handle_norm(regexp_replace(coalesce(v_acc.instagram,''),'\s','','g'))
    AND o.stage<>'cancelled' AND o.merged_into_order_id IS NULL
    AND jsonb_array_length(CASE WHEN jsonb_typeof(o.products)='array' THEN o.products ELSE '[]'::jsonb END)>0
    AND (nullif(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),'') IS NULL OR public.event_phone_key(c.whatsapp)=v_key)
    AND NOT EXISTS (
      SELECT 1 FROM public.live_selfservice_accesses other
      WHERE other.event_id=v_acc.event_id AND other.id<>v_acc.id
        AND other.whatsapp_confirmed_at IS NOT NULL AND other.order_ids @> ARRAY[o.id]
        AND other.confirmed_phone_key IS DISTINCT FROM v_key
    );
  RETURN coalesce(v_ig,'{}');
END $function$;

-- Confirmação por outro número: o número digitado no cadastro fica guardado em "outros telefones".
DO $do$
DECLARE
  v_def text;
  v_old text := $q$UPDATE public.customers c SET whatsapp=v_digits,updated_at=now() FROM public.orders o WHERE o.id=ANY(v_acc.order_ids) AND c.id=o.customer_id AND regexp_replace(coalesce(c.whatsapp,''),'\D','','g') IS DISTINCT FROM v_digits;$q$;
  v_new text := $q$UPDATE public.customers c SET other_phones=public._live_other_phone_add(c.other_phones,c.whatsapp,'cadastro'),whatsapp=v_digits,updated_at=now() FROM public.orders o WHERE o.id=ANY(v_acc.order_ids) AND c.id=o.customer_id AND regexp_replace(coalesce(c.whatsapp,''),'\D','','g') IS DISTINCT FROM v_digits;$q$;
BEGIN
  v_def := pg_get_functiondef('public.live_selfservice_match_incoming()'::regprocedure);
  IF position(v_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'trecho da confirmação não encontrado'; END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $do$;
