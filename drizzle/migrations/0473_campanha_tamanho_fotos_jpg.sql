-- Fotos no WhatsApp: a API oficial só aceita imagem JPG/PNG (a vitrine usa WEBP). Escolhe e confere a foto que pode ser enviada.
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_jpg(p_product_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT f.url_full
    FROM public.pos_products p
    JOIN public.products_master m ON m.sku_root = p.parent_sku
    JOIN public.product_color_photos f ON f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
   WHERE p.id = p_product_id AND f.url_full ~* '^https://[^ ]+\.(jpe?g|png)$'
   ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_jpg(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_jpg(uuid) TO service_role;

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.campanha_oferta_fotos_reservar(uuid, text)'::regprocedure);
  IF position('campanha_oferta_foto_jpg' IN d) = 0 THEN
    d := replace(d, 'WHERE v.pares_restantes > 0 AND v.imagem IS NOT NULL', 'WHERE v.pares_restantes > 0 AND public.campanha_oferta_foto_jpg(v.product_id) IS NOT NULL');
    d := replace(d, '''imagem'', p.imagem)', '''imagem'', public.campanha_oferta_foto_jpg(p.product_id))');
    IF position('campanha_oferta_foto_jpg(v.product_id)' IN d) = 0 OR position('campanha_oferta_foto_jpg(p.product_id)' IN d) = 0 THEN RAISE EXCEPTION 'reserva das fotos não foi ajustada'; END IF;
    EXECUTE d;
  END IF;
  d := pg_get_functiondef('public.campanha_oferta_foto_conferir(uuid)'::regprocedure);
  IF position('campanha_oferta_foto_jpg' IN d) = 0 THEN
    d := replace(d, 'OR v.imagem IS NULL THEN', 'OR public.campanha_oferta_foto_jpg(f.product_id) IS NULL THEN');
    d := replace(d, '''imagem'', v.imagem)', '''imagem'', public.campanha_oferta_foto_jpg(f.product_id))');
    IF position('campanha_oferta_foto_jpg(f.product_id) IS NULL' IN d) = 0 OR position('''imagem'', public.campanha_oferta_foto_jpg(f.product_id)' IN d) = 0 THEN RAISE EXCEPTION 'conferência da foto não foi ajustada'; END IF;
    EXECUTE d;
  END IF;
END $$;
