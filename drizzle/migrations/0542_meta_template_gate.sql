-- 1) Categoria atual conferida na Meta (cache curto do porteiro)
CREATE TABLE public.meta_template_categories (
  whatsapp_number_id uuid NOT NULL,
  template_name text NOT NULL,
  language text NOT NULL,
  category text,
  correct_category text,
  status text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (whatsapp_number_id, template_name, language)
);
GRANT SELECT ON public.meta_template_categories TO authenticated;
GRANT ALL ON public.meta_template_categories TO service_role;
ALTER TABLE public.meta_template_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe lê categorias conferidas" ON public.meta_template_categories
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

-- 2) Autorização explícita de marketing por origem (disparo, fluxo, campanha...) + modelo
CREATE TABLE public.meta_marketing_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  origin_kind text NOT NULL,
  origin_id text NOT NULL,
  template_name text NOT NULL,
  authorized_by uuid NOT NULL,
  authorized_by_name text,
  authorized_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (origin_kind, origin_id, template_name)
);
GRANT SELECT ON public.meta_marketing_authorizations TO authenticated;
GRANT ALL ON public.meta_marketing_authorizations TO service_role;
ALTER TABLE public.meta_marketing_authorizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Equipe lê autorizações de marketing" ON public.meta_marketing_authorizations
  FOR SELECT TO authenticated USING ((SELECT public.is_team_member((SELECT auth.uid()))));

CREATE OR REPLACE FUNCTION public.meta_marketing_authorize(p_origin_kind text, p_origin_id text, p_template text, p_on boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_name text;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Só administrador pode autorizar envio como marketing.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(btrim(p_origin_kind), '') = '' OR COALESCE(btrim(p_origin_id), '') = '' OR COALESCE(btrim(p_template), '') = '' THEN
    RAISE EXCEPTION 'Origem e modelo são obrigatórios.';
  END IF;
  IF p_on THEN
    SELECT COALESCE(NULLIF(u.raw_user_meta_data->>'full_name', ''), u.email) INTO v_name FROM auth.users u WHERE u.id = v_uid;
    INSERT INTO public.meta_marketing_authorizations (origin_kind, origin_id, template_name, authorized_by, authorized_by_name)
    VALUES (btrim(p_origin_kind), btrim(p_origin_id), btrim(p_template), v_uid, v_name)
    ON CONFLICT (origin_kind, origin_id, template_name)
      DO UPDATE SET authorized_by = EXCLUDED.authorized_by, authorized_by_name = EXCLUDED.authorized_by_name, authorized_at = now();
  ELSE
    DELETE FROM public.meta_marketing_authorizations a
     WHERE a.origin_kind = btrim(p_origin_kind) AND a.origin_id = btrim(p_origin_id) AND a.template_name = btrim(p_template);
  END IF;
  RETURN p_on;
END $$;
REVOKE ALL ON FUNCTION public.meta_marketing_authorize(text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.meta_marketing_authorize(text, text, text, boolean) TO authenticated, service_role;

-- 3) Avisos: origem e motivo do bloqueio
ALTER TABLE public.meta_template_category_alerts
  ADD COLUMN IF NOT EXISTS origin_kind text,
  ADD COLUMN IF NOT EXISTS origin_id text,
  ADD COLUMN IF NOT EXISTS origin_label text,
  ADD COLUMN IF NOT EXISTS reason text;

CREATE OR REPLACE FUNCTION public.meta_template_gate_alert(
  p_wn uuid, p_template text, p_language text, p_category text, p_previous text,
  p_origin_kind text, p_origin_id text, p_origin_label text, p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_cat text := upper(COALESCE(NULLIF(btrim(p_category), ''), 'DESCONHECIDA'));
BEGIN
  IF COALESCE(btrim(p_template), '') = '' THEN RETURN false; END IF;
  -- Um aviso por modelo + instância + categoria + origem enquanto não for dado como visto.
  IF EXISTS (SELECT 1 FROM public.meta_template_category_alerts a
              WHERE NOT a.acknowledged AND a.template_name = p_template
                AND a.whatsapp_number_id IS NOT DISTINCT FROM p_wn AND a.new_category = v_cat
                AND a.origin_kind IS NOT DISTINCT FROM p_origin_kind AND a.origin_id IS NOT DISTINCT FROM p_origin_id) THEN
    RETURN false;
  END IF;
  INSERT INTO public.meta_template_category_alerts
    (template_name, template_language, whatsapp_number_id, previous_category, new_category,
     cost_previous_brl, cost_new_brl, origin_kind, origin_id, origin_label, reason)
  VALUES (p_template, COALESCE(NULLIF(p_language, ''), 'pt_BR'), p_wn,
     upper(COALESCE(NULLIF(btrim(p_previous), ''), 'UTILITY')), v_cat,
     public.dispatch_unit_cost_for(COALESCE(NULLIF(btrim(p_previous), ''), 'UTILITY'), 'meta_cloud'),
     CASE WHEN v_cat = 'DESCONHECIDA' THEN NULL ELSE public.dispatch_unit_cost_for(v_cat, 'meta_cloud') END,
     p_origin_kind, p_origin_id, left(p_origin_label, 200), left(p_reason, 500));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.meta_template_gate_alert(uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_template_gate_alert(uuid, text, text, text, text, text, text, text, text) TO service_role;

-- 4) Categoria na hora do envio: primeiro a conferida na Meta (menos de 24 h); senão a regra antiga.
CREATE OR REPLACE FUNCTION public.resolve_meta_template_category(p_template text, p_wn uuid, p_fallback text DEFAULT NULL::text)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT upper(COALESCE(
    (SELECT COALESCE(NULLIF(c.correct_category, ''), c.category) FROM meta_template_categories c
      WHERE p_template IS NOT NULL AND c.template_name = p_template AND c.category IS NOT NULL
        AND (p_wn IS NULL OR c.whatsapp_number_id = p_wn)
        AND c.checked_at > now() - interval '24 hours'
      ORDER BY c.checked_at DESC LIMIT 1),
    (SELECT a.new_category FROM meta_template_category_alerts a
      WHERE p_template IS NOT NULL AND a.template_name = p_template AND a.new_category <> 'DESCONHECIDA'
        AND (p_wn IS NULL OR a.whatsapp_number_id IS NULL OR a.whatsapp_number_id = p_wn)
      ORDER BY a.detected_at DESC NULLS LAST LIMIT 1),
    (SELECT t.template_category FROM templates_carrossel t
      WHERE p_template IS NOT NULL AND t.template_category IS NOT NULL
        AND (t.template_id = p_template OR t.nome = p_template)
      ORDER BY (t.whatsapp_number_id = p_wn) DESC NULLS LAST, t.category_last_synced_at DESC NULLS LAST LIMIT 1),
    NULLIF(p_fallback, ''),
    (SELECT d.template_category FROM dispatch_history d
      WHERE p_template IS NOT NULL AND d.template_name = p_template AND d.template_category IS NOT NULL
      ORDER BY d.created_at DESC LIMIT 1)
  ))
$function$;

-- 5) Disparo em andamento: grava a categoria conferida e o custo dela (só quando muda; não toca em disparo concluído).
CREATE OR REPLACE FUNCTION public.dispatch_stamp_gate_category(p_dispatch_id uuid, p_category text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.dispatch_history d
     SET template_category_at_send = upper(p_category),
         unit_cost_at_send = public.dispatch_unit_cost_for(upper(p_category), COALESCE(d.provider_at_send, d.provider, public.wn_provider(d.whatsapp_number_id)))
   WHERE d.id = p_dispatch_id AND NULLIF(btrim(p_category), '') IS NOT NULL
     AND d.status NOT IN ('completed', 'cancelled', 'failed')
     AND d.template_category_at_send IS DISTINCT FROM upper(p_category);
$$;
REVOKE ALL ON FUNCTION public.dispatch_stamp_gate_category(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_stamp_gate_category(uuid, text) TO service_role;

-- 6) Modelos em uso (disparos agendados/pausados, fluxos ativos, campanhas ativas) para a conferência diária.
CREATE OR REPLACE FUNCTION public.meta_templates_in_use()
RETURNS TABLE (origin_kind text, origin_id text, origin_label text, whatsapp_number_id uuid, template_name text, language text, saved_category text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT 'dispatch', d.id::text, COALESCE(NULLIF(d.campaign_name, ''), 'Disparo ' || d.template_name), d.whatsapp_number_id, d.template_name,
         COALESCE(d.template_language, 'pt_BR'), d.template_category
    FROM dispatch_history d
   WHERE d.status NOT IN ('completed', 'cancelled', 'failed') AND d.template_name IS NOT NULL
  UNION ALL
  SELECT 'flow', f.id::text, f.name,
         CASE WHEN (s.action_config->>'whatsappNumberId') ~* '^[0-9a-f-]{36}$' THEN (s.action_config->>'whatsappNumberId')::uuid END,
         s.action_config->>'templateName', COALESCE(NULLIF(s.action_config->>'language', ''), 'pt_BR'), NULL
    FROM automation_flows f JOIN automation_steps s ON s.flow_id = f.id
   WHERE f.is_active AND s.action_type = 'send_template' AND COALESCE(s.action_config->>'templateName', '') <> ''
  UNION ALL
  SELECT 'campanha_auto', c.id::text, c.nome, c.whatsapp_number_id, t.template_id, COALESCE(t.template_language, c.template_language, 'pt_BR'), COALESCE(t.template_category, c.template_categoria)
    FROM campanhas_auto c JOIN templates_carrossel t ON t.nome = c.template_modelo AND (t.whatsapp_number_id = c.whatsapp_number_id OR t.whatsapp_number_id IS NULL)
   WHERE c.ativa AND t.template_id IS NOT NULL
  UNION ALL
  SELECT 'campanha_tamanho', r.id::text, 'Campanha por tamanho', r.whatsapp_number_id, r.template_name, COALESCE(r.template_language, 'pt_BR'), r.template_category
    FROM campanha_tamanho_rotinas r WHERE r.template_name IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.meta_templates_in_use() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_templates_in_use() TO service_role;