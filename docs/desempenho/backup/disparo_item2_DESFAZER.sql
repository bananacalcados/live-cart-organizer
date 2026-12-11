-- Backup ANTES do Item 2 do disparo (2026-12-11). Reaplicar este arquivo desfaz tudo.
CREATE OR REPLACE FUNCTION public.wa_conv_on_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
;

CREATE OR REPLACE FUNCTION public.refresh_dispatch_counts(p_dispatch_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
;

DROP TRIGGER IF EXISTS trg_wa_conv_on_insert_mass ON public.whatsapp_messages;
DROP TRIGGER IF EXISTS trg_wa_conv_on_insert ON public.whatsapp_messages;
CREATE TRIGGER trg_wa_conv_on_insert AFTER INSERT ON public.whatsapp_messages FOR EACH ROW EXECUTE FUNCTION wa_conv_on_insert();
DROP TRIGGER IF EXISTS trg_auto_reopen_finished_conversation_on_message ON public.whatsapp_messages;
CREATE TRIGGER trg_auto_reopen_finished_conversation_on_message AFTER INSERT ON public.whatsapp_messages FOR EACH ROW WHEN ((new.source IS DISTINCT FROM 'instagram_backfill'::text)) EXECUTE FUNCTION auto_reopen_finished_conversation_on_message();
DROP TRIGGER IF EXISTS trg_auto_unarchive_conversation ON public.whatsapp_messages;
CREATE TRIGGER trg_auto_unarchive_conversation AFTER INSERT ON public.whatsapp_messages FOR EACH ROW WHEN ((new.source IS DISTINCT FROM 'instagram_backfill'::text)) EXECUTE FUNCTION auto_unarchive_conversation_on_message();
DROP TRIGGER IF EXISTS trg_mark_orders_unread_on_incoming ON public.whatsapp_messages;
CREATE TRIGGER trg_mark_orders_unread_on_incoming AFTER INSERT ON public.whatsapp_messages FOR EACH ROW WHEN ((new.source IS DISTINCT FROM 'instagram_backfill'::text)) EXECUTE FUNCTION mark_orders_unread_on_incoming();
-- Funções novas ficam inofensivas sem os triggers; opcional:
-- DROP FUNCTION IF EXISTS public.wa_conv_on_insert_mass_batch(); DROP FUNCTION IF EXISTS public.dispatch_counts_bump(uuid,uuid[],text);
-- dispatch-worker: git restore --source=031c9fbab supabase/functions/dispatch-worker/index.ts e publicar a função.
