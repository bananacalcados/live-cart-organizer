-- Notas da SEFAZ (sub-aba do Estoque): trava de duplicidade pela chave nos dois sentidos,
-- lista paginada no servidor e histórico por nota. Nada aqui envia manifestação.

CREATE OR REPLACE FUNCTION public._nfe_received_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    OR public.has_module_access(auth.uid(), 'inventory')
    OR public.has_module_access(auth.uid(), 'management'))
$$;
REVOKE ALL ON FUNCTION public._nfe_received_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._nfe_received_staff() TO authenticated, service_role;

-- Nota de compra entrou/saiu de purchase_invoices -> a nota da SEFAZ com a mesma chave acompanha.
CREATE OR REPLACE FUNCTION public.nfe_received_mark_from_purchase()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF TG_OP IN ('DELETE','UPDATE') AND OLD.nfe_key IS NOT NULL
     AND (TG_OP = 'DELETE' OR OLD.nfe_key IS DISTINCT FROM NEW.nfe_key) THEN
    UPDATE public.nfe_received
       SET estoque_status = 'nao_lancado', estoque_lancado_em = NULL, estoque_lancado_por = NULL
     WHERE chave_acesso = OLD.nfe_key AND estoque_status = 'lancado'
     RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.nfe_received_events(nfe_received_id, event_type, status, performed_by, origem)
      VALUES (v_id, 'estoque_desfeito', 'ok', auth.uid(), 'sistema');
    END IF;
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.nfe_key IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.nfe_key IS DISTINCT FROM NEW.nfe_key) THEN
    v_id := NULL;
    UPDATE public.nfe_received
       SET estoque_status = 'lancado', estoque_lancado_em = now(),
           estoque_lancado_por = COALESCE(NEW.created_by, auth.uid())
     WHERE chave_acesso = NEW.nfe_key AND estoque_status <> 'lancado'
     RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.nfe_received_events(nfe_received_id, event_type, status, performed_by, origem)
      VALUES (v_id, 'estoque_lancado', 'ok', COALESCE(NEW.created_by, auth.uid()), 'sistema');
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.nfe_received_mark_from_purchase() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_purchase_invoices_mark_nfe_received ON public.purchase_invoices;
CREATE TRIGGER trg_purchase_invoices_mark_nfe_received
AFTER INSERT OR DELETE OR UPDATE OF nfe_key ON public.purchase_invoices
FOR EACH ROW EXECUTE FUNCTION public.nfe_received_mark_from_purchase();

-- Nota cancelada pelo emitente não entra no estoque (vale para o XML enviado à mão também).
CREATE OR REPLACE FUNCTION public.purchase_invoices_block_cancelled_nfe()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.nfe_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.nfe_received r WHERE r.chave_acesso = NEW.nfe_key AND r.situacao_nfe = 'cancelada') THEN
    RAISE EXCEPTION 'Esta NF-e consta como cancelada pelo emitente e não pode ser lançada no estoque.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_invoices_block_cancelled_nfe() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_purchase_invoices_block_cancelled_nfe ON public.purchase_invoices;
CREATE TRIGGER trg_purchase_invoices_block_cancelled_nfe
BEFORE INSERT ON public.purchase_invoices
FOR EACH ROW EXECUTE FUNCTION public.purchase_invoices_block_cancelled_nfe();

-- Nota chegando da SEFAZ cuja chave já foi lançada à mão nasce como "Já lançada".
CREATE OR REPLACE FUNCTION public.nfe_received_inherit_purchase()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_at timestamptz; v_by uuid;
BEGIN
  SELECT pi.created_at, pi.created_by INTO v_at, v_by
    FROM public.purchase_invoices pi WHERE pi.nfe_key = NEW.chave_acesso;
  IF FOUND THEN
    NEW.estoque_status := 'lancado';
    NEW.estoque_lancado_em := v_at;
    NEW.estoque_lancado_por := v_by;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.nfe_received_inherit_purchase() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_nfe_received_inherit_purchase ON public.nfe_received;
CREATE TRIGGER trg_nfe_received_inherit_purchase
BEFORE INSERT ON public.nfe_received
FOR EACH ROW EXECUTE FUNCTION public.nfe_received_inherit_purchase();

-- Notas já gravadas antes desta mudança.
UPDATE public.nfe_received r
   SET estoque_status = 'lancado', estoque_lancado_em = pi.created_at, estoque_lancado_por = pi.created_by
  FROM public.purchase_invoices pi
 WHERE pi.nfe_key = r.chave_acesso AND r.estoque_status <> 'lancado';

-- Lista da sub-aba: uma chamada devolve página, total, empresas e permissão.
CREATE OR REPLACE FUNCTION public.nfe_received_list(
  p_company_id uuid DEFAULT NULL, p_estoque text DEFAULT 'nao_lancado',
  p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_term text := lower(nullif(btrim(coalesce(p_search, '')), ''));
  v_digits text := regexp_replace(coalesce(p_search, ''), '\D', '', 'g');
  v_limit int := LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
  v_offset int := GREATEST(0, COALESCE(p_offset, 0));
  v_total bigint; v_rows jsonb; v_companies jsonb;
BEGIN
  IF NOT public._nfe_received_staff() THEN
    RAISE EXCEPTION 'Acesso restrito ao Estoque' USING ERRCODE = '42501';
  END IF;

  WITH f AS MATERIALIZED (
    SELECT r.id, r.company_id, r.chave_acesso, r.numero, r.serie, r.emitente_nome, r.emitente_cnpj, r.valor_total,
           r.data_emissao, r.situacao_nfe, r.estoque_status, r.estoque_lancado_em, r.estoque_lancado_por,
           r.manifestacao_status, r.manifestacao_data, r.xml_path
      FROM public.nfe_received r
     WHERE (p_company_id IS NULL OR r.company_id = p_company_id)
       AND CASE COALESCE(p_estoque, 'todas')
             WHEN 'lancado' THEN r.estoque_status = 'lancado'
             WHEN 'cancelada' THEN r.situacao_nfe = 'cancelada'
             WHEN 'nao_lancado' THEN r.estoque_status <> 'lancado' AND r.situacao_nfe <> 'cancelada'
             ELSE true END
       AND (p_from IS NULL OR r.data_emissao >= (p_from::timestamp AT TIME ZONE 'America/Sao_Paulo'))
       AND (p_to IS NULL OR r.data_emissao < ((p_to + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo'))
       AND (v_term IS NULL
            OR position(v_term in lower(coalesce(r.emitente_nome, ''))) > 0
            OR (v_digits <> '' AND (r.numero::text = v_digits
                 OR (length(v_digits) >= 4 AND (position(v_digits in r.chave_acesso) > 0
                                               OR position(v_digits in coalesce(r.emitente_cnpj, '')) > 0)))))
  ), page AS (
    SELECT * FROM f ORDER BY data_emissao DESC NULLS LAST, id DESC LIMIT v_limit OFFSET v_offset
  )
  SELECT (SELECT count(*) FROM f),
         COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id, 'company_id', p.company_id, 'chave_acesso', p.chave_acesso, 'numero', p.numero, 'serie', p.serie,
           'emitente_nome', p.emitente_nome, 'emitente_cnpj', p.emitente_cnpj, 'valor_total', p.valor_total,
           'data_emissao', p.data_emissao, 'situacao_nfe', p.situacao_nfe, 'estoque_status', p.estoque_status,
           'estoque_lancado_em', p.estoque_lancado_em,
           'lancado_por', (SELECT pr.display_name FROM public.profiles pr WHERE pr.user_id = p.estoque_lancado_por LIMIT 1),
           'manifestacao_status', p.manifestacao_status, 'manifestacao_data', p.manifestacao_data,
           'tem_xml', p.xml_path IS NOT NULL,
           'purchase_invoice_id', pi.id, 'purchase_status', pi.status,
           'fornecedor_novo', (
             NOT EXISTS (SELECT 1 FROM public.nfe_received o
                          WHERE o.emitente_cnpj = p.emitente_cnpj AND o.id <> p.id
                            AND (o.data_emissao, o.id) < (p.data_emissao, p.id))
             AND NOT EXISTS (SELECT 1 FROM public.purchase_invoices x
                              WHERE regexp_replace(coalesce(x.supplier_cnpj, ''), '\D', '', 'g') = p.emitente_cnpj
                                AND x.nfe_key IS DISTINCT FROM p.chave_acesso))
         ) ORDER BY p.data_emissao DESC NULLS LAST, p.id DESC), '[]'::jsonb)
    INTO v_total, v_rows
    FROM page p LEFT JOIN public.purchase_invoices pi ON pi.nfe_key = p.chave_acesso;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', c.id, 'nome', COALESCE(c.trade_name, c.legal_name), 'cnpj', c.cnpj,
           'total_notas', (SELECT count(*) FROM public.nfe_received r WHERE r.company_id = c.id),
           'last_sync_at', s.last_sync_at, 'next_allowed_at', s.next_allowed_at, 'last_error', s.last_error
         ) ORDER BY c.cnpj), '[]'::jsonb)
    INTO v_companies
    FROM public.companies c LEFT JOIN public.nfe_distribuicao_state s ON s.company_id = c.id
   WHERE c.is_active;

  RETURN jsonb_build_object('total', v_total, 'rows', v_rows, 'companies', v_companies,
    'is_admin', public.has_role(auth.uid(), 'admin'::public.app_role), 'now', now());
END $$;
REVOKE ALL ON FUNCTION public.nfe_received_list(uuid, text, date, date, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nfe_received_list(uuid, text, date, date, text, integer, integer) TO authenticated;

-- Histórico de uma nota (sem os corpos trocados com o provedor).
CREATE OR REPLACE FUNCTION public.nfe_received_history(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public._nfe_received_staff() THEN
    RAISE EXCEPTION 'Acesso restrito ao Estoque' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'recebida_em', r.created_at, 'xml_baixado_em', r.xml_baixado_em, 'chave_acesso', r.chave_acesso,
    'eventos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'tipo', e.event_type, 'status', e.status, 'protocolo', e.protocolo, 'justificativa', e.justificativa,
        'quando', e.created_at, 'origem', e.origem,
        'quem', (SELECT pr.display_name FROM public.profiles pr WHERE pr.user_id = e.performed_by LIMIT 1),
        'motivo', CASE WHEN e.status <> 'ok' THEN left(COALESCE(e.response_payload->>'Error', e.response_payload->>'DsMotivo', e.response_payload->>'transport', ''), 300) END
      ) ORDER BY e.created_at DESC)
      FROM (SELECT * FROM public.nfe_received_events ev WHERE ev.nfe_received_id = r.id ORDER BY ev.created_at DESC LIMIT 200) e
    ), '[]'::jsonb))
    INTO v FROM public.nfe_received r WHERE r.id = p_id;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.nfe_received_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.nfe_received_history(uuid) TO authenticated;
