-- Campanha por tamanho — regras novas de disparo (decisões do Matthews em 30/12/2026).
-- Trava de utilidade, número da cliente no texto, rodízio de 15 dias alternando oferta/lançamento, calendário de tamanhos,
-- lançamentos, botões configuráveis, medição, aprovação de produtos e operação pelo banco com auditoria.
-- Nada é ligado aqui: nenhuma campanha é criada, ligada ou enviada.

-- 1) Estrutura -----------------------------------------------------------------------------------------------------
ALTER TABLE public.campanha_tamanho_rotinas
  ADD COLUMN IF NOT EXISTS assunto text NOT NULL DEFAULT 'oferta',
  ADD COLUMN IF NOT EXISTS calendario jsonb,
  ADD COLUMN IF NOT EXISTS intervalo_cliente_dias integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS botao_aceita text,
  ADD COLUMN IF NOT EXISTS botao_recusa text,
  ADD COLUMN IF NOT EXISTS lancamento_dias integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS fotos_min integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS link_ver_todos text,
  ADD COLUMN IF NOT EXISTS bloqueio_motivo text,
  ADD COLUMN IF NOT EXISTS bloqueio_em timestamptz;
ALTER TABLE public.campanha_tamanho_rotinas
  ADD CONSTRAINT campanha_tamanho_rotinas_assunto_chk CHECK (assunto IN ('oferta', 'lancamento')),
  ADD CONSTRAINT campanha_tamanho_rotinas_cliente_dias_chk CHECK (intervalo_cliente_dias BETWEEN 1 AND 90),
  ADD CONSTRAINT campanha_tamanho_rotinas_lanc_dias_chk CHECK (lancamento_dias BETWEEN 1 AND 60),
  ADD CONSTRAINT campanha_tamanho_rotinas_fotos_min_chk CHECK (fotos_min BETWEEN 1 AND 10);
-- Padrões das campanhas novas: grupo de comparação ligado, 8h, não repetir produto por 60 dias.
ALTER TABLE public.campanha_tamanho_rotinas ALTER COLUMN controle SET DEFAULT true, ALTER COLUMN hora SET DEFAULT 8, ALTER COLUMN fotos_repetir_dias SET DEFAULT 60;
UPDATE public.campanha_tamanho_rotinas SET fotos_repetir_dias = 60 WHERE fotos_repetir_dias = 30;

ALTER TABLE public.campanha_tamanho_execucoes ADD COLUMN IF NOT EXISTS tamanhos text[], ADD COLUMN IF NOT EXISTS assunto text;
ALTER TABLE public.campanha_oferta_publico ADD COLUMN IF NOT EXISTS assunto text NOT NULL DEFAULT 'oferta', ADD COLUMN IF NOT EXISTS rotina_id uuid;
ALTER TABLE public.campanha_oferta_fotos ADD COLUMN IF NOT EXISTS quero_at timestamptz, ADD COLUMN IF NOT EXISTS quero_message_id text;
-- Usado para achar a foto em que a cliente respondeu "EU QUERO" (busca pela mensagem citada).
CREATE INDEX IF NOT EXISTS campanha_oferta_fotos_message_idx ON public.campanha_oferta_fotos (message_id) WHERE message_id IS NOT NULL;

CREATE TABLE public.campanha_tamanho_aprovacoes (
  assunto text NOT NULL CHECK (assunto IN ('oferta', 'lancamento')),
  modelo text NOT NULL,
  status text NOT NULL CHECK (status IN ('aprovado', 'vetado')),
  decidido_por text NOT NULL,
  decidido_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (assunto, modelo)
);
CREATE TABLE public.campanha_tamanho_auditoria (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  acao text NOT NULL,
  rotina_id uuid,
  ator text NOT NULL,
  detalhes jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.campanha_tamanho_aprovacoes, public.campanha_tamanho_auditoria FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.campanha_tamanho_aprovacoes, public.campanha_tamanho_auditoria TO authenticated;
GRANT ALL ON public.campanha_tamanho_aprovacoes, public.campanha_tamanho_auditoria TO service_role;
ALTER TABLE public.campanha_tamanho_aprovacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campanha_tamanho_auditoria ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Administrador vê as aprovações de produto" ON public.campanha_tamanho_aprovacoes FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY "Administrador vê o histórico de operação" ON public.campanha_tamanho_auditoria FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- 2) Quem pode operar ------------------------------------------------------------------------------------------------
-- Administrador logado, ou chamada de serviço/banco que passou por campanha_tamanho_op (que exige e registra o operador).
CREATE OR REPLACE FUNCTION public._campanha_tamanho_pode()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN auth.uid() IS NOT NULL THEN public.has_role(auth.uid(), 'admin'::public.app_role)
              ELSE COALESCE(NULLIF(current_setting('campanha_tamanho.op_ator', true), ''), '') <> '' END
$$;
CREATE OR REPLACE FUNCTION public._campanha_tamanho_ator()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(auth.uid()::text, 'operador:' || NULLIF(current_setting('campanha_tamanho.op_ator', true), ''), 'sistema')
$$;
CREATE OR REPLACE FUNCTION public._campanha_tamanho_log(p_acao text, p_rotina uuid, p_detalhes jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO public.campanha_tamanho_auditoria (acao, rotina_id, ator, detalhes) VALUES (p_acao, p_rotina, public._campanha_tamanho_ator(), p_detalhes)
$$;
-- Texto de botão comparado sem acento, caixa ou pontuação ("Nao, Obrigado" = "não obrigado").
CREATE OR REPLACE FUNCTION public._campanha_botao_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT btrim(regexp_replace(translate(lower(COALESCE(p, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]+', ' ', 'g'))
$$;
-- O texto fixo cita um número de calçado (33 a 44)? Preço ("39,90") e link não contam.
CREATE OR REPLACE FUNCTION public._campanha_texto_cita_numero(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(p, '') !~* 'https?://' AND COALESCE(p, '') <> '{{link_vitrine}}'
     AND regexp_replace(COALESCE(p, ''), '[0-9]+[.,][0-9]+', ' ', 'g') ~ '(^|[^0-9])(3[3-9]|4[0-4])([^0-9]|$)'
$$;
-- Calendário "dia da semana × números": {"1":["34","37"],"2":["35","38"]}. Dia sem número some; nada válido = nulo.
CREATE OR REPLACE FUNCTION public._campanha_tamanho_calendario(p jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT jsonb_object_agg(d.k, d.v ORDER BY d.k) FROM (
    SELECT kv.key AS k, (SELECT jsonb_agg(DISTINCT x ORDER BY x) FROM jsonb_array_elements_text(kv.value) x WHERE x ~ '^[0-9]{2}$') AS v
      FROM jsonb_each(CASE WHEN jsonb_typeof(p) = 'object' THEN p ELSE '{}'::jsonb END) kv
     WHERE kv.key ~ '^[0-6]$' AND jsonb_typeof(kv.value) = 'array') d
   WHERE d.v IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public._campanha_tamanho_pode(), public._campanha_tamanho_ator(), public._campanha_tamanho_log(text, uuid, jsonb),
  public._campanha_botao_norm(text), public._campanha_texto_cita_numero(text), public._campanha_tamanho_calendario(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campanha_tamanho_pode(), public._campanha_tamanho_ator(), public._campanha_tamanho_log(text, uuid, jsonb),
  public._campanha_botao_norm(text), public._campanha_texto_cita_numero(text), public._campanha_tamanho_calendario(jsonb) TO service_role;

-- 3) Público: quem trocou ou devolveu a maior parte do que comprou fica fora (decisão de 21/12) -------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_troca_muito(p_customer uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE((
    SELECT t.dev > 0 AND t.dev >= 0.5 * GREATEST(COALESCE(c.total_spent, 0) + COALESCE(c.legacy_spent, 0), t.dev)
      FROM public.customers_unified c
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(td.valor_devolvido), 0) AS dev
          FROM public.pos_sales ps JOIN public.trocas_devolucoes td ON td.pedido_original_id = ps.id
         WHERE ps.customer_unified_id = c.id AND td.status::text <> 'cancelada') t
     WHERE c.id = p_customer), false)
$$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_troca_muito(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_troca_muito(uuid) TO service_role;
-- Mesma regra no público montado à mão (teste em escala da tela antiga).
DO $$
DECLARE d text; a text := E'AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)\n  ORDER BY';
BEGIN
  d := pg_get_functiondef('public.campanha_oferta_publico_montar(text, uuid, text, text[], numeric, integer, text)'::regprocedure);
  IF position('campanha_tamanho_troca_muito' IN d) > 0 THEN RETURN; END IF;
  IF position(a IN d) = 0 THEN RAISE EXCEPTION 'público montado à mão: trecho não encontrado'; END IF;
  EXECUTE replace(d, a, E'AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)\n    AND NOT public.campanha_tamanho_troca_muito(c.id)\n  ORDER BY');
END $$;

-- 4) Lançamentos: modelo+cor cuja primeira chegada real na Pérola foi nos últimos N dias (lido da foto do dia) --------
CREATE OR REPLACE FUNCTION public.campanha_lancamento_itens(p_size text DEFAULT NULL, p_dias integer DEFAULT 15, p_ids uuid[] DEFAULT NULL)
RETURNS TABLE(product_id uuid, master_id uuid, produto text, cor text, tamanho text, preco numeric, pares integer, imagem text, modelo text, chegada date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE c_store CONSTANT uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'; v_day date;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT max(s.snapshot_date) INTO v_day FROM public.campanha_oferta_snapshot s;
  RETURN QUERY
  WITH s AS (
    SELECT x.product_id AS pid, x.parent_sku AS psku, lower(btrim(COALESCE(x.cor, ''))) AS cor_k, x.primeira_evidencia_em AS pe, x.entradas_reposicao_30d AS rep
      FROM public.campanha_oferta_snapshot x
     WHERE x.snapshot_date = v_day AND x.store_id = c_store AND COALESCE(x.parent_sku, '') <> ''
  ), novos AS (
    -- Chegada real: entrada por NF, grade ou etiqueta. Transferência interna e balanço não entram em "rep".
    SELECT s.psku, s.cor_k, min(s.pe) AS pe FROM s GROUP BY s.psku, s.cor_k
    HAVING min(s.pe) >= now() - make_interval(days => LEAST(GREATEST(COALESCE(p_dias, 15), 1), 60)) AND COALESCE(sum(s.rep), 0) > 0
  )
  SELECT p.id, m.id, p.name, p.color, p.size, p.price::numeric, p.stock::integer, ph.url, p.parent_sku, n.pe::date
    FROM s JOIN novos n ON n.psku = s.psku AND n.cor_k = s.cor_k
    JOIN public.pos_products p ON p.id = s.pid AND p.store_id = c_store AND p.is_active AND p.stock > 0 AND p.price > 0
    LEFT JOIN public.products_master m ON m.sku_root = p.parent_sku
    LEFT JOIN LATERAL (
      SELECT COALESCE(f.url_medium, f.url_full, f.url_thumb) AS url FROM public.product_color_photos f
       WHERE f.master_id = m.id AND f.color_key IN (public.erp_photo_color_key(m.id, p.color), 'geral')
         AND COALESCE(f.url_medium, f.url_full, f.url_thumb) IS NOT NULL
       ORDER BY (f.color_key <> 'geral') DESC, f.position, f.created_at LIMIT 1) ph ON true
   WHERE ph.url IS NOT NULL AND p.size ~ '^[0-9]{2}$' AND (p_size IS NULL OR p.size = p_size) AND (p_ids IS NULL OR p.id = ANY (p_ids));
END $$;
REVOKE ALL ON FUNCTION public.campanha_lancamento_itens(text, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_lancamento_itens(text, integer, uuid[]) TO service_role;

-- 5) Produtos que a campanha pode mandar em fotos para um número: oferta do dia ou lançamento, com a situação da aprovação --
CREATE OR REPLACE FUNCTION public.campanha_tamanho_itens(p_rotina uuid, p_size text)
RETURNS TABLE(product_id uuid, master_id uuid, produto text, cor text, tamanho text, preco_cheio numeric, preco_oferta numeric, desconto_pct numeric,
              posicao integer, pares integer, modelo text, tipo text, jpg text, webp text, situacao text, pode boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
#variable_conflict use_column
DECLARE r record;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.id, x.event_id, x.assunto, x.lancamento_dias INTO r FROM public.campanha_tamanho_rotinas x WHERE x.id = p_rotina;
  IF r.id IS NULL THEN RETURN; END IF;
  IF r.assunto = 'lancamento' THEN
    RETURN QUERY
    SELECT l.product_id, l.master_id, l.produto, l.cor, l.tamanho, l.preco, l.preco, 0::numeric, NULL::integer, l.pares, l.modelo,
           public.campanha_oferta_tipo(pp.category, l.produto), public.campanha_oferta_foto_jpg(l.product_id), public.campanha_oferta_foto_webp(l.product_id),
           COALESCE(a.status, 'pendente'), COALESCE(a.status, 'pendente') = 'aprovado'
      FROM public.campanha_lancamento_itens(p_size, r.lancamento_dias) l
      LEFT JOIN public.pos_products pp ON pp.id = l.product_id
      LEFT JOIN public.campanha_tamanho_aprovacoes a ON a.assunto = 'lancamento' AND a.modelo = l.modelo;
  ELSE
    RETURN QUERY
    SELECT v.product_id, v.master_id, v.produto, v.cor, v.tamanho, v.preco_cheio, v.preco_oferta, v.desconto_pct, v.posicao, v.pares_restantes,
           COALESCE(NULLIF(pp.parent_sku, ''), v.product_id::text),
           public.campanha_oferta_tipo(pp.category, v.produto), public.campanha_oferta_foto_jpg(v.product_id), public.campanha_oferta_foto_webp(v.product_id),
           COALESCE(a.status, 'pendente'), COALESCE(a.status, 'pendente') = 'aprovado'
      FROM public.campanha_vitrine_itens(r.event_id, p_size, 200, 0) v
      LEFT JOIN public.pos_products pp ON pp.id = v.product_id
      LEFT JOIN public.campanha_tamanho_aprovacoes a ON a.assunto = 'oferta' AND a.modelo = COALESCE(NULLIF(pp.parent_sku, ''), v.product_id::text);
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_itens(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_itens(uuid, text) TO service_role;

-- Por número: quantos produtos APROVADOS a campanha tem para mandar hoje (com foto que o WhatsApp aceita quando o envio é por fotos).
CREATE OR REPLACE FUNCTION public.campanha_tamanho_numeros(p_rotina uuid, p_sizes text[])
RETURNS TABLE(tamanho text, itens integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT t.t, (SELECT count(*)::integer FROM public.campanha_tamanho_itens(p_rotina, t.t) i
                WHERE i.pode AND i.pares > 0
                  AND (i.jpg IS NOT NULL OR (SELECT r.ao_aceitar FROM public.campanha_tamanho_rotinas r WHERE r.id = p_rotina) = 'link'))
    FROM (SELECT DISTINCT u AS t FROM unnest(COALESCE(p_sizes, '{}'::text[])) u WHERE u ~ '^[0-9]{2}$') t
$$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_numeros(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_numeros(uuid, text[]) TO service_role;

-- 6) Trava de utilidade -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campanha_tamanho_avisar(p_rotina uuid, p_categoria text, p_detalhe text, p_bloquear boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_cat text := upper(COALESCE(NULLIF(btrim(p_categoria), ''), 'DESCONHECIDA'));
BEGIN
  SELECT x.id, x.template_name, x.template_language, x.whatsapp_number_id, x.template_category INTO r FROM public.campanha_tamanho_rotinas x WHERE x.id = p_rotina;
  IF r.id IS NULL THEN RETURN; END IF;
  IF p_bloquear THEN
    UPDATE public.campanha_tamanho_rotinas x SET bloqueio_motivo = 'modelo_nao_utilidade', bloqueio_em = now(),
           template_category = CASE WHEN v_cat = 'DESCONHECIDA' THEN x.template_category ELSE v_cat END, updated_at = now()
     WHERE x.id = p_rotina AND (x.bloqueio_motivo IS NULL OR (v_cat <> 'DESCONHECIDA' AND x.template_category IS DISTINCT FROM v_cat));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.meta_template_category_alerts a WHERE NOT a.acknowledged AND a.template_name = r.template_name
                   AND a.whatsapp_number_id IS NOT DISTINCT FROM r.whatsapp_number_id AND a.new_category = v_cat) THEN
    INSERT INTO public.meta_template_category_alerts (template_name, template_language, whatsapp_number_id, previous_category, new_category)
    VALUES (r.template_name, COALESCE(r.template_language, 'pt_BR'), r.whatsapp_number_id, COALESCE(r.template_category, 'UTILITY'), v_cat);
  END IF;
  PERFORM public._campanha_tamanho_log(CASE WHEN p_bloquear THEN 'barrada_modelo_nao_utilidade' ELSE 'barrada_consulta_falhou' END, p_rotina,
    jsonb_build_object('categoria', v_cat, 'detalhe', left(COALESCE(p_detalhe, ''), 300)));
END $$;
REVOKE ALL ON FUNCTION public._campanha_tamanho_avisar(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;

-- Chamada pelo disparo imediatamente antes de enviar, quando a Meta não confirma "utilidade" (ou a consulta falha):
-- cancela o envio, libera as clientes (sem cota, sem "já recebeu"), marca a execução e deixa o aviso.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_barrar(p_dispatch_id uuid, p_categoria text, p_detalhe text, p_consulta_falhou boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x record; v_motivo text := CASE WHEN COALESCE(p_consulta_falhou, false) THEN 'consulta_meta_falhou' ELSE 'modelo_nao_utilidade' END;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT e.id, e.rotina_id INTO x FROM public.campanha_tamanho_execucoes e WHERE e.dispatch_id = p_dispatch_id;
  IF x.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'sem_execucao'); END IF;
  UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = p_dispatch_id AND status NOT IN ('completed', 'cancelled', 'failed');
  PERFORM public.campanha_tamanho_limpar_envio(p_dispatch_id, v_motivo);
  UPDATE public.campanha_tamanho_execucoes SET status = 'barrado', motivo = v_motivo, updated_at = now() WHERE id = x.id;
  PERFORM public._campanha_tamanho_avisar(x.rotina_id, p_categoria, p_detalhe, NOT COALESCE(p_consulta_falhou, false));
  RETURN jsonb_build_object('ok', true, 'motivo', v_motivo);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_barrar(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_barrar(uuid, text, text, boolean) TO service_role;

-- Resultado de uma conferência feita fora do envio (teste, tela): utilidade confirmada destrava; outra categoria barra.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_categoria(p_rotina uuid, p_categoria text, p_detalhe text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x record; v_cat text := upper(COALESCE(NULLIF(btrim(p_categoria), ''), 'DESCONHECIDA'));
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_cat = 'UTILITY' THEN
    UPDATE public.campanha_tamanho_rotinas SET template_category = 'UTILITY', bloqueio_motivo = NULL, bloqueio_em = NULL, updated_at = now()
     WHERE id = p_rotina AND (bloqueio_motivo IS NOT NULL OR template_category IS DISTINCT FROM 'UTILITY');
    RETURN jsonb_build_object('ok', true, 'utilidade', true);
  END IF;
  IF v_cat = 'DESCONHECIDA' THEN
    PERFORM public._campanha_tamanho_avisar(p_rotina, NULL, p_detalhe, false);
    RETURN jsonb_build_object('ok', true, 'utilidade', false, 'consulta_falhou', true);
  END IF;
  PERFORM public._campanha_tamanho_avisar(p_rotina, v_cat, p_detalhe, true);
  -- Envio já agendado ou saindo desta campanha é cancelado agora, antes da próxima mensagem.
  FOR x IN SELECT e.dispatch_id FROM public.campanha_tamanho_execucoes e JOIN public.dispatch_history d ON d.id = e.dispatch_id
            WHERE e.rotina_id = p_rotina AND d.status IN ('scheduled', 'sending', 'processing') LOOP
    UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = x.dispatch_id AND status IN ('scheduled', 'sending', 'processing');
    PERFORM public.campanha_tamanho_limpar_envio(x.dispatch_id, 'modelo_nao_utilidade');
    UPDATE public.campanha_tamanho_execucoes SET status = 'barrado', motivo = 'modelo_nao_utilidade', updated_at = now() WHERE dispatch_id = x.dispatch_id;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'utilidade', false, 'categoria', v_cat);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_categoria(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_categoria(uuid, text, text) TO service_role;

-- Aviso da Meta de que um modelo mudou de categoria: barra todas as campanhas por tamanho que usam esse modelo naquela conta.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_categoria_evento(p_template text, p_language text, p_categoria text, p_waba text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x record; n integer := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF COALESCE(btrim(p_template), '') = '' OR COALESCE(btrim(p_categoria), '') = '' THEN RETURN 0; END IF;
  FOR x IN SELECT r.id FROM public.campanha_tamanho_rotinas r JOIN public.whatsapp_numbers w ON w.id = r.whatsapp_number_id
            WHERE r.template_name = p_template AND (p_language IS NULL OR r.template_language = p_language)
              AND (COALESCE(p_waba, '') = '' OR w.business_account_id = p_waba) LOOP
    PERFORM public.campanha_tamanho_categoria(x.id, p_categoria, 'aviso da Meta: categoria do modelo mudou');
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_categoria_evento(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_categoria_evento(text, text, text, text) TO service_role;

-- 7) Rotina: calendário de números, rodízio de 15 dias por cliente alternando oferta/lançamento, só produto aprovado --------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_executar(p_rotina uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r public.campanha_tamanho_rotinas%ROWTYPE; ev record;
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; v_dow text;
  v_camp text; v_hoje text[]; v_sizes text[]; v_outro text[]; v_disp uuid; v_cand jsonb; v_when timestamptz; v_pct numeric; v_ins integer; v_ctrl integer;
  v_next date; v_sem text;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_rotina FOR UPDATE;
  IF r.id IS NULL OR NOT r.ativa THEN RETURN 'desligada'; END IF;
  IF r.proxima_data IS NULL OR r.proxima_data > v_today THEN RETURN 'nao_e_dia'; END IF;
  v_dow := extract(dow FROM v_today)::integer::text;
  v_next := public.campanha_tamanho_proxima_data(v_today + 1, r.dias_semana);
  -- Com calendário, os números de hoje são os do dia da semana; sem calendário (campanha antiga), o bloco único de sempre.
  v_hoje := CASE WHEN r.calendario IS NOT NULL
                 THEN ARRAY(SELECT jsonb_array_elements_text(COALESCE(r.calendario -> v_dow, '[]'::jsonb)))
                 ELSE r.tamanhos END;
  IF NOT (v_dow::integer = ANY (r.dias_semana)) OR COALESCE(cardinality(v_hoje), 0) = 0 THEN
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'dia_nao_permitido';
  END IF;
  IF EXISTS (SELECT 1 FROM public.campanha_tamanho_execucoes x WHERE x.rotina_id = r.id AND x.dia = v_today) THEN RETURN 'ja_executou'; END IF;
  -- Sem foto do dia não há envio; a rotina tenta de novo na próxima foto.
  IF NOT EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date = v_today) THEN RETURN 'sem_foto'; END IF;

  -- Modelo que não é de utilidade (ou campanha barrada) nem chega a montar público.
  IF r.bloqueio_motivo IS NOT NULL OR upper(COALESCE(r.template_category, '')) <> 'UTILITY' THEN
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, tamanhos, assunto) VALUES (r.id, v_today, 'barrado', 'modelo_nao_utilidade', v_hoje, r.assunto);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'modelo_nao_utilidade';
  END IF;

  SELECT e.id, e.self_service_slug, e.size_offer_enabled, e.public_catalog_enabled, e.public_catalog_until INTO ev FROM public.events e WHERE e.id = r.event_id;
  IF ev.id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.whatsapp_numbers w WHERE w.id = r.whatsapp_number_id AND w.provider = 'meta' AND COALESCE(w.is_active, true))
     OR (r.assunto = 'oferta' AND (NOT COALESCE(ev.size_offer_enabled, false) OR NOT COALESCE(ev.public_catalog_enabled, false) OR ev.self_service_slug IS NULL
          OR (ev.public_catalog_until IS NOT NULL AND ev.public_catalog_until <= now()))) THEN
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, tamanhos, assunto) VALUES (r.id, v_today, 'pulou', 'vitrine_ou_instancia_desligada', v_hoje, r.assunto);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'vitrine_ou_instancia_desligada';
  END IF;

  -- Só números com produto APROVADO para mandar hoje: quem calça um número sem produto não recebe nada.
  SELECT array_agg(n.tamanho ORDER BY n.tamanho) INTO v_sizes FROM public.campanha_tamanho_numeros(r.id, v_hoje) n WHERE n.itens >= r.fotos_min;
  IF v_sizes IS NULL THEN
    v_sem := CASE WHEN r.assunto = 'lancamento' THEN 'sem_lancamento_nos_numeros' ELSE 'sem_oferta_nos_numeros' END;
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, tamanhos, assunto) VALUES (r.id, v_today, 'pulou', v_sem, v_hoje, r.assunto);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN v_sem;
  END IF;

  -- Números em que o OUTRO assunto (oferta x lançamento) tem campanha ligada e produto hoje: ali vale a alternância.
  SELECT array_agg(DISTINCT n.tamanho) INTO v_outro
    FROM public.campanha_tamanho_rotinas o
    CROSS JOIN LATERAL public.campanha_tamanho_numeros(o.id, ARRAY(SELECT unnest(o.tamanhos) INTERSECT SELECT unnest(v_sizes))) n
   WHERE o.assunto <> r.assunto AND o.ativa AND o.bloqueio_motivo IS NULL AND n.itens >= o.fotos_min;

  v_camp := 'rotina:' || left(r.id::text, 8) || ':' || to_char(v_today, 'YYYYMMDD');
  v_pct := CASE WHEN r.controle THEN 10 ELSE 0 END;
  INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo, assunto, rotina_id)
  SELECT v_camp, r.event_id, c.shoe_size, c.id, c.phone_e164, k.key, c.name, c.classificacao_disparo,
    CASE WHEN (abs(hashtextextended(c.id::text || ':' || v_camp, 0)) % 10000) < round(v_pct * 100) THEN 'controle' ELSE 'envio' END, r.assunto, r.id
  FROM public.customers_unified c
  CROSS JOIN LATERAL (SELECT public.automation_phone_key(c.phone_e164) AS key) k
  WHERE c.shoe_size = ANY (v_sizes) AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
    AND c.phone_e164 IS NOT NULL AND length(k.key) = 10
    AND NOT COALESCE(c.opt_out_mass_dispatch, false) AND NOT COALESCE(c.is_banned, false)
    AND c.classificacao_disparo = ANY (ARRAY['quente', 'morno'])
    AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)
    -- Uma mensagem de campanha por cliente a cada X dias, somando ofertas e lançamentos de todas as campanhas
    -- (quem ficou no grupo de comparação também conta).
    AND NOT EXISTS (SELECT 1 FROM public.campanha_oferta_publico m
       WHERE m.phone_key = k.key AND NOT m.is_test
         AND (m.created_at AT TIME ZONE 'America/Sao_Paulo')::date > v_today - r.intervalo_cliente_dias)
    -- Alternância: se a última foi deste assunto e o outro assunto tem campanha e produto no número dela, espera o outro.
    AND NOT (c.shoe_size = ANY (COALESCE(v_outro, '{}'::text[]))
             AND COALESCE((SELECT m.assunto FROM public.campanha_oferta_publico m WHERE m.phone_key = k.key AND NOT m.is_test
                            ORDER BY m.created_at DESC LIMIT 1), '') = r.assunto)
    -- Quem trocou ou devolveu a maior parte do que comprou fica fora.
    AND NOT public.campanha_tamanho_troca_muito(c.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.dispatch_touch_limits lim
      WHERE lim.classificacao = c.classificacao_disparo
        AND (NOT (r.assunto = ANY (lim.tipos_permitidos))
          OR (SELECT count(*) FROM public.dispatch_recipients dr WHERE dr.unified_customer_id = c.id
               AND dr.status IN ('sent', 'delivered', 'read', 'pending', 'leased')
               AND dr.created_at >= date_trunc('month', now())) >= lim.cota_mensal
          OR EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.unified_customer_id = c.id
               AND dr.status IN ('sent', 'delivered', 'read', 'pending', 'leased')
               AND COALESCE(dr.sent_at, dr.created_at) > now() - make_interval(days => lim.min_dias_entre_toques))))
  ORDER BY hashtextextended(c.id::text || ':' || v_camp, 1)
  LIMIT r.max_clientes
  ON CONFLICT (campanha, phone_key) DO NOTHING;

  SELECT jsonb_agg(jsonb_build_object('unified_id', m.customer_id, 'phone', m.phone, 'name', m.nome)) INTO v_cand
    FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp AND m.grupo = 'envio' AND NOT m.is_test AND m.dispatch_id IS NULL;
  IF v_cand IS NULL THEN
    DELETE FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id IS NULL;
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, campanha, tamanhos, assunto) VALUES (r.id, v_today, 'pulou', 'sem_clientes', v_camp, v_sizes, r.assunto);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'sem_clientes';
  END IF;

  -- Disparo normal, criado parado; os destinatários entram pelo mesmo motor de cota de todo disparo.
  INSERT INTO public.dispatch_history (template_name, campaign_name, template_language, whatsapp_number_id, audience_source, audience_filters,
      total_recipients, variables_config, force_resend, track_clicks, status, template_components, has_dynamic_vars, header_media_url,
      template_category, tipo_comunicacao, provider)
  VALUES (r.template_name, 'Campanha por tamanho — ' || r.nome || ' — ' || to_char(v_today, 'DD/MM'), r.template_language, r.whatsapp_number_id,
      'oferta_tamanho', jsonb_build_object('rotina_id', r.id, 'campanha', v_camp, 'tamanhos', to_jsonb(v_sizes), 'assunto', r.assunto),
      0, r.variables_config, false, true, 'scheduled_paused', r.template_components, r.has_dynamic_vars, r.header_media_url,
      'UTILITY', r.assunto, 'meta_cloud')
  RETURNING id INTO v_disp;
  PERFORM public.enqueue_dispatch_recipients_guarded(v_disp, v_cand, r.assunto, 'meta_cloud');

  DELETE FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp AND m.grupo = 'envio' AND NOT m.is_test AND m.dispatch_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.dispatch_id = v_disp AND dr.unified_customer_id = m.customer_id);
  UPDATE public.campanha_oferta_publico SET dispatch_id = v_disp WHERE campanha = v_camp AND NOT is_test AND dispatch_id IS NULL;
  SELECT count(*) FILTER (WHERE grupo = 'envio'), count(*) FILTER (WHERE grupo = 'controle') INTO v_ins, v_ctrl
    FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id = v_disp;
  IF v_ins = 0 THEN
    UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = v_disp;
    DELETE FROM public.campanha_oferta_publico WHERE campanha = v_camp AND NOT is_test AND dispatch_id = v_disp;
    INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, motivo, campanha, dispatch_id, tamanhos, assunto) VALUES (r.id, v_today, 'pulou', 'sem_clientes', v_camp, v_disp, v_sizes, r.assunto);
    UPDATE public.campanha_tamanho_rotinas SET proxima_data = v_next, updated_at = now() WHERE id = r.id;
    RETURN 'sem_clientes';
  END IF;

  v_when := GREATEST((v_today + make_time(r.hora, r.minuto, 0)) AT TIME ZONE 'America/Sao_Paulo', now() + interval '5 minutes');
  UPDATE public.dispatch_history SET status = 'scheduled', scheduled_at = v_when WHERE id = v_disp;
  INSERT INTO public.campanha_tamanho_execucoes (rotina_id, dia, status, campanha, dispatch_id, publico, controle, tamanhos, assunto)
  VALUES (r.id, v_today, 'agendado', v_camp, v_disp, v_ins, v_ctrl, v_sizes, r.assunto);
  -- Com calendário a campanha volta no próximo dia marcado (o intervalo por cliente é quem impede repetição).
  UPDATE public.campanha_tamanho_rotinas
     SET ultima_execucao_em = now(),
         proxima_data = CASE WHEN r.calendario IS NOT NULL THEN v_next ELSE public.campanha_tamanho_proxima_data(v_today + r.intervalo_dias, r.dias_semana) END,
         updated_at = now()
   WHERE id = r.id;
  RETURN 'agendado';
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_executar(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_executar(uuid) TO service_role;

-- 8) Salvar ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_salvar(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_id uuid := NULLIF(p->>'id', '')::uuid; r public.campanha_tamanho_rotinas%ROWTYPE;
  v_nome text := btrim(COALESCE(p->>'nome', '')); v_sizes text[]; v_num uuid := NULLIF(p->>'whatsapp_number_id', '')::uuid;
  v_tpl text := btrim(COALESCE(p->>'template_name', '')); v_comps jsonb := COALESCE(p->'template_components', '[]'::jsonb);
  v_vars jsonb := COALESCE(p->'variables_config', '{}'::jsonb); v_dias integer[]; v_int integer; v_cli integer; v_cal jsonb;
  v_hora integer; v_min integer; v_max integer; v_acumula text; v_controle boolean; v_assunto text;
  v_event uuid; v_slug text; v_btns jsonb; v_b jsonb; v_i integer := 0; v_dyn boolean; v_qr text[]; v_ba text; v_br text;
  v_modo text; v_qtd integer; v_rep integer; v_fmin integer; v_link text; v_ldias integer;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  IF v_id IS NOT NULL THEN
    SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = v_id FOR UPDATE;
    IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
    v_event := r.event_id;
    SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = v_event;
  END IF;
  v_assunto := COALESCE(r.assunto, NULLIF(p->>'assunto', ''), 'oferta');
  IF v_assunto NOT IN ('oferta', 'lancamento') THEN RAISE EXCEPTION 'Assunto inválido: ofertas ou lançamentos.'; END IF;
  IF v_nome = '' OR length(v_nome) > 60 THEN RAISE EXCEPTION 'Dê um nome para a campanha (até 60 letras).'; END IF;

  -- Calendário "dia × números" (novo) ou bloco único de números + dias (campanha antiga).
  v_cal := CASE WHEN p ? 'calendario' THEN public._campanha_tamanho_calendario(p->'calendario') ELSE r.calendario END;
  IF v_cal IS NOT NULL THEN
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_sizes FROM jsonb_each(v_cal) kv, jsonb_array_elements_text(kv.value) x;
    SELECT array_agg(kv.key::integer ORDER BY kv.key::integer) INTO v_dias FROM jsonb_each(v_cal) kv;
  ELSE
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_sizes FROM jsonb_array_elements_text(COALESCE(p->'tamanhos', '[]'::jsonb)) x WHERE x ~ '^[0-9]{2}$';
    SELECT array_agg(DISTINCT x::integer ORDER BY x::integer) INTO v_dias FROM jsonb_array_elements_text(COALESCE(p->'dias_semana', '[]'::jsonb)) x WHERE x ~ '^[0-6]$';
  END IF;
  IF v_sizes IS NULL OR array_length(v_sizes, 1) > 20 THEN RAISE EXCEPTION 'Marque pelo menos um número.'; END IF;
  IF v_dias IS NULL THEN RAISE EXCEPTION 'Marque pelo menos um dia da semana.'; END IF;
  IF v_num IS NULL OR NOT EXISTS (SELECT 1 FROM public.whatsapp_numbers w WHERE w.id = v_num AND w.provider = 'meta' AND COALESCE(w.is_active, true)) THEN
    RAISE EXCEPTION 'Escolha um WhatsApp oficial ativo.';
  END IF;
  IF v_tpl = '' OR jsonb_typeof(v_comps) <> 'array' OR jsonb_typeof(v_vars) <> 'object' THEN RAISE EXCEPTION 'Escolha a mensagem aprovada.'; END IF;
  v_int := COALESCE((p->>'intervalo_dias')::integer, r.intervalo_dias, 7);
  v_cli := COALESCE((p->>'intervalo_cliente_dias')::integer, r.intervalo_cliente_dias, 15);
  v_hora := COALESCE((p->>'hora')::integer, r.hora, 8); v_min := COALESCE((p->>'minuto')::integer, r.minuto, 0);
  v_max := COALESCE((p->>'max_clientes')::integer, r.max_clientes, 200);
  v_acumula := COALESCE(NULLIF(p->>'acumula', ''), r.acumula, 'ate_10');
  v_controle := COALESCE((p->>'controle')::boolean, r.controle, true);
  IF v_int NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'O intervalo fica entre 1 e 90 dias.'; END IF;
  IF v_cli NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'O intervalo por cliente fica entre 1 e 90 dias.'; END IF;
  IF v_hora NOT BETWEEN 8 AND 19 OR v_min NOT BETWEEN 0 AND 59 THEN RAISE EXCEPTION 'O horário fica entre 8h e 19h59.'; END IF;
  IF v_max NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'O máximo de clientes por envio fica entre 1 e 5000.'; END IF;
  IF v_acumula NOT IN ('ate_10', 'nao') THEN RAISE EXCEPTION 'Opção de descontos inválida.'; END IF;

  -- Texto fixo com número de calçado em campanha de vários números: cada cliente leria o número de outra.
  IF array_length(v_sizes, 1) > 1 AND EXISTS (
       SELECT 1 FROM jsonb_each(v_vars) kv
        WHERE kv.key ~ '^(body|header)_' AND COALESCE(kv.value->>'mode', '__static__') IN ('__static__', '__composed__')
          AND public._campanha_texto_cita_numero(kv.value->>'staticValue')) THEN
    RAISE EXCEPTION 'A mensagem cita um número de calçado fixo, mas a campanha tem mais de um número. Troque por “Número que ela calça”.';
  END IF;

  -- Botões: qual aceita (manda as fotos ou o link) e qual descadastra. Sem escolha, vale a ordem do modelo (1º aceita, 2º recusa).
  SELECT c->'buttons' INTO v_btns FROM jsonb_array_elements(v_comps) c WHERE upper(c->>'type') = 'BUTTONS' LIMIT 1;
  SELECT array_agg(b->>'text' ORDER BY o) INTO v_qr FROM jsonb_array_elements(COALESCE(v_btns, '[]'::jsonb)) WITH ORDINALITY x(b, o) WHERE upper(b->>'type') = 'QUICK_REPLY';
  IF p ? 'botao_aceita' OR p ? 'botao_recusa' THEN
    v_ba := NULLIF(btrim(COALESCE(p->>'botao_aceita', '')), ''); v_br := NULLIF(btrim(COALESCE(p->>'botao_recusa', '')), '');
  ELSIF r.id IS NOT NULL AND r.template_name = v_tpl AND (r.botao_aceita IS NOT NULL OR r.botao_recusa IS NOT NULL) THEN
    v_ba := r.botao_aceita; v_br := r.botao_recusa;
  ELSE
    v_ba := v_qr[1]; v_br := v_qr[2];
  END IF;
  IF (v_ba IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(v_qr, '{}'::text[])) q WHERE public._campanha_botao_norm(q) = public._campanha_botao_norm(v_ba)))
     OR (v_br IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest(COALESCE(v_qr, '{}'::text[])) q WHERE public._campanha_botao_norm(q) = public._campanha_botao_norm(v_br))) THEN
    RAISE EXCEPTION 'O botão escolhido não existe nessa mensagem.';
  END IF;
  IF v_ba IS NOT NULL AND v_br IS NOT NULL AND public._campanha_botao_norm(v_ba) = public._campanha_botao_norm(v_br) THEN
    RAISE EXCEPTION 'O botão que aceita e o que descadastra precisam ser diferentes.';
  END IF;

  -- Ao aceitar (lançamento é sempre por fotos).
  v_modo := CASE WHEN v_assunto = 'lancamento' THEN 'fotos' ELSE COALESCE(NULLIF(p->>'ao_aceitar', ''), r.ao_aceitar, 'link') END;
  v_qtd := COALESCE((p->>'fotos_qtd')::integer, r.fotos_qtd, 6);
  v_rep := COALESCE((p->>'fotos_repetir_dias')::integer, r.fotos_repetir_dias, 60);
  v_fmin := COALESCE((p->>'fotos_min')::integer, r.fotos_min, CASE WHEN v_assunto = 'lancamento' THEN 3 ELSE 1 END);
  v_ldias := COALESCE((p->>'lancamento_dias')::integer, r.lancamento_dias, 15);
  v_link := CASE WHEN p ? 'link_ver_todos' THEN NULLIF(btrim(COALESCE(p->>'link_ver_todos', '')), '') ELSE r.link_ver_todos END;
  IF v_modo NOT IN ('link', 'fotos') THEN RAISE EXCEPTION 'Escolha: enviar link ou enviar fotos.'; END IF;
  IF v_qtd NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'A quantidade de fotos fica entre 1 e 10.'; END IF;
  IF v_rep NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION 'O intervalo para repetir um produto fica entre 1 e 365 dias.'; END IF;
  IF v_fmin NOT BETWEEN 1 AND v_qtd THEN RAISE EXCEPTION 'O mínimo de fotos fica entre 1 e a quantidade de fotos.'; END IF;
  IF v_ldias NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'Lançamento: de 1 a 60 dias da chegada.'; END IF;
  IF v_link IS NOT NULL AND v_link !~ '^https://[^ ]+$' THEN RAISE EXCEPTION 'O link “ver todos” precisa começar com https://'; END IF;

  IF v_event IS NULL THEN
    LOOP
      v_slug := CASE WHEN v_assunto = 'lancamento' THEN 'lancamentos-' ELSE 'ofertas-' END || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.events e WHERE e.self_service_slug = v_slug);
    END LOOP;
    -- Data antiga de propósito: telas que seguem "o evento mais novo" (overlay da live) não podem pegar a campanha.
    INSERT INTO public.events (name, operation_mode, self_service_slug, whatsapp_number_id, public_catalog_enabled, live_followup_enabled,
                               catalog_enabled, catalog_auto_invite, created_at)
    VALUES ('Campanha por tamanho — ' || v_nome, 'whatsapp_autoatendimento', v_slug, v_num, v_assunto = 'oferta', false, false, false, timestamptz '2020-01-01 12:00+00')
    RETURNING id INTO v_event;
  END IF;
  IF v_slug IS NULL THEN RAISE EXCEPTION 'O evento da campanha está sem endereço da vitrine.'; END IF;

  IF v_assunto = 'oferta' THEN
    -- O sistema preenche sozinho o endereço da vitrine (o número de cada cliente é resolvido pelo código de rastreio).
    v_vars := replace(v_vars::text, '{{link_vitrine}}', 'https://checkout.bananacalcados.com.br/pedido/' || v_slug || '/vitrine')::jsonb;
    FOR v_b IN SELECT x FROM jsonb_array_elements(COALESCE(v_btns, '[]'::jsonb)) x LOOP
      IF upper(v_b->>'type') = 'URL' AND position('{{' IN COALESCE(v_b->>'url', '')) > 0 THEN
        IF v_b->>'url' ~ 'checkout\.bananacalcados\.com\.br/pedido/\{\{1\}\}$' THEN
          v_vars := v_vars || jsonb_build_object('button_url_' || v_i, jsonb_build_object('mode', '__static__', 'staticValue', v_slug || '/vitrine'));
        END IF;
        v_i := v_i + 1;
      END IF;
    END LOOP;
    UPDATE public.events SET
      name = 'Campanha por tamanho — ' || v_nome, whatsapp_number_id = v_num, public_catalog_enabled = true,
      size_offer_enabled = true, size_offer_buttons_enabled = true, size_offer_pix_rule_enabled = true,
      size_offer_cancel_pix_enabled = true, size_offer_charge_check_enabled = true,
      size_offer_control_pct = CASE WHEN v_controle THEN 10 ELSE 0 END, size_offer_stack_mode = v_acumula
    WHERE id = v_event;
  ELSE
    -- Lançamento é a preço cheio e sem vitrine de oferta: só a resposta dos botões fica ligada no evento.
    IF position('{{link_vitrine}}' IN v_vars::text) > 0 THEN RAISE EXCEPTION 'Campanha de lançamentos não tem vitrine de ofertas: tire o link da mensagem.'; END IF;
    UPDATE public.events SET name = 'Campanha por tamanho — ' || v_nome, whatsapp_number_id = v_num, size_offer_buttons_enabled = true,
      size_offer_control_pct = CASE WHEN v_controle THEN 10 ELSE 0 END
    WHERE id = v_event;
  END IF;
  SELECT EXISTS (SELECT 1 FROM jsonb_each(v_vars) kv WHERE COALESCE(kv.value->>'mode', '__static__') NOT IN ('__static__', '__external__')) INTO v_dyn;

  IF v_id IS NULL THEN
    INSERT INTO public.campanha_tamanho_rotinas (nome, event_id, tamanhos, whatsapp_number_id, template_name, template_language, template_category,
      template_components, variables_config, has_dynamic_vars, header_media_url, intervalo_dias, hora, minuto, dias_semana, max_clientes, acumula, controle, created_by,
      assunto, calendario, intervalo_cliente_dias, botao_aceita, botao_recusa, ao_aceitar, fotos_qtd, fotos_repetir_dias, fotos_min, lancamento_dias, link_ver_todos)
    VALUES (v_nome, v_event, v_sizes, v_num, v_tpl, COALESCE(NULLIF(p->>'template_language', ''), 'pt_BR'), NULLIF(p->>'template_category', ''),
      v_comps, v_vars, v_dyn, NULLIF(p->>'header_media_url', ''), v_int, v_hora, v_min, v_dias, v_max, v_acumula, v_controle, auth.uid(),
      v_assunto, v_cal, v_cli, v_ba, v_br, v_modo, v_qtd, v_rep, v_fmin, v_ldias, v_link)
    RETURNING * INTO r;
  ELSE
    UPDATE public.campanha_tamanho_rotinas x SET nome = v_nome, tamanhos = v_sizes, whatsapp_number_id = v_num, template_name = v_tpl,
      template_language = COALESCE(NULLIF(p->>'template_language', ''), 'pt_BR'), template_category = NULLIF(p->>'template_category', ''),
      template_components = v_comps, variables_config = v_vars, has_dynamic_vars = v_dyn, header_media_url = NULLIF(p->>'header_media_url', ''),
      intervalo_dias = v_int, hora = v_hora, minuto = v_min, dias_semana = v_dias, max_clientes = v_max, acumula = v_acumula, controle = v_controle,
      calendario = v_cal, intervalo_cliente_dias = v_cli, botao_aceita = v_ba, botao_recusa = v_br,
      ao_aceitar = v_modo, fotos_qtd = v_qtd, fotos_repetir_dias = v_rep, fotos_min = v_fmin, lancamento_dias = v_ldias, link_ver_todos = v_link,
      -- Trocar de modelo ou de WhatsApp tira a trava: a categoria do novo modelo é conferida de novo antes de enviar.
      bloqueio_motivo = CASE WHEN x.template_name IS DISTINCT FROM v_tpl OR x.whatsapp_number_id IS DISTINCT FROM v_num THEN NULL ELSE x.bloqueio_motivo END,
      bloqueio_em = CASE WHEN x.template_name IS DISTINCT FROM v_tpl OR x.whatsapp_number_id IS DISTINCT FROM v_num THEN NULL ELSE x.bloqueio_em END,
      proxima_data = CASE WHEN x.ativa AND x.proxima_data IS NOT NULL THEN public.campanha_tamanho_proxima_data(x.proxima_data, v_dias) ELSE x.proxima_data END,
      updated_at = now()
    WHERE x.id = v_id RETURNING * INTO r;
  END IF;
  PERFORM public._campanha_tamanho_log(CASE WHEN v_id IS NULL THEN 'criar' ELSE 'salvar' END, r.id, (p - 'template_components'));
  RETURN to_jsonb(r) || jsonb_build_object('slug', v_slug);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_salvar(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_salvar(jsonb) TO authenticated, service_role;

-- Ligar/desligar. Só liga com modelo de utilidade e sem trava; desligar cancela o envio do dia que ainda não saiu.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_ligar(p_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; v_from date; x record;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  IF COALESCE(p_on, false) THEN
    IF r.bloqueio_motivo IS NOT NULL OR upper(COALESCE(r.template_category, '')) <> 'UTILITY' THEN
      RAISE EXCEPTION 'A mensagem desta campanha não é de utilidade na Meta. Escolha um modelo de utilidade antes de ligar.';
    END IF;
    v_from := CASE WHEN EXISTS (SELECT 1 FROM public.campanha_oferta_snapshot s WHERE s.snapshot_date = v_today) THEN v_today + 1 ELSE v_today END;
    IF r.calendario IS NULL AND r.ultima_execucao_em IS NOT NULL THEN
      v_from := GREATEST(v_from, (r.ultima_execucao_em AT TIME ZONE 'America/Sao_Paulo')::date + r.intervalo_dias);
    END IF;
    UPDATE public.campanha_tamanho_rotinas SET ativa = true, proxima_data = public.campanha_tamanho_proxima_data(v_from, r.dias_semana), updated_at = now()
     WHERE id = p_id RETURNING * INTO r;
  ELSE
    UPDATE public.campanha_tamanho_rotinas SET ativa = false, proxima_data = NULL, updated_at = now() WHERE id = p_id RETURNING * INTO r;
    FOR x IN SELECT e.dispatch_id FROM public.campanha_tamanho_execucoes e JOIN public.dispatch_history d ON d.id = e.dispatch_id
              WHERE e.rotina_id = p_id AND d.status = 'scheduled' LOOP
      UPDATE public.dispatch_history SET status = 'cancelled', completed_at = now() WHERE id = x.dispatch_id AND status = 'scheduled';
      PERFORM public.campanha_tamanho_limpar_envio(x.dispatch_id, 'rotina_desligada');
    END LOOP;
  END IF;
  PERFORM public._campanha_tamanho_log(CASE WHEN COALESCE(p_on, false) THEN 'ligar' ELSE 'desligar' END, p_id, NULL);
  RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_ligar(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_ligar(uuid, boolean) TO authenticated, service_role;

-- Funções da tela que só trocam a conferência de quem pode operar (administrador logado ou operação registrada).
DO $$
DECLARE f text; d text; a text := E'auth.uid() IS NULL OR NOT public.has_role(auth.uid(), \'admin\'::public.app_role)';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.campanha_tamanho_aceite(uuid, text, integer, integer)', 'public.campanha_tamanho_teste(uuid, text, text)', 'public.campanha_tamanho_painel()'] LOOP
    d := pg_get_functiondef(f::regprocedure);
    IF position('_campanha_tamanho_pode' IN d) > 0 THEN CONTINUE; END IF;
    IF position(a IN d) = 0 THEN RAISE EXCEPTION 'conferência de administrador não encontrada em %', f; END IF;
    d := replace(d, a, 'NOT public._campanha_tamanho_pode()');
    IF f LIKE '%painel%' THEN
      d := replace(d, E'jsonb_build_object(\'dia\', x.dia,', E'jsonb_build_object(\'id\', x.id, \'tamanhos\', x.tamanhos, \'assunto\', x.assunto, \'dia\', x.dia,');
      IF position(E'\'tamanhos\', x.tamanhos' IN d) = 0 THEN RAISE EXCEPTION 'histórico do painel não foi ajustado'; END IF;
    END IF;
    EXECUTE d;
  END LOOP;
END $$;

-- 9) Botões configuráveis por campanha --------------------------------------------------------------------------------------
-- Qual botão a cliente tocou, pela configuração da última campanha que ela recebeu nesta instância (nulo = não é botão configurado).
CREATE OR REPLACE FUNCTION public.campanha_oferta_botao_tipo(p_phone text, p_whatsapp_number_id uuid, p_text text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_key text := public.automation_phone_key(p_phone); m record; r record; n text := public._campanha_botao_norm(p_text);
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF length(v_key) <> 10 OR p_whatsapp_number_id IS NULL OR n = '' THEN RETURN NULL; END IF;
  SELECT pm.event_id, pm.rotina_id INTO m FROM public.campanha_oferta_publico pm JOIN public.events e ON e.id = pm.event_id
   WHERE pm.phone_key = v_key AND pm.grupo = 'envio' AND pm.created_at > now() - interval '30 days' AND e.whatsapp_number_id = p_whatsapp_number_id
   ORDER BY pm.created_at DESC LIMIT 1;
  IF m.event_id IS NULL THEN RETURN NULL; END IF;
  SELECT x.botao_aceita, x.botao_recusa INTO r FROM public.campanha_tamanho_rotinas x
   WHERE x.id = m.rotina_id OR (m.rotina_id IS NULL AND x.event_id = m.event_id) ORDER BY x.created_at DESC LIMIT 1;
  RETURN CASE WHEN r.botao_aceita IS NOT NULL AND n = public._campanha_botao_norm(r.botao_aceita) THEN 'quero'
              WHEN r.botao_recusa IS NOT NULL AND n = public._campanha_botao_norm(r.botao_recusa) THEN 'nao_quero' END;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_botao_tipo(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_botao_tipo(text, uuid, text) TO service_role;

-- Reserva da resposta: igual à de sempre; campanha de lançamento não depende da vitrine de ofertas.
CREATE OR REPLACE FUNCTION public.campanha_oferta_botao_claim(p_phone text, p_kind text, p_message_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_key text := public.automation_phone_key(p_phone); m record; v_code text;
BEGIN
  IF length(v_key) <> 10 OR p_kind NOT IN ('quero', 'nao_quero') OR COALESCE(p_message_id, '') = '' THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'invalido');
  END IF;
  SELECT pm.id, pm.event_id, pm.tamanho, pm.is_test, pm.quero_message_id, pm.link_sent_at, pm.nao_quero_at, pm.dispatch_id, pm.assunto, pm.rotina_id,
         e.self_service_slug, e.size_offer_enabled, e.size_offer_buttons_enabled, e.public_catalog_enabled, e.public_catalog_until
    INTO m
    FROM public.campanha_oferta_publico pm JOIN public.events e ON e.id = pm.event_id
   WHERE pm.phone_key = v_key AND pm.grupo = 'envio' AND pm.created_at > now() - interval '30 days'
   ORDER BY pm.created_at DESC LIMIT 1
   FOR UPDATE OF pm;
  IF m.id IS NULL THEN RETURN jsonb_build_object('action', 'none', 'reason', 'sem_campanha'); END IF;
  IF NOT COALESCE(m.size_offer_buttons_enabled, false) THEN RETURN jsonb_build_object('action', 'none', 'reason', 'chave_desligada'); END IF;

  IF p_kind = 'nao_quero' THEN
    UPDATE public.campanha_oferta_publico SET nao_quero_at = COALESCE(nao_quero_at, now()) WHERE id = m.id;
    RETURN jsonb_build_object('action', 'opt_out', 'first', m.nao_quero_at IS NULL, 'is_test', m.is_test, 'member_id', m.id);
  END IF;

  IF m.quero_message_id = p_message_id THEN RETURN jsonb_build_object('action', 'none', 'reason', 'repetido'); END IF;
  IF m.link_sent_at IS NOT NULL AND m.link_sent_at > now() - interval '10 minutes' THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'ja_enviado');
  END IF;
  IF m.assunto = 'lancamento' THEN
    UPDATE public.campanha_oferta_publico SET quero_at = now(), quero_message_id = p_message_id, link_sent_at = now() WHERE id = m.id;
    RETURN jsonb_build_object('action', 'send_link', 'assunto', 'lancamento', 'slug', NULL, 'size', m.tamanho, 'code', NULL,
      'is_test', m.is_test, 'member_id', m.id, 'event_id', m.event_id,
      'link', (SELECT x.link_ver_todos FROM public.campanha_tamanho_rotinas x WHERE x.id = m.rotina_id));
  END IF;
  IF NOT COALESCE(m.size_offer_enabled, false) OR NOT COALESCE(m.public_catalog_enabled, false) OR m.self_service_slug IS NULL
     OR (m.public_catalog_until IS NOT NULL AND m.public_catalog_until <= now()) THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'vitrine_fechada');
  END IF;
  IF NOT m.is_test THEN
    SELECT dr.tracking_code INTO v_code FROM public.dispatch_recipients dr
     WHERE dr.dispatch_id = m.dispatch_id AND public.automation_phone_key(dr.phone) = v_key
       AND dr.status = ANY (ARRAY['sent', 'delivered', 'read'])
       AND COALESCE(dr.sent_at, dr.created_at) > now() - interval '15 days'
       AND dr.tracking_code IS NOT NULL
     ORDER BY COALESCE(dr.sent_at, dr.created_at) DESC LIMIT 1;
  END IF;
  UPDATE public.campanha_oferta_publico SET quero_at = now(), quero_message_id = p_message_id, link_sent_at = now() WHERE id = m.id;
  RETURN jsonb_build_object('action', 'send_link', 'assunto', 'oferta', 'slug', m.self_service_slug, 'size', m.tamanho, 'code', v_code,
                            'is_test', m.is_test, 'member_id', m.id, 'event_id', m.event_id);
END $$;

-- 10) Fotos: só produto aprovado, sem repetir o que ela recebeu em X dias (padrão 60) e primeiro o que ela nunca viu ------------
CREATE OR REPLACE FUNCTION public.campanha_oferta_fotos_reservar(p_member_id uuid, p_tipo text DEFAULT 'botao')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record; r record; v_pick jsonb; v_out jsonb; v_legado boolean;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT pm.id, pm.event_id, pm.tamanho, pm.phone_key, pm.is_test, pm.fotos_at, pm.rotina_id, pm.created_at INTO m
    FROM public.campanha_oferta_publico pm WHERE pm.id = p_member_id FOR UPDATE;
  IF m.id IS NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_cliente'); END IF;
  -- Quem recebeu a campanha ANTES desta regra (envios de 23/12 e 30/12) continua recebendo as fotos como antes; só o vetado sai.
  v_legado := m.rotina_id IS NULL AND NOT m.is_test AND m.created_at < timestamptz '2026-12-31 06:00+00';
  SELECT x.id, x.ao_aceitar, x.fotos_qtd, x.fotos_repetir_dias, x.fotos_min INTO r FROM public.campanha_tamanho_rotinas x
   WHERE x.id = m.rotina_id OR (m.rotina_id IS NULL AND x.event_id = m.event_id) ORDER BY x.created_at DESC LIMIT 1;
  UPDATE public.campanha_oferta_publico SET aceite_tipo = COALESCE(aceite_tipo, p_tipo) WHERE id = m.id;
  IF r.ao_aceitar IS DISTINCT FROM 'fotos' THEN RETURN jsonb_build_object('modo', 'link'); END IF;
  IF m.fotos_at IS NOT NULL THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'fotos_ja_enviadas'); END IF;

  WITH cand AS (
    SELECT i.*, EXISTS (SELECT 1 FROM public.campanha_oferta_fotos f
                         WHERE f.phone_key = m.phone_key AND f.product_id = i.product_id AND NOT f.is_test
                           AND f.status IN ('reservado', 'enviado', 'incerto')) AS visto
      FROM public.campanha_tamanho_itens(r.id, m.tamanho) i
     WHERE (i.pode OR (v_legado AND i.situacao <> 'vetado')) AND i.pares > 0 AND i.jpg IS NOT NULL
       AND (m.is_test OR NOT EXISTS (
            SELECT 1 FROM public.campanha_oferta_fotos f
             WHERE f.phone_key = m.phone_key AND f.product_id = i.product_id AND NOT f.is_test
               AND f.status IN ('reservado', 'enviado', 'incerto')
               AND f.created_at > now() - make_interval(days => r.fotos_repetir_dias)))
  ), um AS (
    SELECT c.*, row_number() OVER (PARTITION BY c.modelo ORDER BY c.visto, c.posicao NULLS LAST, c.desconto_pct DESC, c.product_id) AS rn FROM cand c
  ), mix AS (
    -- tn = quantos pares desse tipo já vieram antes; acima de 2 só entra para completar.
    SELECT c.*, row_number() OVER (PARTITION BY c.tipo ORDER BY c.visto, c.rn, c.posicao NULLS LAST, c.desconto_pct DESC, c.product_id) AS tn FROM um c
  ), pick AS (
    SELECT x.*, row_number() OVER (ORDER BY (x.tn > 2), x.visto, x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id) AS pos FROM mix x
     ORDER BY (x.tn > 2), x.visto, x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id LIMIT r.fotos_qtd
  )
  SELECT jsonb_agg(to_jsonb(p) ORDER BY p.pos) INTO v_pick FROM pick p;
  IF v_pick IS NULL OR jsonb_array_length(v_pick) < r.fotos_min THEN RETURN jsonb_build_object('modo', 'link', 'reason', 'sem_produto_novo'); END IF;

  WITH ins AS (
    INSERT INTO public.campanha_oferta_fotos (member_id, event_id, phone_key, product_id, is_test, posicao, preco_cheio, preco_oferta)
    SELECT m.id, m.event_id, m.phone_key, (p->>'product_id')::uuid, m.is_test, (p->>'pos')::integer, (p->>'preco_cheio')::numeric, (p->>'preco_oferta')::numeric
      FROM jsonb_array_elements(v_pick) p
    RETURNING id, product_id
  )
  SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'produto', p->>'produto', 'cor', p->>'cor', 'tamanho', p->>'tamanho',
           'preco_cheio', (p->>'preco_cheio')::numeric, 'preco_oferta', (p->>'preco_oferta')::numeric, 'desconto_pct', (p->>'desconto_pct')::numeric,
           'imagem', p->>'jpg') ORDER BY (p->>'pos')::integer)
    INTO v_out FROM ins i JOIN jsonb_array_elements(v_pick) p ON (p->>'product_id')::uuid = i.product_id;
  UPDATE public.campanha_oferta_publico SET fotos_at = now() WHERE id = m.id;
  RETURN jsonb_build_object('modo', 'fotos', 'fotos', v_out);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_fotos_reservar(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_fotos_reservar(uuid, text) TO service_role;

-- Conferência na hora de cada foto. Lançamento: preço cheio e estoque de agora (sem lote de oferta).
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_conferir(p_foto_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f record; v record; l record; v_jpg text;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.id, x.event_id, x.product_id, x.status, pm.assunto INTO f
    FROM public.campanha_oferta_fotos x JOIN public.campanha_oferta_publico pm ON pm.id = x.member_id WHERE x.id = p_foto_id FOR UPDATE OF x;
  IF f.id IS NULL OR f.status <> 'reservado' THEN RETURN jsonb_build_object('ok', false, 'reason', 'nao_reservada'); END IF;
  v_jpg := public.campanha_oferta_foto_jpg(f.product_id);
  IF f.assunto = 'lancamento' THEN
    SELECT p.name AS produto, p.color AS cor, p.size AS tamanho, p.price::numeric AS preco INTO l
      FROM public.pos_products p WHERE p.id = f.product_id AND p.is_active AND p.stock > 0 AND p.price > 0;
    IF l.preco IS NULL OR v_jpg IS NULL THEN
      UPDATE public.campanha_oferta_fotos SET status = 'sem_lote' WHERE id = f.id;
      RETURN jsonb_build_object('ok', false, 'reason', 'sem_lote');
    END IF;
    UPDATE public.campanha_oferta_fotos SET preco_cheio = l.preco, preco_oferta = l.preco WHERE id = f.id;
    RETURN jsonb_build_object('ok', true, 'product_id', f.product_id, 'produto', l.produto, 'cor', l.cor, 'tamanho', l.tamanho,
      'preco_cheio', l.preco, 'preco_oferta', l.preco, 'desconto_pct', 0, 'imagem', v_jpg);
  END IF;
  SELECT i.produto, i.cor, i.tamanho, i.preco_cheio, i.preco_oferta, i.desconto_pct, i.imagem, i.pares_restantes INTO v
    FROM public.campanha_vitrine_itens(f.event_id, NULL, 1, 0, ARRAY[f.product_id]) i;
  IF v.preco_oferta IS NULL OR COALESCE(v.pares_restantes, 0) <= 0 OR v_jpg IS NULL THEN
    UPDATE public.campanha_oferta_fotos SET status = 'sem_lote' WHERE id = f.id;
    RETURN jsonb_build_object('ok', false, 'reason', 'sem_lote');
  END IF;
  UPDATE public.campanha_oferta_fotos SET preco_cheio = v.preco_cheio, preco_oferta = v.preco_oferta WHERE id = f.id;
  RETURN jsonb_build_object('ok', true, 'product_id', f.product_id, 'produto', v.produto, 'cor', v.cor, 'tamanho', v.tamanho,
    'preco_cheio', v.preco_cheio, 'preco_oferta', v.preco_oferta, 'desconto_pct', v.desconto_pct, 'imagem', v_jpg);
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_conferir(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_conferir(uuid) TO service_role;

-- "EU QUERO" respondido em cima de uma foto da campanha: marca a foto, para ligar a venda fechada pela equipe à campanha.
CREATE OR REPLACE FUNCTION public.campanha_oferta_foto_quero(p_foto_message_id text, p_message_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF COALESCE(p_foto_message_id, '') = '' THEN RETURN false; END IF;
  UPDATE public.campanha_oferta_fotos SET quero_at = now(), quero_message_id = p_message_id
   WHERE message_id = p_foto_message_id AND quero_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;
REVOKE ALL ON FUNCTION public.campanha_oferta_foto_quero(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_foto_quero(text, text) TO service_role;

-- 11) Prévia: mesma escolha da reserva (só aprovados), sem gravar nada ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_previa(p_id uuid, p_size text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r public.campanha_tamanho_rotinas%ROWTYPE; v_size text; v_slug text; v_fotos jsonb; v_total integer; v_sem jsonb; v_pend integer; v_vet integer;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = p_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  v_size := COALESCE(NULLIF(p_size, ''), r.tamanhos[1]);
  IF v_size IS NULL OR NOT (v_size = ANY (r.tamanhos)) THEN RAISE EXCEPTION 'Número fora da campanha.'; END IF;
  SELECT e.self_service_slug INTO v_slug FROM public.events e WHERE e.id = r.event_id;

  WITH todos AS MATERIALIZED (
    SELECT i.* FROM public.campanha_tamanho_itens(r.id, v_size) i WHERE i.pares > 0
  ), um AS (
    SELECT t.*, row_number() OVER (PARTITION BY t.modelo ORDER BY t.posicao NULLS LAST, t.desconto_pct DESC, t.product_id) AS rn
      FROM todos t WHERE t.pode AND t.jpg IS NOT NULL
  ), mix AS (
    SELECT c.*, row_number() OVER (PARTITION BY c.tipo ORDER BY c.rn, c.posicao NULLS LAST, c.desconto_pct DESC, c.product_id) AS tn FROM um c
  ), pick AS (
    SELECT x.*, row_number() OVER (ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id) AS pos FROM mix x
     ORDER BY (x.tn > 2), x.rn, x.posicao NULLS LAST, x.desconto_pct DESC, x.product_id LIMIT r.fotos_qtd
  ), sem AS (
    SELECT DISTINCT t.webp AS u FROM todos t WHERE t.pode AND t.jpg IS NULL
  )
  SELECT (SELECT count(*) FROM um),
         (SELECT jsonb_agg(jsonb_build_object('product_id', p.product_id, 'produto', p.produto, 'cor', p.cor, 'tamanho', p.tamanho,
                   'preco_cheio', p.preco_cheio, 'preco_oferta', p.preco_oferta, 'desconto_pct', p.desconto_pct, 'imagem', p.jpg) ORDER BY p.pos) FROM pick p),
         (SELECT jsonb_agg(s.u) FROM (SELECT u FROM sem WHERE u IS NOT NULL ORDER BY u LIMIT 60) s),
         (SELECT count(DISTINCT t.modelo) FROM todos t WHERE t.situacao = 'pendente'),
         (SELECT count(DISTINCT t.modelo) FROM todos t WHERE t.situacao = 'vetado')
    INTO v_total, v_fotos, v_sem, v_pend, v_vet;
  RETURN jsonb_build_object('tamanho', v_size, 'slug', v_slug, 'assunto', r.assunto, 'ao_aceitar', r.ao_aceitar, 'fotos_qtd', r.fotos_qtd, 'fotos_min', r.fotos_min,
                            'link_ver_todos', r.link_ver_todos, 'produtos_com_foto', COALESCE(v_total, 0), 'fotos', COALESCE(v_fotos, '[]'::jsonb),
                            'fotos_sem_copia', COALESCE(v_sem, '[]'::jsonb), 'modelos_aguardando', COALESCE(v_pend, 0), 'modelos_vetados', COALESCE(v_vet, 0));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_previa(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_previa(uuid, text) TO authenticated, service_role;

-- Resumo por número: clientes, ofertas e (novo) lançamentos de hoje.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_resumo(p_event_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_day date;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT max(s.snapshot_date) INTO v_day FROM public.campanha_oferta_snapshot s;
  RETURN jsonb_build_object(
    'foto', v_day,
    'foto_de_hoje', v_day IS NOT NULL AND v_day = (now() AT TIME ZONE 'America/Sao_Paulo')::date,
    'tamanhos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('tamanho', n.t, 'clientes', COALESCE(c.n, 0), 'produtos', COALESCE(i.itens, 0), 'pares', COALESCE(p.pares, 0),
                                          'lancamentos', COALESCE(l.n, 0), 'lancamentos_pares', COALESCE(l.pares, 0)) ORDER BY n.t)
      FROM (SELECT to_char(g, 'FM00') AS t FROM generate_series(33, 44) g) n
      LEFT JOIN (
        SELECT cu.shoe_size AS t, count(*) AS n FROM public.customers_unified cu
         WHERE cu.shoe_size IS NOT NULL AND cu.merged_into_id IS NULL AND cu.shoe_size ~ '^[0-9]{2}$'
           AND cu.classificacao_disparo IN ('quente', 'morno') AND cu.phone_e164 IS NOT NULL
           AND NOT COALESCE(cu.is_archived, false) AND NOT COALESCE(cu.opt_out_mass_dispatch, false) AND NOT COALESCE(cu.is_banned, false)
         GROUP BY cu.shoe_size) c ON c.t = n.t
      LEFT JOIN (SELECT v.tamanho AS t, v.itens FROM public.campanha_vitrine_tamanhos(p_event_id) v) i ON i.t = n.t
      LEFT JOIN (
        SELECT s.tamanho AS t, sum(s.pares_em_oferta) AS pares FROM public.campanha_oferta_snapshot s
         WHERE s.snapshot_date = v_day AND s.store_id = '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND s.regra_aplicada IS NOT NULL
           AND s.pares_em_oferta > 0 AND COALESCE(s.tem_foto, false)
         GROUP BY s.tamanho) p ON p.t = n.t
      LEFT JOIN (SELECT x.tamanho AS t, count(*) AS n, sum(x.pares) AS pares FROM public.campanha_lancamento_itens(NULL, 15) x GROUP BY x.tamanho) l ON l.t = n.t), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_resumo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_resumo(uuid) TO authenticated, service_role;

-- 12) Aprovação dos produtos (por modelo, separada para ofertas e lançamentos) ---------------------------------------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_aprovacao_lista(p_rotina uuid, p_size text DEFAULT NULL, p_status text DEFAULT 'pendente',
  p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_sizes text[];
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT x.id, x.assunto, x.tamanhos INTO r FROM public.campanha_tamanho_rotinas x WHERE x.id = p_rotina;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('pendente', 'aprovado', 'vetado') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  v_sizes := CASE WHEN COALESCE(p_size, '') <> '' THEN ARRAY[p_size] ELSE r.tamanhos END;
  RETURN (
    WITH it AS MATERIALIZED (
      SELECT i.* FROM unnest(v_sizes) t CROSS JOIN LATERAL public.campanha_tamanho_itens(r.id, t) i WHERE i.pares > 0
    ), mod AS (
      SELECT i.modelo, min(i.situacao) AS situacao, min(i.produto) AS produto, min(i.tipo) AS tipo,
             array_agg(DISTINCT i.cor ORDER BY i.cor) FILTER (WHERE i.cor IS NOT NULL) AS cores,
             array_agg(DISTINCT i.tamanho ORDER BY i.tamanho) AS tamanhos, sum(i.pares) AS pares, count(*) AS itens,
             min(i.preco_oferta) AS preco_de, max(i.preco_cheio) AS preco_cheio, max(i.desconto_pct) AS desconto_max,
             min(COALESCE(i.jpg, i.webp)) AS imagem, bool_or(i.jpg IS NOT NULL) AS foto_ok
        FROM it i GROUP BY i.modelo
    )
    SELECT jsonb_build_object('assunto', r.assunto,
      'totais', (SELECT jsonb_build_object('pendente', count(*) FILTER (WHERE m.situacao = 'pendente'), 'aprovado', count(*) FILTER (WHERE m.situacao = 'aprovado'),
                                           'vetado', count(*) FILTER (WHERE m.situacao = 'vetado')) FROM mod m),
      'modelos', COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.produto, q.modelo) FROM (
          SELECT m.* FROM mod m WHERE p_status IS NULL OR m.situacao = p_status ORDER BY m.produto, m.modelo
          LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200) OFFSET GREATEST(COALESCE(p_offset, 0), 0)) q), '[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_aprovacao_lista(uuid, text, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_aprovacao_lista(uuid, text, text, integer, integer) TO authenticated, service_role;

-- Aprovar, vetar ou devolver para "aguardando" (p_status = 'pendente'). Fica gravado quem decidiu.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_aprovar(p_assunto text, p_modelos text[], p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n integer; v_mod text[];
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'Apenas administradores.'; END IF;
  IF p_assunto IS NULL OR p_assunto NOT IN ('oferta', 'lancamento') THEN RAISE EXCEPTION 'Assunto inválido: ofertas ou lançamentos.'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('aprovado', 'vetado', 'pendente') THEN RAISE EXCEPTION 'Escolha aprovar ou vetar.'; END IF;
  SELECT array_agg(DISTINCT btrim(x)) INTO v_mod FROM unnest(COALESCE(p_modelos, '{}'::text[])) x WHERE btrim(COALESCE(x, '')) <> '';
  IF v_mod IS NULL OR array_length(v_mod, 1) > 500 THEN RAISE EXCEPTION 'Informe de 1 a 500 modelos.'; END IF;
  IF p_status = 'pendente' THEN
    DELETE FROM public.campanha_tamanho_aprovacoes WHERE assunto = p_assunto AND modelo = ANY (v_mod);
  ELSE
    INSERT INTO public.campanha_tamanho_aprovacoes (assunto, modelo, status, decidido_por)
    SELECT p_assunto, x, p_status, public._campanha_tamanho_ator() FROM unnest(v_mod) x
    ON CONFLICT (assunto, modelo) DO UPDATE SET status = EXCLUDED.status, decidido_por = EXCLUDED.decidido_por, decidido_em = now()
     WHERE campanha_tamanho_aprovacoes.status IS DISTINCT FROM EXCLUDED.status;
  END IF;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM public._campanha_tamanho_log('produtos_' || p_status, NULL, jsonb_build_object('assunto', p_assunto, 'modelos', to_jsonb(v_mod)));
  RETURN jsonb_build_object('ok', true, 'alterados', n);
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_aprovar(text, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_aprovar(text, text[], text) TO authenticated, service_role;

-- 13) Medição de uma execução: funil, "EU QUERO" na foto e compra em 7 dias de quem recebeu × grupo de comparação ---------------
CREATE OR REPLACE FUNCTION public.campanha_tamanho_resultado(p_execucao uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x record; v_ini timestamptz; v_fim timestamptz; v_out jsonb;
BEGIN
  IF NOT public._campanha_tamanho_pode() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT e.id, e.dia, e.status, e.motivo, e.dispatch_id, e.publico, e.controle, e.tamanhos, e.assunto, e.created_at, d.sent_count, d.started_at INTO x
    FROM public.campanha_tamanho_execucoes e LEFT JOIN public.dispatch_history d ON d.id = e.dispatch_id WHERE e.id = p_execucao;
  IF x.id IS NULL THEN RAISE EXCEPTION 'Execução não encontrada.'; END IF;
  v_ini := COALESCE(x.started_at, x.created_at); v_fim := v_ini + interval '7 days';
  WITH mem AS MATERIALIZED (
    SELECT m.id, m.grupo, m.customer_id, m.quero_at, m.fotos_enviadas FROM public.campanha_oferta_publico m
     WHERE m.dispatch_id = x.dispatch_id AND x.dispatch_id IS NOT NULL AND NOT m.is_test
  ), eq AS (
    SELECT DISTINCT f.member_id FROM public.campanha_oferta_fotos f JOIN mem ON mem.id = f.member_id WHERE f.quero_at IS NOT NULL
  ), comp AS (
    SELECT m.id, m.grupo, count(*) AS vendas, sum(ps.total) AS receita
      FROM mem m JOIN public.pos_sales ps ON ps.customer_unified_id = m.customer_id
     WHERE m.customer_id IS NOT NULL AND ps.created_at >= v_ini AND ps.created_at < v_fim
       AND ps.status IN ('completed', 'paid', 'pending_sync') AND ps.status_cancelamento::text IS DISTINCT FROM 'cancelado'
     GROUP BY m.id, m.grupo
  ), g AS (
    SELECT q.grupo, (SELECT count(*) FROM mem WHERE mem.grupo = q.grupo) AS clientes,
           (SELECT count(*) FROM comp WHERE comp.grupo = q.grupo) AS compraram,
           (SELECT COALESCE(sum(comp.receita), 0) FROM comp WHERE comp.grupo = q.grupo) AS receita
      FROM (VALUES ('envio'), ('controle')) q(grupo)
  )
  SELECT jsonb_build_object(
    'dia', x.dia, 'status', x.status, 'assunto', x.assunto, 'tamanhos', x.tamanhos, 'janela_ate', v_fim, 'janela_aberta', now() < v_fim,
    'enviadas', COALESCE(x.sent_count, 0),
    'aceitaram', (SELECT count(*) FROM mem WHERE mem.quero_at IS NOT NULL),
    'fotos', (SELECT COALESCE(sum(mem.fotos_enviadas), 0) FROM mem),
    'eu_quero', (SELECT count(*) FROM eq),
    'eu_quero_compraram', (SELECT count(*) FROM comp JOIN eq ON eq.member_id = comp.id),
    'eu_quero_receita', (SELECT COALESCE(sum(comp.receita), 0) FROM comp JOIN eq ON eq.member_id = comp.id),
    'grupos', (SELECT jsonb_object_agg(g.grupo, jsonb_build_object('clientes', g.clientes, 'compraram', g.compraram, 'receita', round(g.receita, 2),
                 'pct', CASE WHEN g.clientes > 0 THEN round(100.0 * g.compraram / g.clientes, 1) ELSE 0 END)) FROM g))
    INTO v_out;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_resultado(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_resultado(uuid) TO authenticated, service_role;

-- 14) Operação pelo banco/serviço (sem login de administrador), sempre com o nome de quem opera gravado na auditoria ---------
-- Nenhuma ação daqui envia mensagem: o envio só existe com a campanha ligada, e "ligar" exige o texto da autorização do dono.
CREATE OR REPLACE FUNCTION public.campanha_tamanho_op(p_acao text, p jsonb DEFAULT '{}'::jsonb, p_ator text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_ator text := btrim(COALESCE(p_ator, '')); v_id uuid := NULLIF(p->>'id', '')::uuid; r record; v jsonb;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_ator = '' OR length(v_ator) > 80 THEN RAISE EXCEPTION 'Informe quem está operando (p_ator).'; END IF;
  PERFORM set_config('campanha_tamanho.op_ator', v_ator, true);
  CASE COALESCE(p_acao, '')
    WHEN 'painel' THEN RETURN public.campanha_tamanho_painel();
    WHEN 'resumo' THEN RETURN public.campanha_tamanho_resumo(NULL);
    WHEN 'previa' THEN RETURN public.campanha_tamanho_previa(v_id, p->>'tamanho');
    WHEN 'resultado' THEN RETURN public.campanha_tamanho_resultado(NULLIF(p->>'execucao', '')::uuid);
    WHEN 'salvar' THEN RETURN public.campanha_tamanho_salvar(p);
    WHEN 'calendario' THEN
      SELECT * INTO r FROM public.campanha_tamanho_rotinas WHERE id = v_id;
      IF r.id IS NULL THEN RAISE EXCEPTION 'Campanha não encontrada.'; END IF;
      RETURN public.campanha_tamanho_salvar(jsonb_build_object('id', r.id, 'nome', r.nome, 'whatsapp_number_id', r.whatsapp_number_id, 'template_name', r.template_name,
        'template_language', r.template_language, 'template_category', r.template_category, 'template_components', r.template_components,
        'variables_config', r.variables_config, 'header_media_url', r.header_media_url, 'calendario', p->'calendario')
        || CASE WHEN p ? 'intervalo_cliente_dias' THEN jsonb_build_object('intervalo_cliente_dias', p->'intervalo_cliente_dias') ELSE '{}'::jsonb END
        || CASE WHEN p ? 'hora' THEN jsonb_build_object('hora', p->'hora', 'minuto', COALESCE(p->'minuto', '0'::jsonb)) ELSE '{}'::jsonb END);
    WHEN 'ligar' THEN
      IF btrim(COALESCE(p->>'autorizacao', '')) = '' THEN RAISE EXCEPTION 'Para ligar, informe em "autorizacao" as palavras do dono autorizando.'; END IF;
      v := public.campanha_tamanho_ligar(v_id, true);
      PERFORM public._campanha_tamanho_log('ligar_autorizacao', v_id, jsonb_build_object('autorizacao', left(p->>'autorizacao', 500)));
      RETURN v;
    WHEN 'desligar' THEN RETURN public.campanha_tamanho_ligar(v_id, false);
    WHEN 'aprovacao_lista' THEN
      RETURN public.campanha_tamanho_aprovacao_lista(v_id, p->>'tamanho', CASE WHEN p ? 'status' THEN p->>'status' ELSE 'pendente' END,
        COALESCE((p->>'limite')::integer, 50), COALESCE((p->>'pular')::integer, 0));
    WHEN 'aprovar', 'vetar', 'voltar_pendente' THEN
      RETURN public.campanha_tamanho_aprovar(p->>'assunto', ARRAY(SELECT jsonb_array_elements_text(COALESCE(p->'modelos', '[]'::jsonb))),
        CASE p_acao WHEN 'aprovar' THEN 'aprovado' WHEN 'vetar' THEN 'vetado' ELSE 'pendente' END);
    WHEN 'teste' THEN RETURN public.campanha_tamanho_teste(v_id, p->>'telefone', p->>'tamanho');
    ELSE RAISE EXCEPTION 'Ação desconhecida: %. Use painel, resumo, previa, resultado, salvar, calendario, ligar, desligar, aprovacao_lista, aprovar, vetar, voltar_pendente ou teste.', p_acao;
  END CASE;
END $$;
REVOKE ALL ON FUNCTION public.campanha_tamanho_op(text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_tamanho_op(text, jsonb, text) TO service_role;
