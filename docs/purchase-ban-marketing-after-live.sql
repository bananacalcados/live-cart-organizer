-- Prepared only. Apply through the migration tool AFTER the live ends.
-- No provider writes, no messages, no deletion of customers/orders/groups.
-- Existing audience rules and frozen Meta definitions remain unchanged.
DO $$
DECLARE f text; d text; anchor text; replacement text;
BEGIN
 FOR f IN SELECT unnest(ARRAY['public.list_campaign_audience(jsonb,integer,integer)','public.count_campaign_audience(jsonb)']) LOOP
  d:=pg_get_functiondef(f::regprocedure);
  anchor:='AND COALESCE(cv.opt_out_mass_dispatch, false) = false';
  replacement:=anchor||E'\n AND NOT EXISTS (SELECT 1 FROM public.customer_purchase_ban_identifiers bi JOIN public.customer_purchase_bans bb ON bb.id=bi.ban_id AND bb.active WHERE (bi.kind=''phone'' AND bi.value=cv.phone_suffix8) OR (bi.kind=''unified_id'' AND bi.value=cv.id::text))';
  IF position(anchor IN d)=0 THEN RAISE EXCEPTION 'Audience anchor changed: %',f; END IF;
  EXECUTE replace(d,anchor,replacement);
 END LOOP;
 d:=pg_get_functiondef('public.meta_audience_refresh_candidates(uuid)'::regprocedure);
 anchor:='SELECT p_definition_id, key, ph, em, full_name, city, state, zip FROM _k;';
 replacement:='SELECT p_definition_id, key, ph, em, full_name, city, state, zip FROM _k WHERE NOT EXISTS (SELECT 1 FROM public.customer_purchase_ban_identifiers bi JOIN public.customer_purchase_bans bb ON bb.id=bi.ban_id AND bb.active WHERE (bi.kind=''phone'' AND bi.value=right(_k.ph,8)) OR (bi.kind=''email'' AND bi.value=lower(_k.em)));';
 IF position(anchor IN d)=0 THEN RAISE EXCEPTION 'Meta audience anchor changed'; END IF;
 EXECUTE replace(d,anchor,replacement);
END $$;