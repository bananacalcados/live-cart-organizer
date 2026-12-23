ALTER TABLE public.event_raffles ADD COLUMN manual_handles text[] NOT NULL DEFAULT '{}', ADD COLUMN selected_winner text;
ALTER TABLE public.event_raffles ADD CONSTRAINT raffle_manual_limit CHECK (cardinality(manual_handles)<=200);
ALTER TABLE public.event_raffle_winners ADD COLUMN selection_mode text NOT NULL DEFAULT 'random' CHECK (selection_mode IN ('random','selected'));
-- Freeze the existing eligibility rules; every reader keeps using event_raffle_pool.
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
CREATE OR REPLACE FUNCTION public.event_raffle_handle(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT lower(regexp_replace(trim(coalesce(p,'')),'^@+',''))
$$;
REVOKE ALL ON FUNCTION public.event_raffle_handle(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_raffle_handle(text) TO service_role;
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
CREATE OR REPLACE FUNCTION public.event_raffle_configure(p_raffle_id uuid,p_handles text[],p_selected text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE hs text[]; BEGIN
 PERFORM 1 FROM event_raffles WHERE id=p_raffle_id AND status='draft' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'already_drawn'; END IF;
 IF cardinality(p_handles)>200 OR EXISTS(SELECT 1 FROM unnest(p_handles) h WHERE event_raffle_handle(h)!~'^[a-z0-9_][a-z0-9_.]{0,29}$') THEN RAISE EXCEPTION 'invalid_handles'; END IF;
 SELECT coalesce(array_agg(DISTINCT event_raffle_handle(h)),'{}') INTO hs FROM unnest(p_handles) h;
 UPDATE event_raffles SET manual_handles=hs,selected_winner=nullif(p_selected,'') WHERE id=p_raffle_id AND (manual_handles IS DISTINCT FROM hs OR selected_winner IS DISTINCT FROM nullif(p_selected,''));
 IF nullif(p_selected,'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM event_raffle_pool(p_raffle_id) WHERE eligible AND phone=p_selected) THEN RAISE EXCEPTION 'selected_winner_not_eligible'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.event_raffle_configure(uuid,text[],text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_raffle_configure(uuid,text[],text) TO service_role;
CREATE OR REPLACE FUNCTION public.event_raffle_execute(p_raffle_id uuid,p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r event_raffles%rowtype; x record; ent uuid; win event_raffle_winners%rowtype; prize uuid; n int:=0; pool jsonb; ws jsonb:='[]'; labels jsonb; mode text; tag text; overlay_ok boolean:=true;
BEGIN
 SELECT * INTO r FROM event_raffles WHERE id=p_raffle_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'raffle_not_found'; END IF;
 IF r.status<>'draft' THEN RAISE EXCEPTION 'already_drawn'; END IF;
 IF NOT is_team_member(p_user_id) THEN RAISE EXCEPTION 'forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('raffle_winner:'||r.event_id::text));
 SELECT coalesce(jsonb_agg(to_jsonb(p)),'[]') INTO pool FROM event_raffle_pool(r.id) p WHERE eligible;
 IF jsonb_array_length(pool)=0 THEN RAISE EXCEPTION 'empty_pool'; END IF;
 IF r.selected_winner IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(pool) p WHERE p->>'phone'=r.selected_winner) THEN RAISE EXCEPTION 'selected_winner_not_eligible'; END IF;
 INSERT INTO event_raffle_entries(raffle_id,phone,phone_suffix,display_name,order_id,entry_value)
 SELECT r.id,p->>'phone',CASE WHEN p->>'phone' LIKE 'ig:%' THEN NULL ELSE right(regexp_replace(p->>'phone','\D','','g'),8) END,p->>'display_name',(p->>'order_id')::uuid,(p->>'entry_value')::numeric FROM jsonb_array_elements(pool) p;
 SELECT coalesce(jsonb_agg(v),'[]') INTO labels FROM (SELECT p->>'display_name' v FROM jsonb_array_elements(pool) p LIMIT 40) z;
 FOR x IN SELECT * FROM event_raffle_entries WHERE raffle_id=r.id ORDER BY (phone=r.selected_winner) DESC NULLS LAST,random() LIMIT r.winners_count LOOP
 n:=n+1; mode:=CASE WHEN x.phone=r.selected_winner THEN 'selected' ELSE 'random' END;
 INSERT INTO event_raffle_winners(raffle_id,entry_id,phone,display_name,position,selection_mode) VALUES(r.id,x.id,x.phone,x.display_name,n,mode) RETURNING * INTO win;
 -- An @ alone has no verified customer phone: record the prize without creating fake credit or a fake order.
 IF x.phone NOT LIKE 'ig:%' THEN
 INSERT INTO customer_prizes(customer_phone,customer_name,prize_label,prize_type,prize_value,coupon_code,expires_at,source,event_id,fulfillment_status,applied_order_id,reserved_at,notes)
 VALUES(x.phone,x.display_name,r.prize_label,r.prize_type,r.prize_value,'SR-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),now()+make_interval(days=>r.expiry_days),'event_raffle',r.event_id,CASE WHEN r.prize_type='product' AND x.order_id IS NOT NULL THEN 'reserved' ELSE 'available' END,CASE WHEN r.prize_type='product' THEN x.order_id ELSE NULL END,CASE WHEN r.prize_type='product' AND x.order_id IS NOT NULL THEN now() END,'Sorteio: '||r.name||CASE WHEN mode='selected' THEN ' · resultado definido pela equipe' ELSE '' END) RETURNING id INTO prize;
 UPDATE event_raffle_winners SET customer_prize_id=prize WHERE id=win.id; win.customer_prize_id:=prize;
 IF r.prize_type='product' AND x.order_id IS NOT NULL THEN
 tag:='🎁 Prêmio sorteio: '||r.prize_label;
 UPDATE orders SET has_gift=true,gift_description=CASE WHEN coalesce(gift_description,'')='' THEN tag ELSE gift_description||' | '||tag END WHERE id=x.order_id AND position(tag IN coalesce(gift_description,''))=0;
 END IF;
 END IF;
 ws:=ws||jsonb_build_array(to_jsonb(win));
 -- An overlay failure must be reported, never undo a completed draw.
 BEGIN
 INSERT INTO live_overlay_events(event_id,kind,payload) VALUES(r.event_id,'raffle_draw',jsonb_build_object('winner_label',x.display_name,'handle',x.display_name,'prize_label',r.prize_label,'labels',labels,'selection_mode',mode));
 EXCEPTION WHEN OTHERS THEN overlay_ok:=false; RAISE WARNING 'raffle overlay failed: %',SQLERRM; END;
 END LOOP;
 UPDATE event_raffles SET status='drawn',drawn_at=now(),drawn_by=p_user_id WHERE id=r.id;
 RETURN jsonb_build_object('ok',true,'winners',ws,'pool',pool,'total',jsonb_array_length(pool),'overlay_queued',overlay_ok);
END $$;
REVOKE ALL ON FUNCTION public.event_raffle_execute(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_raffle_execute(uuid,uuid) TO service_role;
