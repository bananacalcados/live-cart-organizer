-- Prévia da campanha por tamanho: mesma escolha de campanha_oferta_fotos_reservar (como telefone de teste), sem reservar nem gravar nada.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_previa(p_id uuid, p_size text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_size text; v_slug text; v_fotos jsonb; v_total integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  v_size := COALESCE(NULLIF(p_size, ''), r.tamanhos[1]);
  IF v_size IS NULL OR NOT (v_size = ANY (r.tamanhos)) THEN RAISE EXCEPTION 'Número fora da campanha.'; END IF;
  SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = r.event_id;

  WITH cand AS (
    SELECT v.*, public.campanha_oferta_foto_jpg(v.product_id) AS jpg,
           row_number() OVER (PARTITION BY COALESCE(v.master_id::text, v.product_id::text) ORDER BY v.desconto_pct DESC, v.product_id) AS rn
      FROM public.campanha_vitrine_itens(r.event_id, v_size, 200, 0) v
     WHERE v.pares_restantes > 0 AND public.campanha_oferta_foto_jpg(v.product_id) IS NOT NULL
  ), pick AS (
    SELECT c.*, row_number() OVER (ORDER BY c.rn, c.desconto_pct DESC, c.product_id) AS pos FROM cand c
     ORDER BY c.rn, c.desconto_pct DESC, c.product_id LIMIT r.fotos_qtd
  )
  SELECT (SELECT count(*) FROM cand),
         (SELECT jsonb_agg(jsonb_build_object('product_id', p.product_id, 'produto', p.produto, 'cor', p.cor, 'tamanho', p.tamanho,
                   'preco_cheio', p.preco_cheio, 'preco_oferta', p.preco_oferta, 'desconto_pct', p.desconto_pct, 'imagem', p.jpg) ORDER BY p.pos) FROM pick p)
    INTO v_total, v_fotos;
  RETURN jsonb_build_object('tamanho', v_size, 'slug', v_slug, 'ao_aceitar', r.ao_aceitar, 'fotos_qtd', r.fotos_qtd,
                            'produtos_com_foto', COALESCE(v_total, 0), 'fotos', COALESCE(v_fotos, '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_previa(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_previa(uuid, text) TO authenticated, service_role;