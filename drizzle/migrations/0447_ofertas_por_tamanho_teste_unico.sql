CREATE OR REPLACE FUNCTION public.campanha_oferta_publico_montar(
  p_campanha text, p_event_id uuid, p_size text, p_classes text[] DEFAULT ARRAY['quente', 'morno'],
  p_control_pct numeric DEFAULT NULL, p_limit integer DEFAULT 500, p_test_phone text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
  v_pct numeric; v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 200);
  v_digits text; v_key text; v_cust record; v_camp text := btrim(COALESCE(p_campanha, ''));
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_camp = '' OR length(v_camp) > 80 THEN RAISE EXCEPTION 'Informe o nome da campanha (até 80 letras).'; END IF;
  IF COALESCE(p_size, '') !~ '^[0-9]{2}$' THEN RAISE EXCEPTION 'Informe o número (dois dígitos).'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.size_offer_enabled) THEN RAISE EXCEPTION 'Ligue ofertas por tamanho neste evento.'; END IF;
  IF EXISTS(SELECT 1 FROM public.campanha_oferta_publico m WHERE m.campanha=v_camp AND m.event_id<>p_event_id) THEN RAISE EXCEPTION 'Use um nome de campanha diferente para cada evento.'; END IF;

  IF p_test_phone IS NOT NULL THEN
    v_digits := regexp_replace(p_test_phone, '\D', '', 'g');
    IF length(v_digits) IN (10, 11) THEN v_digits := '55' || v_digits; END IF;
    v_key := public.automation_phone_key(v_digits);
    IF v_digits !~ '^55[0-9]{10,11}$' OR length(v_key) <> 10 THEN RAISE EXCEPTION 'Telefone de teste inválido: use DDD + número.'; END IF;
    SELECT c.id, c.name INTO v_cust FROM public.customers_unified c
     WHERE c.phone_suffix8 = right(v_key, 8) AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
     ORDER BY c.last_purchase_at DESC NULLS LAST LIMIT 1;
    DELETE FROM public.campanha_oferta_publico WHERE campanha=v_camp AND is_test AND phone_key<>v_key;
    INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo, is_test)
    VALUES (v_camp, p_event_id, p_size, v_cust.id, v_digits, v_key, v_cust.name, 'teste', 'envio', true)
    ON CONFLICT (campanha, phone_key) DO UPDATE
      SET event_id = EXCLUDED.event_id, tamanho = EXCLUDED.tamanho, is_test = true, grupo = 'envio', created_at = now(),
          quero_at = NULL, quero_message_id = NULL, link_sent_at = NULL, nao_quero_at = NULL;
    RETURN jsonb_build_object('teste', true, 'campanha', v_camp, 'tamanho', p_size, 'envio', 1, 'controle', 0,'token',(SELECT m.id FROM public.campanha_oferta_publico m WHERE m.campanha=v_camp AND m.phone_key=v_key));
  END IF;

  SELECT COALESCE(p_control_pct, e.size_offer_control_pct, 0) INTO v_pct FROM public.events e WHERE e.id = p_event_id;
  v_pct := LEAST(GREATEST(COALESCE(v_pct, 0), 0), 50);

  INSERT INTO public.campanha_oferta_publico (campanha, event_id, tamanho, customer_id, phone, phone_key, nome, classificacao, grupo)
  SELECT v_camp, p_event_id, p_size, c.id, c.phone_e164, k.key, c.name, c.classificacao_disparo,
    CASE WHEN (abs(hashtextextended(c.id::text || ':' || v_camp, 0)) % 10000) < round(v_pct * 100) THEN 'controle' ELSE 'envio' END
  FROM public.customers_unified c
  CROSS JOIN LATERAL (SELECT public.automation_phone_key(c.phone_e164) AS key) k
  WHERE c.shoe_size = p_size AND c.merged_into_id IS NULL AND NOT COALESCE(c.is_archived, false)
    AND c.phone_e164 IS NOT NULL AND length(k.key) = 10
    AND NOT COALESCE(c.opt_out_mass_dispatch, false) AND NOT COALESCE(c.is_banned, false)
    AND NOT EXISTS (
      SELECT 1 FROM public.dispatch_touch_limits lim
      WHERE lim.classificacao=c.classificacao_disparo
        AND (NOT ('oferta'=ANY(lim.tipos_permitidos))
          OR (SELECT count(*) FROM public.dispatch_recipients dr WHERE dr.unified_customer_id=c.id
               AND (dr.status IN ('sent','delivered','read','pending','leased'))
               AND dr.created_at>=date_trunc('month',now())) >= lim.cota_mensal
          OR EXISTS (SELECT 1 FROM public.dispatch_recipients dr WHERE dr.unified_customer_id=c.id
            AND dr.status IN ('sent','delivered','read','pending','leased')
            AND coalesce(dr.sent_at,dr.created_at)>now()-make_interval(days=>lim.min_dias_entre_toques)))
    )
    AND c.classificacao_disparo = ANY (COALESCE(p_classes, ARRAY['quente', 'morno']))
    AND NOT EXISTS (SELECT 1 FROM public.automation_opt_outs x WHERE x.phone_key = k.key)
  ORDER BY hashtextextended(c.id::text || ':' || v_camp, 1)
  LIMIT v_limit
  ON CONFLICT (campanha, phone_key) DO NOTHING;

  RETURN (SELECT jsonb_build_object('teste', false, 'campanha', v_camp, 'tamanho', p_size, 'controle_pct', v_pct,
            'envio', count(*) FILTER (WHERE m.grupo = 'envio' AND NOT m.is_test),
            'controle', count(*) FILTER (WHERE m.grupo = 'controle' AND NOT m.is_test))
          FROM public.campanha_oferta_publico m WHERE m.campanha = v_camp);
END $fn$;


CREATE OR REPLACE FUNCTION public.campanha_vitrine_tamanhos(p_event_id uuid) RETURNS TABLE(tamanho text,itens integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $fn$
 WITH ids AS(
 SELECT s.product_id FROM public.campanha_oferta_snapshot s
 WHERE s.snapshot_date=(SELECT max(snapshot_date) FROM public.campanha_oferta_snapshot)
 AND s.store_id='1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND s.regra_aplicada IS NOT NULL AND s.pares_em_oferta>0 AND s.tem_foto
 UNION SELECT a.product_id FROM public.campanha_oferta_vitrine_ajustes a WHERE a.event_id=p_event_id AND a.added AND a.offer_price>0
 )
 SELECT p.size,count(*)::integer FROM ids JOIN public.pos_products p ON p.id=ids.product_id
 WHERE p.store_id='1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' AND p.is_active AND p.cost_price>0 AND p.size ~ '^[0-9]{2}$'
 AND NOT EXISTS(SELECT 1 FROM public.campanha_oferta_vitrine_ajustes a WHERE a.event_id=p_event_id AND a.product_id=p.id AND a.hidden)
 AND EXISTS(SELECT 1 FROM public.products_master m JOIN public.product_color_photos f ON f.master_id=m.id WHERE m.sku_root=p.parent_sku
 AND f.color_key IN(public.erp_photo_color_key(m.id,p.color),'geral') AND coalesce(f.url_medium,f.url_full,f.url_thumb) IS NOT NULL)
 GROUP BY p.size ORDER BY p.size;
$fn$;
