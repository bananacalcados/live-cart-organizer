-- Campanha por tamanho: foto gerada por IA só existe em WEBP (a API oficial não aceita). Passa a valer a cópia JPG
-- já guardada (whatsapp-media/catalog-jpg/<id>.jpg, a mesma do envio pelo chat). Sem cópia, o produto segue de fora.
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_jpg(p_product_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT x.u
    FROM public.pos_products p
    JOIN public.products_master m ON m.sku_root = p.parent_sku
    JOIN public.product_color_photos f ON f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
    CROSS JOIN LATERAL (SELECT lower(substring(f.url_full from '(?i)/([0-9a-f]{32})_[a-z]+\.webp$')) AS foto_id) w
    CROSS JOIN LATERAL (SELECT CASE
        WHEN f.url_full ~* '^https://[^ ]+\.(jpe?g|png)$' THEN f.url_full
        WHEN w.foto_id IS NOT NULL AND EXISTS (SELECT 1 FROM storage.objects o
               WHERE o.bucket_id = 'whatsapp-media' AND o.name = 'catalog-jpg/' || w.foto_id || '.jpg')
          THEN 'https://tqxhcyuxgqbzqwoidpie.supabase.co/storage/v1/object/public/whatsapp-media/catalog-jpg/' || w.foto_id || '.jpg'
      END AS u) x
   WHERE p.id = p_product_id AND x.u IS NOT NULL
   ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_jpg(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_jpg(uuid) TO service_role;

-- Foto WEBP que ainda precisa de cópia (só para a prévia pedir a cópia ao navegador do administrador).
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_webp(p_product_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT f.url_full
    FROM public.pos_products p
    JOIN public.products_master m ON m.sku_root = p.parent_sku
    JOIN public.product_color_photos f ON f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
   WHERE p.id = p_product_id AND f.url_full ~* '^https://[^ ]+/[0-9a-f]{32}_[a-z]+\.webp$'
   ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_webp(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_webp(uuid) TO service_role;

-- Prévia: mesma escolha de antes + lista (até 60) das fotos de IA sem cópia, para a tela preparar. Continua sem gravar nada.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_previa(p_id uuid, p_size text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_size text; v_slug text; v_fotos jsonb; v_total integer; v_sem jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  v_size := COALESCE(NULLIF(p_size, ''), r.tamanhos[1]);
  IF v_size IS NULL OR NOT (v_size = ANY (r.tamanhos)) THEN RAISE EXCEPTION 'Número fora da campanha.'; END IF;
  SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = r.event_id;

  WITH todos AS MATERIALIZED (
    SELECT v.*, public.campanha_oferta_foto_jpg(v.product_id) AS jpg
      FROM public.campanha_vitrine_itens(r.event_id, v_size, 200, 0) v
     WHERE v.pares_restantes > 0
  ), cand AS (
    SELECT t.*, row_number() OVER (PARTITION BY COALESCE(t.master_id::text, t.product_id::text) ORDER BY t.desconto_pct DESC, t.product_id) AS rn
      FROM todos t WHERE t.jpg IS NOT NULL
  ), pick AS (
    SELECT c.*, row_number() OVER (ORDER BY c.rn, c.desconto_pct DESC, c.product_id) AS pos FROM cand c
     ORDER BY c.rn, c.desconto_pct DESC, c.product_id LIMIT r.fotos_qtd
  ), sem AS (
    SELECT DISTINCT public.campanha_oferta_foto_webp(t.product_id) AS u FROM todos t WHERE t.jpg IS NULL
  )
  SELECT (SELECT count(*) FROM cand),
         (SELECT jsonb_agg(jsonb_build_object('product_id', p.product_id, 'produto', p.produto, 'cor', p.cor, 'tamanho', p.tamanho,
                   'preco_cheio', p.preco_cheio, 'preco_oferta', p.preco_oferta, 'desconto_pct', p.desconto_pct, 'imagem', p.jpg) ORDER BY p.pos) FROM pick p),
         (SELECT jsonb_agg(s.u) FROM (SELECT u FROM sem WHERE u IS NOT NULL ORDER BY u LIMIT 60) s)
    INTO v_total, v_fotos, v_sem;
  RETURN jsonb_build_object('tamanho', v_size, 'slug', v_slug, 'ao_aceitar', r.ao_aceitar, 'fotos_qtd', r.fotos_qtd,
                            'produtos_com_foto', COALESCE(v_total, 0), 'fotos', COALESCE(v_fotos, '[]'::jsonb),
                            'fotos_sem_copia', COALESCE(v_sem, '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_previa(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_previa(uuid, text) TO authenticated, service_role;
