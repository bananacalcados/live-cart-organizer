-- Expedição (18/12/2026): aviso de atenção no cartão do pedido.
-- O texto fica em pos_sales.shipping_notes. Só administrador escreve, edita ou limpa por aqui, e cada mudança
-- guarda quem fez, quando e o texto anterior em pos_expedition_events (kind = 'shipping_note').
ALTER TABLE public.pos_expedition_events DROP CONSTRAINT IF EXISTS pos_expedition_events_kind_check;
ALTER TABLE public.pos_expedition_events ADD CONSTRAINT pos_expedition_events_kind_check
  CHECK (kind = ANY (ARRAY['partial_shipment'::text, 'reopen'::text, 'shipping_note'::text]));

CREATE OR REPLACE FUNCTION public.expedition_set_shipping_note(p_sale_id uuid, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_new text := nullif(btrim(coalesce(p_note, '')), '');
  v_old text;
  v_name text;
  v_action text;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Só administrador pode escrever, editar ou limpar o aviso do envio';
  END IF;
  IF length(v_new) > 2000 THEN RAISE EXCEPTION 'O aviso pode ter no máximo 2000 caracteres'; END IF;
  SELECT s.shipping_notes INTO v_old FROM public.pos_sales s WHERE s.id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;
  v_old := nullif(btrim(coalesce(v_old, '')), '');
  IF v_old IS NOT DISTINCT FROM v_new THEN RETURN jsonb_build_object('changed', false); END IF;
  UPDATE public.pos_sales SET shipping_notes = v_new WHERE id = p_sale_id;
  SELECT nullif(btrim(pr.display_name), '') INTO v_name FROM public.profiles pr WHERE pr.user_id = v_uid LIMIT 1;
  v_action := CASE WHEN v_new IS NULL THEN 'cleared' WHEN v_old IS NULL THEN 'written' ELSE 'edited' END;
  INSERT INTO public.pos_expedition_events(sale_id, kind, details, created_by)
  VALUES (p_sale_id, 'shipping_note', jsonb_build_object('action', v_action, 'before', v_old, 'after', v_new, 'by_name', v_name), v_uid);
  RETURN jsonb_build_object('changed', true, 'action', v_action);
END $function$;
REVOKE ALL ON FUNCTION public.expedition_set_shipping_note(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expedition_set_shipping_note(uuid, text) TO authenticated;
