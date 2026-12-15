-- 1) Link próprio para reposição de troca: nasce só quando o novo par é despachado
--    (antes disso a página pública avançaria etapas sozinha e mentiria "enviado").
DO $mig$
DECLARE
  def text := pg_get_functiondef('public.ensure_shipment_tracking_for_sale()'::regprocedure);
  anchor text := E'  IF NEW.status NOT IN (''paid'', ''completed'') THEN';
  branch text := $b$  IF NEW.status = 'conditional' AND NEW.payment_details->>'exchange_replacement' = 'true' THEN
    IF NEW.shipped_at IS NULL
       OR COALESCE(NEW.status_cancelamento::text, 'ativo') <> 'ativo'
       OR COALESCE(NEW.is_store_pickup, false)
       OR EXISTS (SELECT 1 FROM public.shipment_simulations WHERE sale_id = NEW.id) THEN
      RETURN NEW;
    END IF;
    -- mesmo pacote (mesmo código real) = um link só
    IF nullif(btrim(coalesce(NEW.tracking_code, '')), '') IS NOT NULL THEN
      SELECT * INTO v_master FROM public.shipment_simulations s
       WHERE s.real_tracking_code = btrim(NEW.tracking_code) AND s.merged_into_id IS NULL
         AND s.kind = 'order' AND s.created_at > now() - interval '30 days'
       ORDER BY s.created_at LIMIT 1;
    END IF;
    INSERT INTO public.shipment_simulations (
      tracking_code, sale_id, kind, fulfillment, stage, stage_started_at, stage_history,
      customer_name, customer_phone, order_reference,
      destination_city, destination_state, posted_at, status, merged_into_id,
      real_tracking_code, real_carrier
    ) VALUES (
      public.gen_shipment_public_code(), NEW.id, 'order', 'carrier', 'enviado',
      COALESCE(NEW.paid_at, NEW.created_at, now()), jsonb_build_object('enviado', NEW.shipped_at),
      NEW.customer_name, NEW.customer_phone, upper(substr(NEW.id::text, 1, 8)),
      NEW.customer_city, NEW.customer_state, COALESCE(NEW.paid_at, NEW.created_at, now()), 'active', v_master.id,
      nullif(btrim(coalesce(NEW.tracking_code, '')), ''), nullif(btrim(coalesce(NEW.tracking_carrier, NEW.shipping_carrier, '')), '')
    )
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;
$b$;
BEGIN
  IF position(anchor in def) = 0 THEN RAISE EXCEPTION 'ensure_shipment_tracking_for_sale mudou: âncora não encontrada'; END IF;
  IF position('exchange_replacement' in def) > 0 THEN RETURN; END IF;
  EXECUTE replace(def, anchor, branch || anchor);
END
$mig$;

-- 2) Ficha do chat: cada troca traz o envio do novo par
DROP FUNCTION public.chat_sale_exchanges(uuid[]);
CREATE FUNCTION public.chat_sale_exchanges(p_sale_ids uuid[])
 RETURNS TABLE(id uuid, sale_id uuid, codigo text, tipo text, status text, created_at timestamp with time zone, reverse_code text, valid_until date, tracking_status text, tracking_posted_at timestamp with time zone, tracking_delivered_at timestamp with time zone, tracking_last_event text, tracking_checked_at timestamp with time zone,
  replacement_sale_id uuid, replacement_shipped_at timestamp with time zone, replacement_real_code text, replacement_carrier text, replacement_public_code text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_team_member(auth.uid()) THEN RAISE EXCEPTION 'Sem acesso'; END IF;
 IF coalesce(array_length(p_sale_ids,1),0)>100 THEN RAISE EXCEPTION 'Máximo de 100 pedidos'; END IF;
 RETURN QUERY
 SELECT t.id, t.pedido_original_id, t.codigo_devolucao, t.tipo::text, t.status::text, t.created_at, t.codigo_postagem_reversa,
  r.valid_until::date, r.tracking_status, r.tracking_posted_at, r.tracking_delivered_at, r.tracking_last_event, r.tracking_checked_at,
  n.id, n.shipped_at, nullif(btrim(coalesce(n.tracking_code,'')),''), nullif(btrim(coalesce(n.tracking_carrier,'')),''),
  coalesce(m.tracking_code, s.tracking_code)
 FROM public.trocas_devolucoes t
 LEFT JOIN LATERAL (SELECT x.* FROM public.correios_reverse_shipments x WHERE x.codigo_objeto=t.codigo_postagem_reversa ORDER BY x.created_at DESC LIMIT 1) r ON true
 LEFT JOIN public.pos_sales n ON n.id = t.pedido_novo_id AND coalesce(n.status_cancelamento::text,'ativo')='ativo'
 LEFT JOIN public.shipment_simulations s ON s.sale_id = n.id
 LEFT JOIN public.shipment_simulations m ON m.id = s.merged_into_id
 WHERE t.pedido_original_id = ANY(p_sale_ids)
 ORDER BY t.created_at DESC LIMIT 200;
END $function$;
REVOKE ALL ON FUNCTION public.chat_sale_exchanges(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_sale_exchanges(uuid[]) TO authenticated, service_role;