CREATE OR REPLACE FUNCTION public.erp_photo_color_key(p_master uuid, p_color text)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT public.photo_color_slug(coalesce(
    (SELECT nullif(trim(cc.color_key),'') FROM public.product_color_codes cc
      WHERE cc.master_id = p_master AND lower(trim(cc.color)) = lower(trim(p_color)) AND cc.color_key IS NOT NULL LIMIT 1),
    p_color))
$f$;
REVOKE ALL ON FUNCTION public.erp_photo_color_key(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_photo_color_key(uuid,text) TO authenticated, service_role;

DO $do$
DECLARE d text; n text; fn text;
  pat text := 'coalesce\(\(SELECT (\w+)\.color_key\s+FROM public\.product_color_codes \1\s+WHERE \1\.master_id\s*=\s*(\w+)\.master_id AND lower\(trim\(\1\.color\)\)\s*=\s*lower\(trim\(\2\.color\)\)\s+AND \1\.color_key IS NOT NULL LIMIT 1\),\s*public\.photo_color_slug\(\2\.color\)\)';
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.erp_catalog_search(text,text[],integer,integer)','public.erp_catalog_public_items(uuid[])','public.pos_item_photos(text[])'] LOOP
    d := pg_get_functiondef(fn::regprocedure);
    n := regexp_replace(d, pat, 'public.erp_photo_color_key(\2.master_id, \2.color)', 'g');
    IF n = d THEN RAISE EXCEPTION 'pattern not found in %', fn; END IF;
    EXECUTE n;
  END LOOP;
END $do$;