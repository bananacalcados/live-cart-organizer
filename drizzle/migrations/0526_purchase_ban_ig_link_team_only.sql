DROP POLICY "Equipe gerencia vínculos IG" ON public.instagram_customer_links;
CREATE POLICY "Equipe gerencia vínculos IG" ON public.instagram_customer_links FOR ALL TO authenticated
 USING ((SELECT public.is_team_member(auth.uid()))) WITH CHECK ((SELECT public.is_team_member(auth.uid())));

CREATE OR REPLACE FUNCTION public.purchase_ban_inherit_ig_customer_link()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE p jsonb; bid uuid; b record; added int;
BEGIN
 IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RETURN NEW; END IF;
 p:=jsonb_strip_nulls(jsonb_build_object('phone',NEW.phone,'ig_user_id',CASE WHEN NEW.ig_user_id LIKE 'manual:%' THEN NULL ELSE NEW.ig_user_id END,'username',NEW.username_norm,'unified_id',NEW.customer_id));
 bid:=coalesce(public.purchase_ban_find(p),(SELECT f.id FROM jsonb_array_elements(public.purchase_ban_ig_links(p)) x CROSS JOIN LATERAL (SELECT public.purchase_ban_find(x) id) f WHERE f.id IS NOT NULL LIMIT 1));
 IF bid IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO b FROM public.customer_purchase_bans WHERE id=bid;
 INSERT INTO public.customer_purchase_ban_identifiers(ban_id,kind,value) SELECT DISTINCT bid,k.kind,k.value FROM jsonb_array_elements(public.purchase_ban_identities(p)) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS added=ROW_COUNT;
 IF added>0 THEN INSERT INTO public.customer_purchase_ban_log(ban_id,action,reason,details) VALUES(bid,'identifier_inherited',b.reason,jsonb_build_object('source','instagram_customer_links','row_id',NEW.id,'count',added)); END IF;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.purchase_ban_inherit_ig_customer_link() FROM PUBLIC, anon, authenticated;