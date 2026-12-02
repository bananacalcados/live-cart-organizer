DO $$ DECLARE d text; BEGIN
 d:=pg_get_functiondef('public.purchase_ban_save_internal(jsonb,text,text,uuid,text,text)'::regprocedure);
 d:=replace(d,'SELECT (value)::uuid INTO uid','SELECT (k.value)::uuid INTO uid');
 d:=replace(d,'SELECT (value)::uuid          INTO uid','SELECT (k.value)::uuid          INTO uid');
 d:=regexp_replace(d,'SELECT \(value\)::uuid\s+INTO uid','SELECT (k.value)::uuid INTO uid');
 d:=replace(d,'SELECT b.id INTO bid','PERFORM pg_advisory_xact_lock(hashtextextended(k.kind||'':''||k.value,773)) FROM (SELECT DISTINCT k.kind,k.value FROM jsonb_array_elements(identities) x CROSS JOIN LATERAL public.purchase_ban_keys(x) k ORDER BY k.kind,k.value) k; SELECT b.id INTO bid'); EXECUTE d;
END $$;