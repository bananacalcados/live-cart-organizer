SET LOCAL lock_timeout = '5s';
DROP TRIGGER trg_wa_conv_on_insert ON public.whatsapp_messages;
CREATE TRIGGER trg_wa_conv_on_insert AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
  WHEN (NOT (COALESCE(new.is_mass_dispatch, false) AND (new.direction)::text = 'outgoing'))
  EXECUTE FUNCTION wa_conv_on_insert();
CREATE TRIGGER trg_wa_conv_on_insert_mass AFTER INSERT ON public.whatsapp_messages
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION wa_conv_on_insert_mass_batch();

DROP TRIGGER trg_auto_reopen_finished_conversation_on_message ON public.whatsapp_messages;
CREATE TRIGGER trg_auto_reopen_finished_conversation_on_message AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
  WHEN (((new.direction)::text = 'incoming'::text) AND (new.source IS DISTINCT FROM 'instagram_backfill'::text))
  EXECUTE FUNCTION auto_reopen_finished_conversation_on_message();
DROP TRIGGER trg_auto_unarchive_conversation ON public.whatsapp_messages;
CREATE TRIGGER trg_auto_unarchive_conversation AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
  WHEN (((new.direction)::text = 'incoming'::text) AND (new.source IS DISTINCT FROM 'instagram_backfill'::text))
  EXECUTE FUNCTION auto_unarchive_conversation_on_message();
DROP TRIGGER trg_mark_orders_unread_on_incoming ON public.whatsapp_messages;
CREATE TRIGGER trg_mark_orders_unread_on_incoming AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
  WHEN (((new.direction)::text = 'incoming'::text) AND (new.source IS DISTINCT FROM 'instagram_backfill'::text))
  EXECUTE FUNCTION mark_orders_unread_on_incoming();