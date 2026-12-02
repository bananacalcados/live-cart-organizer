\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE TABLE public.product_color_codes(master_id uuid, color text, color_key text, code text);
CREATE TABLE public.product_color_photos(master_id uuid, color_key text, url_medium text, position int, created_at timestamptz default now());
CREATE OR REPLACE FUNCTION public.photo_color_slug(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN s ~ '^[a-z0-9][a-z0-9_-]{0,59}$' THEN s ELSE 'sem-cor' END
  FROM (SELECT regexp_replace(left(regexp_replace(regexp_replace(regexp_replace(
    lower(translate(coalesce(trim(p),''),
      'áàâãäåéèêëíìîïóòôõöúùûüçñýÿÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑÝ',
      'aaaaaaeeeeiiiiooooouuuucnyyAAAAAAEEEEIIIIOOOOOUUUUCNY')),
    '[^a-z0-9_-]+','-','g'),'-+','-','g'),'^[-_]+',''),60),'-+$','') AS s) x
$$;
CREATE OR REPLACE FUNCTION public.erp_photo_color_key(p_master uuid, p_color text)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  SELECT public.photo_color_slug(coalesce(
    (SELECT nullif(trim(cc.color_key),'') FROM public.product_color_codes cc
      WHERE cc.master_id = p_master AND lower(trim(cc.color)) = lower(trim(p_color)) AND cc.color_key IS NOT NULL LIMIT 1),
    p_color))
$f$;
-- Mesma escolha de foto usada pelas buscas: cor normalizada primeiro, depois "geral", menor posição.
CREATE FUNCTION pick(m uuid, c text) RETURNS text LANGUAGE sql AS $$
  SELECT f.url_medium FROM public.product_color_photos f WHERE f.master_id=m AND f.color_key IN (public.erp_photo_color_key(m,c),'geral')
  ORDER BY (f.color_key=public.erp_photo_color_key(m,c)) DESC, f.position, f.created_at LIMIT 1 $$;
INSERT INTO public.product_color_codes VALUES ('00000000-0000-0000-0000-000000000001','Branco/Marinho','branco/marinho','T220');
INSERT INTO public.product_color_photos(master_id,color_key,url_medium,position) VALUES
 ('00000000-0000-0000-0000-000000000001','geral','capa',0),
 ('00000000-0000-0000-0000-000000000001','branco-marinho','bm1',1),
 ('00000000-0000-0000-0000-000000000001','branco-marinho','bm0',0),
 ('00000000-0000-0000-0000-000000000001','cafe-acucar','cafe',0);
SELECT 'RESULT_JSON:' || json_build_object(
  'com_foto', pick('00000000-0000-0000-0000-000000000001','Branco/Marinho'),
  'sem_foto', pick('00000000-0000-0000-0000-000000000001','Preto'),
  'acento', pick('00000000-0000-0000-0000-000000000001',' CAFÉ Açúcar '),
  'slug', public.erp_photo_color_key('00000000-0000-0000-0000-000000000001','BRANCO/MARINHO'))::text;
ROLLBACK;
