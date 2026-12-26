SET LOCAL lock_timeout = '3s';

-- O cadastro reaproveitado (vitalício/1 toque) manda "já fiz meu cadastro nesta live #CODE";
-- o gatilho só reconhecia "já preenchi meu cadastro #CODE" e a confirmação nunca rodava.
-- A função continua exigindo um código pendente exato, então o filtro pode ser mais amplo.
DROP TRIGGER IF EXISTS trg_live_selfservice_match_incoming ON public.whatsapp_messages;
CREATE TRIGGER trg_live_selfservice_match_incoming
AFTER INSERT ON public.whatsapp_messages
FOR EACH ROW
WHEN (NEW.direction = 'incoming'
  AND NEW.message LIKE '%cadastro%#%'
  AND NEW.source IS DISTINCT FROM 'instagram_backfill')
EXECUTE FUNCTION public.live_selfservice_match_incoming();