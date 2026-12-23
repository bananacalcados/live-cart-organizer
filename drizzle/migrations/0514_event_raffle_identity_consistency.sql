CREATE OR REPLACE FUNCTION public._event_raffle_base_pool(p_raffle_id uuid)
 RETURNS TABLE(phone text, display_name text, order_id uuid, product text, entry_value numeric, registration_minutes numeric, payment_minutes numeric, eligible boolean, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r public.event_raffles%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.event_raffles WHERE id = p_raffle_id;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY
  WITH base AS (
    SELECT o.id, o.created_at, o.stage,
      (coalesce(o.is_paid,false) OR coalesce(o.paid_externally,false)) AS paid,
      public.raffle_norm_phone(c.whatsapp) AS ph, c.instagram_handle AS handle,
      coalesce(o.products->0->>'title', o.products->0->>'name') AS prod,
      (SELECT coalesce(sum(coalesce(nullif(x->>'price','')::numeric,0) * coalesce(nullif(x->>'quantity','')::numeric,1)),0)
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.products) = 'array' THEN o.products ELSE '[]'::jsonb END) x) AS val,
      round((extract(epoch FROM (o.registered_at - o.created_at)) / 60.0)::numeric, 1) AS reg_min,
      round((extract(epoch FROM (o.paid_at - o.created_at)) / 60.0)::numeric, 1) AS pay_min
    FROM public.orders o LEFT JOIN public.customers c ON c.id = o.customer_id
    WHERE o.event_id = r.event_id AND o.stage <> 'cancelled'
  ), q AS (
    SELECT b.*, right(b.ph, 8) AS k,
      CASE WHEN r.audience = 'confirmed_orders' THEN b.stage NOT IN ('pre_sale','incomplete_order','awaiting_confirmation')
           WHEN r.audience = 'payers' THEN b.paid ELSE false END AS in_aud,
      (r.max_registration_minutes IS NULL OR (b.reg_min IS NOT NULL AND b.reg_min <= r.max_registration_minutes)) AS reg_ok,
      (r.max_payment_minutes IS NULL OR (b.paid AND b.pay_min IS NOT NULL AND b.pay_min <= r.max_payment_minutes)) AS pay_ok
    FROM base b WHERE b.ph IS NOT NULL
  ), agg AS (
    SELECT q.k, coalesce(sum(q.val) FILTER (WHERE q.in_aud), 0) AS aud_val FROM q GROUP BY q.k
  ), best AS (
    SELECT DISTINCT ON (q.k) q.* FROM q ORDER BY q.k, q.in_aud DESC, (q.in_aud AND q.reg_ok AND q.pay_ok) DESC, q.created_at
  ), winners AS (
    SELECT DISTINCT right(regexp_replace(w.phone,'\D','','g'), 8) AS k
      FROM public.event_raffle_winners w JOIN public.event_raffles r2 ON r2.id = w.raffle_id
     WHERE r2.event_id = r.event_id AND r2.id <> r.id AND w.voided_at IS NULL
  ), from_orders AS (
    SELECT b.ph, b.handle::text, b.id, b.prod, a.aud_val, b.reg_min, b.pay_min,
      CASE
        WHEN NOT b.in_aud THEN 'fora do público'
        WHEN coalesce(r.prize_requires_paid,false) AND NOT b.paid THEN 'não pagou'
        WHEN NOT b.reg_ok THEN CASE WHEN b.reg_min IS NULL THEN 'cadastro não concluído' ELSE 'cadastro em ' || trim_scale(b.reg_min) || ' min' END
        WHEN NOT b.pay_ok THEN CASE WHEN NOT b.paid THEN 'não pagou' WHEN b.pay_min IS NULL THEN 'pagamento sem horário' ELSE 'pagamento em ' || trim_scale(b.pay_min) || ' min' END
        WHEN coalesce(r.min_purchase_value,0) > 0 AND a.aud_val < r.min_purchase_value THEN 'abaixo do valor mínimo'
        WHEN EXISTS (SELECT 1 FROM winners w WHERE w.k = b.k) THEN 'já ganhou outro sorteio'
      END AS why
    FROM best b JOIN agg a ON a.k = b.k
  ), from_leads AS (
    SELECT DISTINCT ON (right(public.raffle_norm_phone(l.phone), 8))
      public.raffle_norm_phone(l.phone) AS ph, coalesce(l.instagram, l.name)::text AS handle,
      CASE WHEN coalesce(r.prize_requires_paid,false) THEN 'sem pedido pago' WHEN EXISTS (SELECT 1 FROM winners w WHERE w.k = right(public.raffle_norm_phone(l.phone), 8)) THEN 'já ganhou outro sorteio' END AS why
    FROM public.event_leads l
    WHERE r.audience = 'live_leads' AND l.event_id = r.event_id AND NOT coalesce(l.disqualified, false)
      AND public.raffle_norm_phone(l.phone) IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM q WHERE q.k = right(public.raffle_norm_phone(l.phone), 8))
    ORDER BY right(public.raffle_norm_phone(l.phone), 8), l.created_at
  )
  SELECT f.ph, f.handle, f.id, f.prod, f.aud_val, f.reg_min, f.pay_min, f.why IS NULL, f.why FROM from_orders f
  UNION ALL
  SELECT l.ph, l.handle, NULL::uuid, NULL::text, 0::numeric, NULL::numeric, NULL::numeric, l.why IS NULL, l.why FROM from_leads l;
END $function$;


REVOKE ALL ON FUNCTION public._event_raffle_base_pool(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._event_raffle_base_pool(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.event_raffle_pool(p_raffle_id uuid)
RETURNS TABLE(phone text,display_name text,order_id uuid,product text,entry_value numeric,registration_minutes numeric,payment_minutes numeric,eligible boolean,reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH r AS (SELECT * FROM event_raffles WHERE id=p_raffle_id),
 base AS MATERIALIZED (SELECT * FROM _event_raffle_base_pool(p_raffle_id)),
 manual AS (SELECT DISTINCT event_raffle_handle(h) handle FROM r,unnest(r.manual_handles) h),
 additions AS (
 SELECT coalesce(b.phone,'ig:'||m.handle) phone,'@'||m.handle display_name,b.order_id,b.product,coalesce(b.entry_value,0) entry_value,b.registration_minutes,b.payment_minutes,
 CASE WHEN EXISTS(SELECT 1 FROM event_raffle_winners w JOIN event_raffles rr ON rr.id=w.raffle_id,r WHERE rr.event_id=r.event_id AND w.voided_at IS NULL AND (event_raffle_handle(w.display_name)=m.handle OR (b.phone IS NOT NULL AND right(regexp_replace(w.phone,'\D','','g'),8)=right(regexp_replace(b.phone,'\D','','g'),8)))) THEN 'já ganhou outro sorteio' END reason
 FROM manual m LEFT JOIN LATERAL (SELECT * FROM base b WHERE event_raffle_handle(b.display_name)=m.handle ORDER BY b.eligible DESC,b.phone LIMIT 1) b ON true
 WHERE m.handle ~ '^[a-z0-9_][a-z0-9_.]{0,29}$'
 )
 SELECT b.phone,b.display_name,b.order_id,b.product,b.entry_value,b.registration_minutes,b.payment_minutes,
 b.eligible AND NOT EXISTS(SELECT 1 FROM event_raffle_winners w JOIN event_raffles rr ON rr.id=w.raffle_id,r WHERE rr.event_id=r.event_id AND w.voided_at IS NULL AND w.phone LIKE 'ig:%' AND event_raffle_handle(w.display_name)=event_raffle_handle(b.display_name)),
 CASE WHEN EXISTS(SELECT 1 FROM event_raffle_winners w JOIN event_raffles rr ON rr.id=w.raffle_id,r WHERE rr.event_id=r.event_id AND w.voided_at IS NULL AND w.phone LIKE 'ig:%' AND event_raffle_handle(w.display_name)=event_raffle_handle(b.display_name)) THEN 'já ganhou outro sorteio' ELSE b.reason END
 FROM base b WHERE NOT EXISTS(SELECT 1 FROM manual m WHERE m.handle=event_raffle_handle(b.display_name))
 UNION ALL SELECT a.phone,a.display_name,a.order_id,a.product,a.entry_value,a.registration_minutes,a.payment_minutes,a.reason IS NULL,a.reason FROM additions a
$$;
REVOKE ALL ON FUNCTION public.event_raffle_pool(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_raffle_pool(uuid) TO service_role;
-- Manual Instagram identities must never be compared by digits from the handle.
CREATE OR REPLACE FUNCTION public.event_raffle_winner_unique_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_event uuid; BEGIN
 SELECT event_id INTO v_event FROM event_raffles WHERE id=NEW.raffle_id;
 PERFORM pg_advisory_xact_lock(hashtext('raffle_winner:'||v_event::text));
 IF EXISTS(SELECT 1 FROM event_raffle_winners w JOIN event_raffles r ON r.id=w.raffle_id WHERE r.event_id=v_event AND w.voided_at IS NULL AND
 (((NEW.phone LIKE 'ig:%' OR w.phone LIKE 'ig:%') AND event_raffle_handle(NEW.display_name)<>'' AND event_raffle_handle(w.display_name)=event_raffle_handle(NEW.display_name)) OR
 (NEW.phone NOT LIKE 'ig:%' AND w.phone NOT LIKE 'ig:%' AND right(regexp_replace(w.phone,'\D','','g'),8)=right(regexp_replace(NEW.phone,'\D','','g'),8)))) THEN
 RAISE EXCEPTION 'raffle_winner_already_won' USING ERRCODE='unique_violation'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.event_raffle_winner_unique_guard() FROM PUBLIC,anon,authenticated;
