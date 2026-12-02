DO $$ DECLARE c record; bid uuid; BEGIN
 FOR c IN SELECT id,whatsapp,instagram_handle,ban_reason FROM public.customers WHERE is_banned=true ORDER BY id LOOP
 bid:=public.purchase_ban_save_internal(jsonb_build_object('legacy_id',c.id,'phone',c.whatsapp,'instagram',c.instagram_handle),'outro',coalesce(nullif(btrim(c.ban_reason),''),'Banimento anterior sem motivo registrado'),NULL,'Banimento anterior — autor não registrado','legacy_import');
 INSERT INTO public.customer_purchase_ban_log(ban_id,action,reason,details) VALUES(bid,'legacy_import',coalesce(nullif(btrim(c.ban_reason),''),'Banimento anterior sem motivo registrado'),jsonb_build_object('customer_id',c.id,'historical_actor_unknown',true,'historical_ban_date_unknown',true));
 END LOOP;
END $$;