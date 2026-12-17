-- Chargeback Mercado Pago — Parte 1: receber, casar com a venda, gravar e bloquear.
-- Reaproveita public.chargebacks (registro manual continua igual).

ALTER TABLE public.chargebacks
  ADD COLUMN IF NOT EXISTS gateway text,
  ADD COLUMN IF NOT EXISTS mp_case_id text,
  ADD COLUMN IF NOT EXISTS mp_payment_id text,
  ADD COLUMN IF NOT EXISTS mp_account_id uuid,
  ADD COLUMN IF NOT EXISTS mp_status text,
  ADD COLUMN IF NOT EXISTS documentation_status text,
  ADD COLUMN IF NOT EXISTS documentation_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS coverage_applied boolean,
  ADD COLUMN IF NOT EXISTS coverage_eligible boolean,
  ADD COLUMN IF NOT EXISTS mp_reason text,
  ADD COLUMN IF NOT EXISTS mp_payload jsonb,
  ADD COLUMN IF NOT EXISTS mp_last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS match_status text,
  ADD COLUMN IF NOT EXISTS auto_ban_id uuid;

ALTER TABLE public.chargebacks DROP CONSTRAINT IF EXISTS chargebacks_source_check;
ALTER TABLE public.chargebacks ADD CONSTRAINT chargebacks_source_check
  CHECK (source = ANY (ARRAY['shopify'::text, 'pos'::text, 'expedition_beta'::text, 'manual'::text, 'mercadopago'::text]));
ALTER TABLE public.chargebacks DROP CONSTRAINT IF EXISTS chargebacks_match_status_check;
ALTER TABLE public.chargebacks ADD CONSTRAINT chargebacks_match_status_check
  CHECK (match_status IS NULL OR match_status IN ('matched', 'unmatched'));

CREATE UNIQUE INDEX IF NOT EXISTS chargebacks_mp_case_uq ON public.chargebacks (mp_case_id) WHERE mp_case_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS chargebacks_mp_payment_idx ON public.chargebacks (mp_payment_id) WHERE mp_payment_id IS NOT NULL;
-- Buscas por id do pagamento (o webhook e o casamento do chargeback consultam por estas colunas).
CREATE INDEX IF NOT EXISTS orders_mp_payment_id_idx ON public.orders (mercadopago_payment_id) WHERE mercadopago_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pos_sales_mp_payment_id_idx ON public.pos_sales (mercadopago_payment_id) WHERE mercadopago_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pos_checkout_attempts_tx_idx ON public.pos_checkout_attempts (transaction_id) WHERE transaction_id IS NOT NULL;

-- Normalização existente + trava: equipe logada não grava os campos do Mercado Pago.
CREATE OR REPLACE FUNCTION public.chargebacks_normalize()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.source = 'mercadopago' OR NEW.gateway IS NOT NULL OR NEW.mp_case_id IS NOT NULL OR NEW.mp_payment_id IS NOT NULL
         OR NEW.mp_account_id IS NOT NULL OR NEW.mp_status IS NOT NULL OR NEW.documentation_status IS NOT NULL
         OR NEW.documentation_deadline IS NOT NULL OR NEW.coverage_applied IS NOT NULL OR NEW.coverage_eligible IS NOT NULL
         OR NEW.mp_reason IS NOT NULL OR NEW.mp_payload IS NOT NULL OR NEW.mp_last_synced_at IS NOT NULL
         OR NEW.match_status IS NOT NULL OR NEW.auto_ban_id IS NOT NULL THEN
        RAISE EXCEPTION 'Os dados do Mercado Pago são gravados apenas pelo servidor' USING ERRCODE = '42501';
      END IF;
    ELSIF (NEW.gateway, NEW.mp_case_id, NEW.mp_payment_id, NEW.mp_account_id, NEW.mp_status, NEW.documentation_status,
           NEW.documentation_deadline, NEW.coverage_applied, NEW.coverage_eligible, NEW.mp_reason, NEW.mp_payload,
           NEW.mp_last_synced_at, NEW.match_status, NEW.auto_ban_id)
          IS DISTINCT FROM
          (OLD.gateway, OLD.mp_case_id, OLD.mp_payment_id, OLD.mp_account_id, OLD.mp_status, OLD.documentation_status,
           OLD.documentation_deadline, OLD.coverage_applied, OLD.coverage_eligible, OLD.mp_reason, OLD.mp_payload,
           OLD.mp_last_synced_at, OLD.match_status, OLD.auto_ban_id)
          OR (NEW.source IS DISTINCT FROM OLD.source AND 'mercadopago' IN (NEW.source, OLD.source)) THEN
      RAISE EXCEPTION 'Os dados do Mercado Pago são gravados apenas pelo servidor' USING ERRCODE = '42501';
    END IF;
  END IF;
  NEW.phone_key := NULLIF(public.automation_phone_key(NEW.customer_phone), '');
  NEW.cpf_digits := NULLIF(regexp_replace(COALESCE(NEW.customer_cpf,''), '\D', '', 'g'), '');
  NEW.address_key := public.normalize_address_key(NEW.address_cep, NEW.address_number);
  IF NEW.blocked AND NEW.blocked_at IS NULL THEN
    NEW.blocked_at := now();
  END IF;
  IF NOT NEW.blocked THEN
    NEW.blocked_at := NULL;
    NEW.blocked_by := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

-- Histórico existente; a única diferença é a nota "Mercado Pago" na criação automática.
CREATE OR REPLACE FUNCTION public.log_chargeback_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.chargeback_events (chargeback_id, action, to_value, customer_name_snapshot, order_name_snapshot, actor_id, note)
    VALUES (NEW.id, 'created', NEW.status, NEW.customer_name, NEW.source_order_name, auth.uid(),
            CASE WHEN NEW.source = 'mercadopago' THEN 'Mercado Pago' ELSE NEW.reason END);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO public.chargeback_events (chargeback_id, action, from_value, to_value, customer_name_snapshot, order_name_snapshot, actor_id)
      VALUES (NEW.id, 'status_changed', OLD.status, NEW.status, NEW.customer_name, NEW.source_order_name, auth.uid());
    END IF;
    IF NEW.blocked IS DISTINCT FROM OLD.blocked THEN
      NEW.blocked_at := CASE WHEN NEW.blocked THEN now() ELSE NULL END;
      NEW.blocked_by := CASE WHEN NEW.blocked THEN auth.uid() ELSE NULL END;
      INSERT INTO public.chargeback_events (chargeback_id, action, from_value, to_value, customer_name_snapshot, order_name_snapshot, actor_id)
      VALUES (NEW.id, CASE WHEN NEW.blocked THEN 'blocked' ELSE 'unblocked' END, OLD.blocked::text, NEW.blocked::text, NEW.customer_name, NEW.source_order_name, auth.uid());
    END IF;
    RETURN NEW;
  ELSE
    INSERT INTO public.chargeback_events (chargeback_id, action, from_value, customer_name_snapshot, order_name_snapshot, actor_id)
    VALUES (OLD.id, 'deleted', OLD.status, OLD.customer_name, OLD.source_order_name, auth.uid());
    RETURN OLD;
  END IF;
END;
$function$;

-- Casa um pagamento do Mercado Pago com o pedido e/ou a venda (somente leitura, por índice).
CREATE OR REPLACE FUNCTION public.mp_chargeback_match(p_payment text, p_ext text, OUT o_order uuid, OUT o_sale uuid, OUT o_via text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uuid_re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_txt text; v_uuid uuid; v_src text; v_ext text := nullif(btrim(coalesce(p_ext, '')), '');
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF nullif(p_payment, '') IS NOT NULL THEN
    SELECT id INTO o_order FROM public.orders WHERE mercadopago_payment_id = p_payment ORDER BY created_at LIMIT 1;
    IF o_order IS NOT NULL THEN o_via := 'orders'; END IF;
    IF o_via IS NULL THEN
      SELECT id INTO o_sale FROM public.pos_sales WHERE mercadopago_payment_id = p_payment ORDER BY created_at LIMIT 1;
      IF o_sale IS NOT NULL THEN o_via := 'pos_sales'; END IF;
    END IF;
    IF o_via IS NULL THEN
      SELECT order_id, sale_id INTO o_order, o_sale FROM public.payment_splits WHERE gateway_tx_id = p_payment LIMIT 1;
      IF o_order IS NOT NULL OR o_sale IS NOT NULL THEN o_via := 'payment_splits'; END IF;
    END IF;
    IF o_via IS NULL THEN
      SELECT sale_id INTO v_txt FROM public.pos_checkout_attempts
       WHERE transaction_id = p_payment AND sale_id IS NOT NULL ORDER BY created_at DESC LIMIT 1;
      IF v_txt ~ uuid_re THEN
        v_uuid := v_txt::uuid;
        SELECT id INTO o_sale FROM public.pos_sales WHERE id = v_uuid;
        IF o_sale IS NULL THEN SELECT id INTO o_order FROM public.orders WHERE id = v_uuid; END IF;
        IF o_order IS NOT NULL OR o_sale IS NOT NULL THEN o_via := 'pos_checkout_attempts'; END IF;
      END IF;
    END IF;
    IF o_via IS NULL THEN
      SELECT source, source_id INTO v_src, v_uuid FROM public.gateway_refunds
       WHERE payment_id = p_payment AND source_id IS NOT NULL LIMIT 1;
      IF v_src = 'order' THEN SELECT id INTO o_order FROM public.orders WHERE id = v_uuid;
      ELSIF v_src = 'pos_sale' THEN SELECT id INTO o_sale FROM public.pos_sales WHERE id = v_uuid;
      END IF;
      IF o_order IS NOT NULL OR o_sale IS NOT NULL THEN o_via := 'gateway_refunds'; END IF;
    END IF;
  END IF;
  IF o_via IS NULL AND v_ext IS NOT NULL THEN
    IF v_ext LIKE 'split:%' AND substr(v_ext, 7) ~ uuid_re THEN
      SELECT order_id, sale_id INTO o_order, o_sale FROM public.payment_splits WHERE id = substr(v_ext, 7)::uuid;
    ELSIF v_ext LIKE 'boleto:%' THEN
      NULL; -- boleto só tem vínculo pela venda (já tentado pelo id do pagamento)
    ELSIF v_ext ~ uuid_re THEN
      SELECT id INTO o_order FROM public.orders WHERE id = v_ext::uuid;
      IF o_order IS NULL THEN SELECT id INTO o_sale FROM public.pos_sales WHERE id = v_ext::uuid; END IF;
    END IF;
    IF o_order IS NOT NULL OR o_sale IS NOT NULL THEN o_via := 'external_reference'; END IF;
  END IF;
  -- Vínculo pedido <-> venda que já existe.
  IF o_order IS NOT NULL AND o_sale IS NULL THEN
    SELECT pos_sale_id INTO o_sale FROM public.orders WHERE id = o_order;
    IF o_sale IS NULL THEN
      SELECT id INTO o_sale FROM public.pos_sales WHERE source_order_id = o_order ORDER BY created_at DESC LIMIT 1;
    END IF;
  ELSIF o_sale IS NOT NULL AND o_order IS NULL THEN
    SELECT source_order_id INTO o_order FROM public.pos_sales WHERE id = o_sale;
    IF o_order IS NULL THEN
      SELECT id INTO o_order FROM public.orders WHERE pos_sale_id = o_sale AND mercadopago_payment_id IS NOT NULL LIMIT 1;
    END IF;
  END IF;
END;
$function$;

-- Grava (ou atualiza só o que mudou) um chargeback do Mercado Pago e bloqueia o cliente quando casa com venda.
CREATE OR REPLACE FUNCTION public.mp_chargeback_register(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_case text := nullif(btrim(coalesce(p->>'case_id', '')), '');
  v_pay text := nullif(btrim(coalesce(p->>'payment_id', '')), '');
  v_acc uuid := nullif(p->>'account_id', '')::uuid;
  v_status text := nullif(p->>'mp_status', '');
  v_doc text := nullif(p->>'documentation_status', '');
  v_deadline timestamptz := nullif(p->>'documentation_deadline', '')::timestamptz;
  v_cov_applied boolean := nullif(p->>'coverage_applied', '')::boolean;
  v_cov_eligible boolean := nullif(p->>'coverage_eligible', '')::boolean;
  v_reason text := nullif(p->>'mp_reason', '');
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_date date := (nullif(p->>'date', '')::timestamptz AT TIME ZONE 'America/Sao_Paulo')::date;
  payer jsonb := coalesce(p->'payer', '{}'::jsonb);
  cb public.chargebacks%ROWTYPE;
  v_found boolean := false; v_created boolean := false; v_changed boolean := false; v_newly_matched boolean := false;
  v_order uuid; v_sale uuid; v_via text; ident jsonb := '{}'::jsonb; v_unified uuid; v_order_name text;
  v_name text; v_phone text; v_cpf text; v_email text;
  v_cep text; v_street text; v_number text; v_nb text; v_city text; v_state text; v_compl text;
  v_from text; v_to text; v_ban uuid; v_ban_error text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF v_case IS NULL AND v_pay IS NULL THEN RAISE EXCEPTION 'case_id ou payment_id obrigatório'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mpcb:' || coalesce(v_pay, v_case), 0));

  IF v_case IS NOT NULL THEN
    SELECT * INTO cb FROM public.chargebacks WHERE mp_case_id = v_case; v_found := FOUND;
  END IF;
  IF NOT v_found AND v_pay IS NOT NULL THEN
    SELECT * INTO cb FROM public.chargebacks
     WHERE mp_payment_id = v_pay AND (mp_case_id IS NULL OR v_case IS NULL) ORDER BY created_at LIMIT 1;
    v_found := FOUND;
  END IF;

  IF NOT v_found OR cb.match_status IS DISTINCT FROM 'matched' THEN
    SELECT m.o_order, m.o_sale, m.o_via INTO v_order, v_sale, v_via
      FROM public.mp_chargeback_match(v_pay, p->>'external_reference') m;
    IF v_order IS NOT NULL OR v_sale IS NOT NULL THEN
      ident := public.purchase_ban_resolve('{}'::jsonb, v_order, v_sale);
      v_unified := CASE WHEN coalesce(ident->>'unified_id', '') ~ '^[0-9a-fA-F-]{36}$' THEN (ident->>'unified_id')::uuid END;
      SELECT nullif(shopify_order_name, '') INTO v_order_name FROM public.orders WHERE id = v_order;
      IF v_order_name IS NULL AND v_sale IS NOT NULL THEN
        SELECT nullif(tiny_order_number::text, '') INTO v_order_name FROM public.pos_sales WHERE id = v_sale;
      END IF;
    END IF;
    v_name := coalesce(nullif(btrim(ident->>'full_name'), ''), nullif(btrim(ident->>'customer_name'), ''), nullif(btrim(ident->>'name'), ''), nullif(btrim(payer->>'name'), ''));
    v_phone := coalesce(nullif(btrim(ident->>'customer_phone'), ''), nullif(btrim(ident->>'whatsapp'), ''), nullif(btrim(ident->>'phone_e164'), ''), nullif(btrim(ident->>'phone'), ''), nullif(btrim(payer->>'phone'), ''));
    v_cpf := coalesce(nullif(btrim(ident->>'customer_cpf'), ''), nullif(btrim(ident->>'cpf'), ''), nullif(btrim(payer->>'cpf'), ''));
    v_email := coalesce(nullif(btrim(ident->>'customer_email'), ''), nullif(btrim(ident->>'email'), ''), nullif(btrim(payer->>'email'), ''));
    v_cep := coalesce(nullif(btrim(ident->>'cep'), ''), nullif(btrim(payer->>'cep'), ''));
    v_street := coalesce(nullif(btrim(ident->>'address'), ''), nullif(btrim(payer->>'street'), ''));
    v_number := coalesce(nullif(btrim(ident->>'address_number'), ''), nullif(btrim(payer->>'number'), ''));
    v_nb := coalesce(nullif(btrim(ident->>'neighborhood'), ''), nullif(btrim(payer->>'neighborhood'), ''));
    v_city := coalesce(nullif(btrim(ident->>'city'), ''), nullif(btrim(payer->>'city'), ''));
    v_state := coalesce(nullif(btrim(ident->>'state'), ''), nullif(btrim(payer->>'state'), ''));
    v_compl := nullif(btrim(ident->>'complement'), '');
  END IF;

  IF NOT v_found THEN
    INSERT INTO public.chargebacks (
      source, gateway, source_order_id, source_order_name, customer_name, customer_email, customer_phone, customer_cpf,
      address_cep, address_number, address_street, address_neighborhood, address_city, address_state, address_complement,
      amount, chargeback_date, reason, status, order_id, pos_sale_id, customer_unified_id,
      mp_case_id, mp_payment_id, mp_account_id, mp_status, documentation_status, documentation_deadline,
      coverage_applied, coverage_eligible, mp_reason, mp_payload, mp_last_synced_at, match_status
    ) VALUES (
      'mercadopago', 'mercadopago', coalesce(v_order, v_sale)::text, coalesce(v_order_name, 'MP ' || coalesce(v_pay, v_case)),
      coalesce(v_name, 'Pagador não identificado'), v_email, v_phone, v_cpf,
      v_cep, v_number, v_street, v_nb, v_city, v_state, v_compl,
      v_amount, coalesce(v_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date),
      'Chargeback Mercado Pago' || coalesce(' — ' || v_reason, ''), 'open', v_order, v_sale, v_unified,
      v_case, v_pay, v_acc, v_status, v_doc, v_deadline, v_cov_applied, v_cov_eligible, v_reason, p->'payload', now(),
      CASE WHEN v_order IS NOT NULL OR v_sale IS NOT NULL THEN 'matched' ELSE 'unmatched' END
    ) RETURNING * INTO cb;
    v_created := true;
    v_newly_matched := cb.match_status = 'matched';
  ELSE
    v_newly_matched := cb.match_status IS DISTINCT FROM 'matched' AND (v_order IS NOT NULL OR v_sale IS NOT NULL);
    v_from := concat_ws(' / ', cb.mp_status, cb.documentation_status);
    v_to := concat_ws(' / ', coalesce(v_status, cb.mp_status), coalesce(v_doc, cb.documentation_status));
    v_changed := v_newly_matched
      OR coalesce(cb.mp_case_id, v_case) IS DISTINCT FROM cb.mp_case_id
      OR coalesce(cb.mp_payment_id, v_pay) IS DISTINCT FROM cb.mp_payment_id
      OR coalesce(v_acc, cb.mp_account_id) IS DISTINCT FROM cb.mp_account_id
      OR coalesce(v_status, cb.mp_status) IS DISTINCT FROM cb.mp_status
      OR coalesce(v_doc, cb.documentation_status) IS DISTINCT FROM cb.documentation_status
      OR (p ? 'documentation_deadline' AND v_deadline IS DISTINCT FROM cb.documentation_deadline)
      OR (p ? 'coverage_applied' AND v_cov_applied IS DISTINCT FROM cb.coverage_applied)
      OR (p ? 'coverage_eligible' AND v_cov_eligible IS DISTINCT FROM cb.coverage_eligible)
      OR coalesce(v_reason, cb.mp_reason) IS DISTINCT FROM cb.mp_reason
      OR coalesce(cb.amount, v_amount) IS DISTINCT FROM cb.amount
      OR cb.match_status IS NULL;
    IF v_changed THEN
      UPDATE public.chargebacks c SET
        mp_case_id = coalesce(c.mp_case_id, v_case),
        mp_payment_id = coalesce(c.mp_payment_id, v_pay),
        mp_account_id = coalesce(v_acc, c.mp_account_id),
        mp_status = coalesce(v_status, c.mp_status),
        documentation_status = coalesce(v_doc, c.documentation_status),
        documentation_deadline = CASE WHEN p ? 'documentation_deadline' THEN v_deadline ELSE c.documentation_deadline END,
        coverage_applied = CASE WHEN p ? 'coverage_applied' THEN v_cov_applied ELSE c.coverage_applied END,
        coverage_eligible = CASE WHEN p ? 'coverage_eligible' THEN v_cov_eligible ELSE c.coverage_eligible END,
        mp_reason = coalesce(v_reason, c.mp_reason),
        amount = coalesce(c.amount, v_amount),
        mp_payload = coalesce(p->'payload', c.mp_payload),
        mp_last_synced_at = now(),
        match_status = CASE WHEN v_newly_matched THEN 'matched' ELSE coalesce(c.match_status, 'unmatched') END,
        order_id = CASE WHEN v_newly_matched THEN v_order ELSE c.order_id END,
        pos_sale_id = CASE WHEN v_newly_matched THEN v_sale ELSE c.pos_sale_id END,
        customer_unified_id = CASE WHEN v_newly_matched THEN coalesce(v_unified, c.customer_unified_id) ELSE c.customer_unified_id END,
        source_order_id = CASE WHEN v_newly_matched THEN coalesce(v_order, v_sale)::text ELSE c.source_order_id END,
        source_order_name = CASE WHEN v_newly_matched THEN coalesce(v_order_name, c.source_order_name) ELSE c.source_order_name END,
        customer_name = CASE WHEN v_newly_matched THEN coalesce(v_name, c.customer_name) ELSE c.customer_name END,
        customer_email = CASE WHEN v_newly_matched THEN coalesce(v_email, c.customer_email) ELSE c.customer_email END,
        customer_phone = CASE WHEN v_newly_matched THEN coalesce(v_phone, c.customer_phone) ELSE c.customer_phone END,
        customer_cpf = CASE WHEN v_newly_matched THEN coalesce(v_cpf, c.customer_cpf) ELSE c.customer_cpf END,
        address_cep = CASE WHEN v_newly_matched THEN coalesce(v_cep, c.address_cep) ELSE c.address_cep END,
        address_number = CASE WHEN v_newly_matched THEN coalesce(v_number, c.address_number) ELSE c.address_number END,
        address_street = CASE WHEN v_newly_matched THEN coalesce(v_street, c.address_street) ELSE c.address_street END,
        address_neighborhood = CASE WHEN v_newly_matched THEN coalesce(v_nb, c.address_neighborhood) ELSE c.address_neighborhood END,
        address_city = CASE WHEN v_newly_matched THEN coalesce(v_city, c.address_city) ELSE c.address_city END,
        address_state = CASE WHEN v_newly_matched THEN coalesce(v_state, c.address_state) ELSE c.address_state END
      WHERE c.id = cb.id
      RETURNING * INTO cb;
      IF v_from IS DISTINCT FROM v_to THEN
        INSERT INTO public.chargeback_events (chargeback_id, action, from_value, to_value, note, customer_name_snapshot, order_name_snapshot)
        VALUES (cb.id, 'status_changed', nullif(v_from, ''), nullif(v_to, ''), 'Mercado Pago', cb.customer_name, cb.source_order_name);
      END IF;
    END IF;
  END IF;

  -- Bloqueio automático: só com venda casada e uma única vez por chargeback.
  IF cb.match_status = 'matched' AND cb.auto_ban_id IS NULL AND (v_created OR v_newly_matched) THEN
    BEGIN
      IF ident = '{}'::jsonb THEN ident := public.purchase_ban_resolve('{}'::jsonb, cb.order_id, cb.pos_sale_id); END IF;
      IF EXISTS (SELECT 1 FROM public.purchase_ban_keys(ident)) THEN
        v_ban := public.purchase_ban_save_internal(
          ident, 'chargeback',
          format('Chargeback automático Mercado Pago — caso %s, pagamento %s, R$ %s',
                 coalesce(cb.mp_case_id, 'sem número'), coalesce(cb.mp_payment_id, '-'),
                 replace(to_char(coalesce(cb.amount, 0), 'FM999999990.00'), '.', ',')),
          NULL, 'Sistema', 'chargeback_auto');
        UPDATE public.chargebacks SET auto_ban_id = v_ban, blocked = true WHERE id = cb.id RETURNING * INTO cb;
      ELSE
        v_ban_error := 'sem identificador do cliente';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_ban_error := SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('id', cb.id, 'created', v_created, 'changed', v_created OR v_changed,
    'match_status', cb.match_status, 'matched_via', v_via, 'order_id', cb.order_id, 'pos_sale_id', cb.pos_sale_id,
    'banned', v_ban IS NOT NULL, 'ban_id', cb.auto_ban_id, 'ban_error', v_ban_error);
END;
$function$;

REVOKE ALL ON FUNCTION public.mp_chargeback_match(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mp_chargeback_register(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_chargeback_match(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.mp_chargeback_register(jsonb) TO service_role;
