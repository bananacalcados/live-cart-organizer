-- Chargeback (Partes 2 e 3): situação para a tela, dados da contestação, vínculo manual e união de duplicados.
ALTER TABLE public.chargebacks
  ADD COLUMN IF NOT EXISTS situation text,
  ADD COLUMN IF NOT EXISTS dispute_status text,
  ADD COLUMN IF NOT EXISTS dispute_text text,
  ADD COLUMN IF NOT EXISTS dispute_customer jsonb,
  ADD COLUMN IF NOT EXISTS dispute_files jsonb,
  ADD COLUMN IF NOT EXISTS dispute_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispute_sent_by uuid,
  ADD COLUMN IF NOT EXISTS dispute_response jsonb,
  ADD COLUMN IF NOT EXISTS dispute_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispute_attempt integer NOT NULL DEFAULT 0;
ALTER TABLE public.chargebacks DROP CONSTRAINT IF EXISTS chargebacks_dispute_status_check;
ALTER TABLE public.chargebacks ADD CONSTRAINT chargebacks_dispute_status_check
  CHECK (dispute_status IS NULL OR dispute_status IN ('draft', 'sending', 'sent', 'failed'));
COMMENT ON COLUMN public.chargebacks.situation IS 'acao | enviada | ganho | perdido | manual — calculada pelo gatilho chargebacks_normalize';

-- Mesma trava da Parte 1, agora cobrindo os dados da contestação; e a situação mostrada na tela.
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
         OR NEW.match_status IS NOT NULL OR NEW.auto_ban_id IS NOT NULL
         OR NEW.dispute_status IS NOT NULL OR NEW.dispute_text IS NOT NULL OR NEW.dispute_customer IS NOT NULL
         OR NEW.dispute_files IS NOT NULL OR NEW.dispute_sent_at IS NOT NULL OR NEW.dispute_sent_by IS NOT NULL
         OR NEW.dispute_response IS NOT NULL OR NEW.dispute_claimed_at IS NOT NULL OR NEW.dispute_attempt <> 0 THEN
        RAISE EXCEPTION 'Os dados do Mercado Pago são gravados apenas pelo servidor' USING ERRCODE = '42501';
      END IF;
    ELSIF (NEW.gateway, NEW.mp_case_id, NEW.mp_payment_id, NEW.mp_account_id, NEW.mp_status, NEW.documentation_status,
           NEW.documentation_deadline, NEW.coverage_applied, NEW.coverage_eligible, NEW.mp_reason, NEW.mp_payload,
           NEW.mp_last_synced_at, NEW.match_status, NEW.auto_ban_id)
          IS DISTINCT FROM
          (OLD.gateway, OLD.mp_case_id, OLD.mp_payment_id, OLD.mp_account_id, OLD.mp_status, OLD.documentation_status,
           OLD.documentation_deadline, OLD.coverage_applied, OLD.coverage_eligible, OLD.mp_reason, OLD.mp_payload,
           OLD.mp_last_synced_at, OLD.match_status, OLD.auto_ban_id)
          OR (NEW.dispute_status, NEW.dispute_text, NEW.dispute_customer, NEW.dispute_files, NEW.dispute_sent_at,
              NEW.dispute_sent_by, NEW.dispute_response, NEW.dispute_claimed_at, NEW.dispute_attempt)
          IS DISTINCT FROM
             (OLD.dispute_status, OLD.dispute_text, OLD.dispute_customer, OLD.dispute_files, OLD.dispute_sent_at,
              OLD.dispute_sent_by, OLD.dispute_response, OLD.dispute_claimed_at, OLD.dispute_attempt)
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
  -- Situação em português simples (uma regra só, usada pela lista, pelos filtros e pelo contador).
  NEW.situation := CASE
    WHEN NEW.coverage_applied IS TRUE OR NEW.mp_status = 'reimbursed' THEN 'ganho'
    WHEN NEW.documentation_status = 'pending' AND NEW.dispute_sent_at IS NULL AND NEW.mp_status IS DISTINCT FROM 'settled' THEN 'acao'
    WHEN NEW.documentation_status = 'review_pending' THEN 'enviada'
    WHEN NEW.mp_status = 'settled' OR NEW.coverage_applied IS FALSE THEN 'perdido'
    WHEN NEW.dispute_sent_at IS NOT NULL OR NEW.documentation_status = 'valid' THEN 'enviada'
    WHEN NEW.mp_status IS NOT NULL OR NEW.mp_case_id IS NOT NULL OR NEW.mp_payment_id IS NOT NULL THEN 'acao'
    ELSE 'manual'
  END;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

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
  v_found boolean := false; v_adopted boolean := false; v_created boolean := false; v_changed boolean := false; v_newly_matched boolean := false;
  v_order uuid; v_sale uuid; v_via text; ident jsonb := '{}'::jsonb; v_unified uuid; v_order_name text;
  v_name text; v_phone text; v_cpf text; v_email text;
  v_cep text; v_street text; v_number text; v_nb text; v_city text; v_state text; v_compl text;
  v_from text; v_to text; v_ban uuid; v_ban_error text;
  v_force_order uuid := nullif(p->>'force_order_id', '')::uuid; v_force_sale uuid := nullif(p->>'force_sale_id', '')::uuid;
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
    -- Vínculo manual feito pela equipe (tela de Chargeback): vale a venda escolhida.
    IF v_force_order IS NOT NULL OR v_force_sale IS NOT NULL THEN
      IF v_force_sale IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.pos_sales WHERE id = v_force_sale) THEN
        RAISE EXCEPTION 'Venda não encontrada';
      END IF;
      IF v_force_order IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_force_order) THEN
        RAISE EXCEPTION 'Pedido não encontrado';
      END IF;
      v_order := v_force_order; v_sale := v_force_sale; v_via := 'manual_link';
      IF v_sale IS NOT NULL AND v_order IS NULL THEN
        SELECT source_order_id INTO v_order FROM public.pos_sales WHERE id = v_sale;
      ELSIF v_order IS NOT NULL AND v_sale IS NULL THEN
        SELECT pos_sale_id INTO v_sale FROM public.orders WHERE id = v_order;
        IF v_sale IS NULL THEN
          SELECT id INTO v_sale FROM public.pos_sales WHERE source_order_id = v_order ORDER BY created_at DESC LIMIT 1;
        END IF;
      END IF;
    END IF;
    IF v_order IS NOT NULL OR v_sale IS NOT NULL THEN
      ident := public.purchase_ban_resolve('{}'::jsonb, v_order, v_sale);
      v_unified := CASE WHEN coalesce(ident->>'unified_id', '') ~ '^[0-9a-fA-F-]{36}$' THEN (ident->>'unified_id')::uuid END;
      SELECT nullif(shopify_order_name, '') INTO v_order_name FROM public.orders WHERE id = v_order;
      IF v_order_name IS NULL AND v_sale IS NOT NULL THEN
        SELECT nullif(tiny_order_number::text, '') INTO v_order_name FROM public.pos_sales WHERE id = v_sale;
      END IF;
      -- Chargeback já lançado à mão para esta venda/pedido: completa essa linha em vez de criar outra
      -- (duas linhas da mesma venda dobrariam a devolução no DRE). Dados digitados pela equipe prevalecem.
      IF NOT v_found THEN
        SELECT * INTO cb FROM public.chargebacks c
         WHERE c.mp_case_id IS NULL AND c.mp_payment_id IS NULL AND c.source <> 'mercadopago'
           AND ((v_sale IS NOT NULL AND c.pos_sale_id = v_sale) OR (v_order IS NOT NULL AND c.order_id = v_order))
         ORDER BY c.created_at LIMIT 1 FOR UPDATE;
        IF FOUND THEN v_found := true; v_adopted := true; END IF;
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
    IF v_adopted THEN
      v_order := coalesce(cb.order_id, v_order); v_sale := coalesce(cb.pos_sale_id, v_sale);
      v_unified := coalesce(cb.customer_unified_id, v_unified); v_order_name := coalesce(nullif(cb.source_order_name, ''), v_order_name);
      v_name := coalesce(nullif(cb.customer_name, ''), v_name); v_phone := coalesce(nullif(cb.customer_phone, ''), v_phone);
      v_cpf := coalesce(nullif(cb.customer_cpf, ''), v_cpf); v_email := coalesce(nullif(cb.customer_email, ''), v_email);
      v_cep := coalesce(nullif(cb.address_cep, ''), v_cep); v_street := coalesce(nullif(cb.address_street, ''), v_street);
      v_number := coalesce(nullif(cb.address_number, ''), v_number); v_nb := coalesce(nullif(cb.address_neighborhood, ''), v_nb);
      v_city := coalesce(nullif(cb.address_city, ''), v_city); v_state := coalesce(nullif(cb.address_state, ''), v_state);
    END IF;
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
        gateway = coalesce(c.gateway, 'mercadopago'),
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
        source_order_id = CASE WHEN v_adopted THEN coalesce(c.source_order_id, coalesce(v_order, v_sale)::text) WHEN v_newly_matched THEN coalesce(v_order, v_sale)::text ELSE c.source_order_id END,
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
  -- Linha lançada à mão: bloquear ou não já foi decisão da equipe, o sistema não mexe.
  IF cb.match_status = 'matched' AND cb.auto_ban_id IS NULL AND (v_created OR v_newly_matched) AND NOT v_adopted THEN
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
    'adopted_manual', v_adopted, 'match_status', cb.match_status, 'matched_via', v_via, 'order_id', cb.order_id, 'pos_sale_id', cb.pos_sale_id,
    'banned', v_ban IS NOT NULL, 'ban_id', cb.auto_ban_id, 'ban_error', v_ban_error);
END;
$function$;

-- Une dois registros do mesmo chargeback: o histórico do que sai passa para o que fica.
CREATE OR REPLACE FUNCTION public.chargeback_merge_into(p_keep uuid, p_drop uuid, p_actor uuid DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE k public.chargebacks%ROWTYPE; d public.chargebacks%ROWTYPE;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN RAISE EXCEPTION 'Registros inválidos para unir'; END IF;
  PERFORM 1 FROM public.chargebacks WHERE id IN (p_keep, p_drop) ORDER BY id FOR UPDATE;
  SELECT * INTO k FROM public.chargebacks WHERE id = p_keep;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registro não encontrado'; END IF;
  SELECT * INTO d FROM public.chargebacks WHERE id = p_drop;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registro não encontrado'; END IF;
  IF (k.mp_case_id IS NOT NULL AND d.mp_case_id IS NOT NULL AND k.mp_case_id <> d.mp_case_id)
     OR (k.mp_payment_id IS NOT NULL AND d.mp_payment_id IS NOT NULL AND k.mp_payment_id <> d.mp_payment_id) THEN
    RAISE EXCEPTION 'Os registros são de casos ou pagamentos diferentes';
  END IF;
  IF k.dispute_status IN ('sending', 'sent') AND d.dispute_status IN ('sending', 'sent') THEN
    RAISE EXCEPTION 'Os dois registros já têm contestação enviada';
  END IF;
  UPDATE public.chargebacks SET mp_case_id = NULL WHERE id = p_drop AND mp_case_id IS NOT NULL;
  UPDATE public.chargebacks x SET
    gateway = coalesce(x.gateway, d.gateway), mp_case_id = coalesce(x.mp_case_id, d.mp_case_id),
    mp_payment_id = coalesce(x.mp_payment_id, d.mp_payment_id), mp_account_id = coalesce(x.mp_account_id, d.mp_account_id),
    mp_status = coalesce(x.mp_status, d.mp_status), documentation_status = coalesce(x.documentation_status, d.documentation_status),
    documentation_deadline = coalesce(x.documentation_deadline, d.documentation_deadline),
    coverage_applied = coalesce(x.coverage_applied, d.coverage_applied), coverage_eligible = coalesce(x.coverage_eligible, d.coverage_eligible),
    mp_reason = coalesce(x.mp_reason, d.mp_reason), mp_payload = coalesce(x.mp_payload, d.mp_payload),
    mp_last_synced_at = coalesce(x.mp_last_synced_at, d.mp_last_synced_at),
    order_id = coalesce(x.order_id, d.order_id), pos_sale_id = coalesce(x.pos_sale_id, d.pos_sale_id),
    customer_unified_id = coalesce(x.customer_unified_id, d.customer_unified_id), amount = coalesce(x.amount, d.amount),
    customer_email = coalesce(x.customer_email, d.customer_email), customer_phone = coalesce(x.customer_phone, d.customer_phone),
    customer_cpf = coalesce(x.customer_cpf, d.customer_cpf),
    match_status = CASE WHEN coalesce(x.pos_sale_id, d.pos_sale_id, x.order_id, d.order_id) IS NOT NULL THEN 'matched'
                        ELSE coalesce(x.match_status, d.match_status) END,
    auto_ban_id = coalesce(x.auto_ban_id, d.auto_ban_id), blocked = x.blocked OR (d.blocked AND d.auto_ban_id IS NOT NULL),
    dispute_status = coalesce(x.dispute_status, d.dispute_status), dispute_text = coalesce(x.dispute_text, d.dispute_text),
    dispute_customer = coalesce(x.dispute_customer, d.dispute_customer), dispute_files = coalesce(x.dispute_files, d.dispute_files),
    dispute_sent_at = coalesce(x.dispute_sent_at, d.dispute_sent_at), dispute_sent_by = coalesce(x.dispute_sent_by, d.dispute_sent_by),
    dispute_response = coalesce(x.dispute_response, d.dispute_response),
    dispute_claimed_at = coalesce(x.dispute_claimed_at, d.dispute_claimed_at),
    dispute_attempt = greatest(x.dispute_attempt, d.dispute_attempt)
  WHERE x.id = p_keep;
  DELETE FROM public.chargebacks WHERE id = p_drop;
  UPDATE public.chargeback_events SET note = 'Registro duplicado unido a este' WHERE chargeback_id = p_drop AND action = 'deleted';
  UPDATE public.chargeback_events SET chargeback_id = p_keep WHERE chargeback_id = p_drop;
  INSERT INTO public.chargeback_events (chargeback_id, action, note, customer_name_snapshot, order_name_snapshot, actor_id)
  VALUES (p_keep, 'merged', 'Registro do Mercado Pago unido ao lançamento já existente', k.customer_name, k.source_order_name, p_actor);
  RETURN p_keep;
END;
$function$;
REVOKE ALL ON FUNCTION public.chargeback_merge_into(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chargeback_merge_into(uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.mp_chargeback_register(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mp_chargeback_register(jsonb) TO service_role;

-- Duplicados que sobraram: mesma venda, ou mesmo CPF + mesmo valor + data próxima (até 10 dias).
DO $merge$
DECLARE r record;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOR r IN
    SELECT m.id AS mp_id, (
      SELECT x.id FROM public.chargebacks x
       WHERE x.id <> m.id AND x.mp_case_id IS NULL AND x.mp_payment_id IS NULL AND x.source <> 'mercadopago'
         AND ((m.pos_sale_id IS NOT NULL AND x.pos_sale_id = m.pos_sale_id)
           OR (m.order_id IS NOT NULL AND x.order_id = m.order_id)
           OR (m.cpf_digits IS NOT NULL AND x.cpf_digits = m.cpf_digits AND x.amount = m.amount
               AND abs(x.chargeback_date - m.chargeback_date) <= 10))
       ORDER BY x.created_at LIMIT 1) AS manual_id
      FROM public.chargebacks m
     WHERE m.source = 'mercadopago'
     ORDER BY m.id
  LOOP
    CONTINUE WHEN r.manual_id IS NULL;
    PERFORM public.chargeback_merge_into(r.manual_id, r.mp_id, NULL);
  END LOOP;
  PERFORM set_config('request.jwt.claim.role', '', true);
END $merge$;

-- Preenche a situação dos registros existentes (o gatilho calcula).
UPDATE public.chargebacks SET situation = NULL WHERE id IS NOT NULL;
