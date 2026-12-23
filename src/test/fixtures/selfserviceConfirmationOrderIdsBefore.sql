-- Cópia fiel da produção em 23/12/2026, antes da correção.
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
         OR (v_key IS NOT DISTINCT FROM v_entered_key AND nullif(regexp_replace(coalesce(c.whatsapp,''),'\D','','g'),'') IS NULL));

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
