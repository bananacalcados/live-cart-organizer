INSERT INTO public._backup_function_defs(name, saved_at, def) VALUES
 ('wa_conv_on_update@2026-12-11', now(), pg_get_functiondef('public.wa_conv_on_update'::regproc)),
 ('wa_conv_reconcile@2026-12-11', now(), pg_get_functiondef('public.wa_conv_reconcile'::regproc));
CREATE TEMP TABLE _r(ver text, caso text, gravou boolean, estado text) ON COMMIT DROP;
DO $do$
DECLARE
  P text := '000000000099'; Z uuid := '00000000-0000-0000-0000-000000000000';
  m1 uuid := gen_random_uuid(); m2 uuid := gen_random_uuid();
  t0 tid; t1 tid; u int; ls text; lm text; res text[]; v_ver text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE phone = P) THEN RAISE EXCEPTION 'telefone de teste existe'; END IF;
  FOREACH v_ver IN ARRAY ARRAY['atual','nova'] LOOP
  
  BEGIN
    IF v_ver = 'nova' THEN EXECUTE $q$CREATE OR REPLACE FUNCTION public.wa_conv_on_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_unread integer;
  v_new_unread integer;
  v_delta integer;
BEGIN
  -- Mudanças estruturais (telefone/instância/data/direção/mass): recalcula do zero.
  IF NEW.phone IS DISTINCT FROM OLD.phone
     OR NEW.whatsapp_number_id IS DISTINCT FROM OLD.whatsapp_number_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.direction IS DISTINCT FROM OLD.direction
     OR NEW.is_mass_dispatch IS DISTINCT FROM OLD.is_mass_dispatch THEN
    PERFORM public.wa_conv_rebuild(OLD.phone::text, OLD.whatsapp_number_id);
    IF NEW.phone IS DISTINCT FROM OLD.phone OR NEW.whatsapp_number_id IS DISTINCT FROM OLD.whatsapp_number_id THEN
      PERFORM public.wa_conv_rebuild(NEW.phone::text, NEW.whatsapp_number_id);
    END IF;
    RETURN NEW;
  END IF;

  v_old_unread := CASE WHEN OLD.direction::text = 'incoming' AND (OLD.status IS NULL OR OLD.status::text <> 'read') THEN 1 ELSE 0 END;
  v_new_unread := CASE WHEN NEW.direction::text = 'incoming' AND (NEW.status IS NULL OR NEW.status::text <> 'read') THEN 1 ELSE 0 END;
  v_delta := v_new_unread - v_old_unread;

  IF v_delta <> 0
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.message IS DISTINCT FROM OLD.message THEN
    UPDATE public.whatsapp_conversations c SET
      unread_count = GREATEST(0, c.unread_count + v_delta),
      last_status = CASE WHEN c.last_message_id = NEW.id THEN NEW.status::text ELSE c.last_status END,
      last_message = CASE WHEN c.last_message_id = NEW.id THEN NEW.message ELSE c.last_message END,
      nm_last_status = CASE WHEN c.nm_last_message_id = NEW.id THEN NEW.status::text ELSE c.nm_last_status END,
      nm_last_message = CASE WHEN c.nm_last_message_id = NEW.id THEN NEW.message ELSE c.nm_last_message END,
      updated_at = now()
    WHERE c.phone = NEW.phone::text
      AND c.instance_key = COALESCE(NEW.whatsapp_number_id, '00000000-0000-0000-0000-000000000000'::uuid)
      -- Só grava quando muda não lida ou a mensagem é a última da conversa (etapa 1, 11/12/2026).
      AND (v_delta <> 0 OR c.last_message_id = NEW.id OR c.nm_last_message_id = NEW.id);
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'wa_conv_on_update failed: %', SQLERRM;
  RETURN NEW;
END;
$function$$q$; END IF;
    INSERT INTO public.whatsapp_messages(id, phone, message, direction, status, created_at, source, whatsapp_number_id)
    VALUES (m1, P, 'antiga', 'incoming', 'delivered', now() - interval '10 minutes', 'instagram_backfill', NULL),
           (m2, P, 'ultima', 'incoming', 'delivered', now() - interval '5 minutes', 'instagram_backfill', NULL);
    SELECT ctid INTO t0 FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    -- 1) status de mensagem antiga, sem mudar não lida
    UPDATE public.whatsapp_messages SET status = 'sent' WHERE id = m1;
    SELECT ctid, unread_count, last_status, last_message INTO t1, u, ls, lm FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    INSERT INTO _r VALUES (v_ver, '1 status antiga', t1 <> t0, format('unread=%s last_status=%s', u, ls)); t0 := t1;
    -- 2) status da última
    UPDATE public.whatsapp_messages SET status = 'played' WHERE id = m2;
    SELECT ctid, unread_count, last_status, last_message INTO t1, u, ls, lm FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    INSERT INTO _r VALUES (v_ver, '2 status ultima', t1 <> t0, format('unread=%s last_status=%s', u, ls)); t0 := t1;
    -- 3) marcar antiga como lida (muda não lida)
    UPDATE public.whatsapp_messages SET status = 'read' WHERE id = m1;
    SELECT ctid, unread_count, last_status, last_message INTO t1, u, ls, lm FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    INSERT INTO _r VALUES (v_ver, '3 lida antiga (unread)', t1 <> t0, format('unread=%s last_status=%s', u, ls)); t0 := t1;
    -- 4) edição de texto da última
    UPDATE public.whatsapp_messages SET message = 'ultima editada' WHERE id = m2;
    SELECT ctid, unread_count, last_status, last_message INTO t1, u, ls, lm FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    INSERT INTO _r VALUES (v_ver, '4 texto ultima', t1 <> t0, format('unread=%s last_message=%s', u, lm)); t0 := t1;
    -- 5) edição de texto da antiga
    UPDATE public.whatsapp_messages SET message = 'antiga editada' WHERE id = m1;
    SELECT ctid, unread_count, last_status, last_message INTO t1, u, ls, lm FROM public.whatsapp_conversations WHERE phone = P AND instance_key = Z;
    INSERT INTO _r VALUES (v_ver, '5 texto antiga', t1 <> t0, format('unread=%s last_message=%s', u, lm));
    SELECT array_agg(row(ver, caso, gravou, estado)::text ORDER BY caso) INTO res FROM _r WHERE ver = v_ver;
    RAISE EXCEPTION 'rollback_teste';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'rollback_teste' THEN RAISE; END IF;
  END;
  INSERT INTO public._perf_equiv_check(label, note) SELECT 'on_update '||v_ver, x FROM unnest(res) x;

  END LOOP;
  IF EXISTS (SELECT 1 FROM public.whatsapp_messages WHERE phone = P) OR EXISTS (SELECT 1 FROM public.whatsapp_conversations WHERE phone = P) THEN RAISE EXCEPTION 'sobrou dado de teste'; END IF;
END $do$;
