-- Campanha por tamanho — fotos enviadas com mistura de tipos de produto (Matthews, 22/12/2026):
-- no máximo 2 pares do mesmo tipo (tênis, sandália, rasteira, tamanco, sapato/sapatilha, bota...). Dentro disso a ordem
-- é: um par por modelo, posição manual primeiro, depois maior desconto. Sem tipos suficientes, completa com o que sobrar.
-- Vale só para as fotos (reserva e prévia); a vitrine "ver todos" (campanha_vitrine_itens) não muda.

-- Tipo do produto: categoria do cadastro quando existe; sem categoria, primeira palavra do nome que não seja código.
CREATE OR REPLACE FUNCTION public.campanha_oferta_tipo(p_category text, p_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  WITH src AS (
    SELECT translate(lower(btrim(COALESCE(p_category, ''))), 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'aaaaaeeeeiiiiooooouuuucaaaaaeeeeiiiiooooouuuuc') AS cat,
           translate(lower(COALESCE(p_name, '')), 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'aaaaaeeeeiiiiooooouuuucaaaaaeeeeiiiiooooouuuuc') AS nome
  ), k AS (
    SELECT COALESCE(
      NULLIF(regexp_replace(split_part(s.cat, ' ', 1), '[^a-z]', '', 'g'), ''),
      (SELECT regexp_replace(t.w, '[^a-z]', '', 'g')
         FROM regexp_split_to_table(s.nome, '\s+') WITH ORDINALITY AS t(w, i)
        WHERE t.w !~ '[0-9]' AND length(regexp_replace(t.w, '[^a-z]', '', 'g')) > 1
        ORDER BY t.i LIMIT 1),
      '') AS w
    FROM src s
  )
  SELECT CASE
    WHEN w = '' THEN 'outros'
    WHEN w LIKE 'sapaten%' THEN 'sapatenis'
    WHEN w LIKE 'tenis%' OR w = 'sneaker' THEN 'tenis'
    WHEN w LIKE 'sandal%' THEN 'sandalia'
    WHEN w LIKE 'rasteir%' THEN 'rasteira'
    WHEN w LIKE 'tamanc%' THEN 'tamanco'
    WHEN w LIKE 'sapat%' THEN 'sapato'
    WHEN w LIKE 'bota%' OR w LIKE 'botin%' OR w = 'coturno' THEN 'bota'
    WHEN w LIKE 'chinel%' THEN 'chinelo'
    WHEN w LIKE 'bolsa%' THEN 'bolsa'
    WHEN w LIKE 'babuch%' THEN 'babuche'
    WHEN w LIKE 'papet%' THEN 'papete'
    WHEN w LIKE 'mule%' THEN 'mule'
    WHEN w LIKE 'salto%' THEN 'salto'
    ELSE w END
  FROM k
$$;
REVOKE ALL ON FUNCTION public.campanha_oferta_tipo(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_tipo(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.campanha_oferta_fotos_reservar(p_member_id uuid, p_tipo text DEFAULT 'botao'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE m record; r record; v_out jsonb;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT pm.id, pm.event_id, pm.tamanho, pm.phone_key, pm.is_test, pm.fotos_at INTO m
    FROM public.campanha_oferta_publico pm WHERE pm.id = p_member_id FOR UPDATE;
  IF m.id IS NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_cliente'); END IF;
  SELECT x.ao_aceitar, x.fotos_qtd, x.fotos_repetir_dias INTO r FROM public.campanha_tamanho_rotinas x WHERE x.event_id = m.event_id ORDER BY x.created_at DESC LIMIT 1;
  UPDATE public.campanha_oferta_publico SET aceite_tipo = COALESCE(aceite_tipo, p_tipo) WHERE id = m.id;
  IF r.ao_aceitar IS DISTINCT FROM 'fotos' THEN RETURN jsonb_build_object('modo', 'link'); END IF;
  IF m.fotos_at IS NOT NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'fotos_ja_enviadas'); END IF;

  WITH cand AS (
    SELECT v.*, public.campanha_oferta_tipo(pp.category, v.produto) AS tipo,
           row_number() OVER (PARTITION BY COALESCE(v.master_id::text, v.product_id::text) ORDER BY v.posicao NULLS LAST, v.desconto_pct DESC, v.product_id) AS rn
      FROM public.campanha_vitrine_itens(m.event_id, m.tamanho, 200, 0) v
      LEFT JOIN public.pos_products pp ON pp.id = v.product_id
     WHERE v.pares_restantes > 0 AND public.campanha_oferta_foto_jpg(v.product_id) IS NOT NULL
       AND (m.is_test OR NOT EXISTS (
            SELECT 1 FROM public.campanha_oferta_fotos f
             WHERE f.phone_key = m.phone_key AND f.product_id = v.product_id AND NOT f.is_test
               AND f.status IN ('reservado', 'enviado', 'incerto')
               AND f.created_at > now() - make_interval(days => r.fotos_repetir_dias)))
  ), mix AS (
    -- tn = quantos pares desse tipo já vieram antes, na ordem de sempre; acima de 2 só entra para completar.
    SELECT c.*, row_number() OVER (PARTITION BY c.tipo ORDER BY c.rn, c.posicao NULLS LAST, c.desconto_pct DESC, c.product_id) AS tn FROM cand c
  ), pick AS (
    SELECT x.*, row_number() OVER (ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id) AS pos FROM mix x
     ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id LIMIT r.fotos_qtd
  ), ins AS (
    INSERT INTO public.campanha_oferta_fotos (member_id, event_id, phone_key, product_id, is_test, posicao, preco_cheio, preco_oferta)
    SELECT m.id, m.event_id, m.phone_key, p.product_id, m.is_test, p.pos, p.preco_cheio, p.preco_oferta FROM pick p
    RETURNING id, product_id
  )
  SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', p.product_id, 'produto', p.produto, 'cor', p.cor, 'tamanho', p.tamanho,
           'preco_cheio', p.preco_cheio, 'preco_oferta', p.preco_oferta, 'desconto_pct', p.desconto_pct, 'imagem', public.campanha_oferta_foto_jpg(p.product_id)) ORDER BY p.pos)
    INTO v_out FROM ins i JOIN pick p ON p.product_id = i.product_id;
  IF v_out IS NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_produto_novo'); END IF;
  UPDATE public.campanha_oferta_publico SET fotos_at = now() WHERE id = m.id;
  RETURN jsonb_build_object('modo', 'fotos', 'fotos', v_out);
END $function$;

CREATE OR REPLACE FUNCTION public.campanha_tamanho_previa(p_id uuid, p_size text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    SELECT t.*, public.campanha_oferta_tipo(pp.category, t.produto) AS tipo,
           row_number() OVER (PARTITION BY COALESCE(t.master_id::text, t.product_id::text) ORDER BY t.posicao NULLS LAST, t.desconto_pct DESC, t.product_id) AS rn
      FROM todos t LEFT JOIN public.pos_products pp ON pp.id = t.product_id WHERE t.jpg IS NOT NULL
  ), mix AS (
    SELECT c.*, row_number() OVER (PARTITION BY c.tipo ORDER BY c.rn, c.posicao NULLS LAST, c.desconto_pct DESC, c.product_id) AS tn FROM cand c
  ), pick AS (
    SELECT x.*, row_number() OVER (ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id) AS pos FROM mix x
     ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id LIMIT r.fotos_qtd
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
END $function$;
