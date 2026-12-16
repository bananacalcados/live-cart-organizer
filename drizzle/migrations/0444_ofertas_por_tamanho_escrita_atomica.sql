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


CREATE OR REPLACE FUNCTION public.campanha_oferta_cart_write(p_order_id uuid,p_expected_products jsonb,p_products jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $fn$
DECLARE o record; p jsonb;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF o.id IS NULL OR o.is_paid OR coalesce(o.paid_externally,false) OR o.stage='cancelled' THEN RAISE EXCEPTION 'Carrinho indisponível.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.events e WHERE e.id=o.event_id AND e.size_offer_enabled) THEN RAISE EXCEPTION 'Oferta desligada.'; END IF;
  IF o.products IS DISTINCT FROM p_expected_products THEN RAISE EXCEPTION 'Carrinho mudou. Confira e tente novamente.'; END IF;
  IF jsonb_typeof(p_products)<>'array' OR jsonb_array_length(p_products)>100 THEN RAISE EXCEPTION 'Itens inválidos.'; END IF;
  -- Somente chamada interna com preço já resolvido no servidor; nenhuma entrada financeira do browser.
  UPDATE public.orders SET products=p_products WHERE id=o.id AND products IS DISTINCT FROM p_products;
  INSERT INTO public.campanha_oferta_pedido_itens(order_id,product_id,event_id,quantity,unit_price,full_price,snapshot_date,regra,desconto_pct,manual)
  SELECT o.id,(x->'size_offer'->>'product_id')::uuid,o.event_id,(x->>'quantity')::integer,(x->>'price')::numeric,
    (x->'size_offer'->>'preco_cheio')::numeric,nullif(x->'size_offer'->>'snapshot_date','')::date,
    x->'size_offer'->>'regra',(x->'size_offer'->>'desconto_pct')::numeric,coalesce((x->'size_offer'->>'manual')::boolean,false)
  FROM jsonb_array_elements(p_products) x WHERE x ? 'size_offer'
  ON CONFLICT(order_id,product_id) DO UPDATE SET quantity=excluded.quantity,unit_price=excluded.unit_price,full_price=excluded.full_price,
    snapshot_date=excluded.snapshot_date,regra=excluded.regra,desconto_pct=excluded.desconto_pct,manual=excluded.manual,removed_at=null,removed_reason=null,updated_at=now()
  WHERE campanha_oferta_pedido_itens.quantity IS DISTINCT FROM excluded.quantity
     OR campanha_oferta_pedido_itens.unit_price IS DISTINCT FROM excluded.unit_price
     OR campanha_oferta_pedido_itens.removed_at IS NOT NULL;
  RETURN (SELECT to_jsonb(r) FROM (SELECT id,customer_id,products,is_paid,paid_externally,stage,cashback_id,cashback_amount,discount_type,discount_value,origin,attribution FROM public.orders WHERE id=o.id) r);
END $fn$;
REVOKE ALL ON FUNCTION public.campanha_oferta_cart_write(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_cart_write(uuid,jsonb,jsonb) TO service_role;

-- Um único evento de campanha possui o seu público e seu disparo, sem escolher outro por data.
CREATE OR REPLACE FUNCTION public.campanha_oferta_publico_vincular(p_campanha text,p_dispatch_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $fn$
DECLARE n integer;
BEGIN
  IF NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.dispatch_history WHERE id=p_dispatch_id) THEN RAISE EXCEPTION 'Disparo não encontrado.'; END IF;
  UPDATE public.campanha_oferta_publico SET dispatch_id=p_dispatch_id
    WHERE campanha=p_campanha AND NOT is_test AND dispatch_id IS DISTINCT FROM p_dispatch_id;
  GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $fn$;
REVOKE ALL ON FUNCTION public.campanha_oferta_publico_vincular(text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_publico_vincular(text,uuid) TO authenticated;
