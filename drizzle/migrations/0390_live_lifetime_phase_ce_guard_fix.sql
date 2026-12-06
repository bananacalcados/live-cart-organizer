DO $fix$
DECLARE def text;
BEGIN
 SELECT pg_get_functiondef('public.live_registration_lifetime_identify(uuid,text)'::regprocedure) INTO def;
 def:=replace(def,'a:=public.live_selfservice_accesses.* FROM public.live_selfservice_accesses WHERE id=p_access_id;','SELECT * INTO a FROM public.live_selfservice_accesses WHERE id=p_access_id;');
 EXECUTE def;
 SELECT pg_get_functiondef('public.live_registration_lifetime_send_source(uuid)'::regprocedure) INTO def;
 def:=replace(def,'criterion LIKE ''lifetime_%'' AND mode=''button'' OR (mode=''automático'' AND EXISTS(SELECT 1 FROM events e WHERE e.id=o.event_id AND e.self_service_lifetime_registration_enabled))','criterion LIKE ''lifetime_%'' AND (mode=''button'' OR (mode=''automático'' AND EXISTS(SELECT 1 FROM events e WHERE e.id=o.event_id AND e.self_service_lifetime_registration_enabled)))');
 EXECUTE def;
END $fix$;