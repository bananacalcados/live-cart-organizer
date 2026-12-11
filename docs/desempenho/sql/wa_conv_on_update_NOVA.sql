CREATE OR REPLACE FUNCTION public.wa_conv_on_update()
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
$function$

