ALTER TABLE public.support_auto_suggestions ADD COLUMN IF NOT EXISTS delivery_evidence jsonb NOT NULL DEFAULT '{}'::jsonb;
COMMENT ON COLUMN public.support_auto_suggestions.delivery_evidence IS 'Evidência de entrega por venda, privada ao suporte; não altera rastreio nem renova prazo por repetição da cliente.';
CREATE INDEX IF NOT EXISTS support_delivery_evidence_idx ON public.support_auto_suggestions USING gin(delivery_evidence) WHERE delivery_evidence <> '{}'::jsonb;

CREATE OR REPLACE FUNCTION public._support_auto_customer_key(p_phone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT CASE WHEN d ~ '^[0-9]{10,13}$' THEN left(regexp_replace(d,'^55(?=[0-9]{10,11}$)',''),2)||right(d,8) ELSE d END
 FROM (SELECT regexp_replace(coalesce(p_phone,''),'\D','','g') d) x
$$;
REVOKE ALL ON FUNCTION public._support_auto_customer_key(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._support_auto_customer_key(text) TO service_role;
CREATE INDEX IF NOT EXISTS support_outbox_auto_customer_idx ON public.support_outbox(public._support_auto_customer_key(phone),sent_at) WHERE requested_by='assistant_auto';

CREATE OR REPLACE FUNCTION public._support_response_equivalent(a jsonb,b jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE ta text; tb text; fa jsonb; fb jsonb; overlap numeric; n1 int; n2 int; facts1 text[]; facts2 text[];
BEGIN
 IF b IS NULL THEN RETURN false; END IF;
 IF coalesce(a->>'intent','')<>coalesce(b->>'intent','') OR a->'sale_id' IS DISTINCT FROM b->'sale_id'
   OR a->'link_type' IS DISTINCT FROM b->'link_type' OR coalesce(a->'link_groups','null'::jsonb)<>coalesce(b->'link_groups','null'::jsonb) THEN RETURN false; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('acao',x->>'acao','pedido',x->'pedido','resultado',x->'resultado') ORDER BY x->>'acao',(x->'pedido')::text),'[]'::jsonb) INTO fa
 FROM jsonb_array_elements(coalesce(nullif(a->'agent_actions','null'::jsonb),'[]'::jsonb)) x WHERE x->>'acao' IN ('checar_elegibilidade','consultar_rastreio','consultar_reversa_mais_recente','consultar_numeracoes','consultar_estorno');
 SELECT coalesce(jsonb_agg(jsonb_build_object('acao',x->>'acao','pedido',x->'pedido','resultado',x->'resultado') ORDER BY x->>'acao',(x->'pedido')::text),'[]'::jsonb) INTO fb
 FROM jsonb_array_elements(coalesce(nullif(b->'agent_actions','null'::jsonb),'[]'::jsonb)) x WHERE x->>'acao' IN ('checar_elegibilidade','consultar_rastreio','consultar_reversa_mais_recente','consultar_numeracoes','consultar_estorno');
 IF fa<>fb OR coalesce(a->'tracking_info','null'::jsonb)<>coalesce(b->'tracking_info','null'::jsonb) THEN RETURN false; END IF;
 ta:=public._erp_fold(regexp_replace(coalesce(a->>'suggested_text',''),E'\\n\\n🤖 Aqui é o atendimento automático por IA.*$','','s'));
 tb:=public._erp_fold(regexp_replace(coalesce(b->>'suggested_text',''),E'\\n\\n🤖 Aqui é o atendimento automático por IA.*$','','s'));
 ta:=regexp_replace(ta,'[^a-z0-9{}:/?=._-]+',' ','g'); tb:=regexp_replace(tb,'[^a-z0-9{}:/?=._-]+',' ','g');
 SELECT array_agg(m[1] ORDER BY m[1]) INTO facts1 FROM regexp_matches(ta,'(https?://[^ ]+|[0-9]+)','g') m;
 SELECT array_agg(m[1] ORDER BY m[1]) INTO facts2 FROM regexp_matches(tb,'(https?://[^ ]+|[0-9]+)','g') m;
 IF facts1 IS DISTINCT FROM facts2 THEN RETURN false; END IF;
 IF btrim(ta)=btrim(tb) THEN RETURN true; END IF;
 IF a->>'decision'='enviar_link' AND b->>'decision'='enviar_link' THEN RETURN true; END IF;
 IF a->'tracking_info' IS NOT NULL AND a->'tracking_info'<>'null'::jsonb THEN RETURN true; END IF;
 WITH aa AS (SELECT DISTINCT w FROM regexp_split_to_table(ta,' +') w WHERE length(w)>1),
 bb AS (SELECT DISTINCT w FROM regexp_split_to_table(tb,' +') w WHERE length(w)>1)
 SELECT (SELECT count(*) FROM aa),(SELECT count(*) FROM bb),(SELECT count(*)::numeric FROM aa JOIN bb USING(w)) INTO n1,n2,overlap;
 RETURN least(n1,n2)>=4 AND overlap/greatest(n1,n2,1)>=0.85;
END $$;
REVOKE ALL ON FUNCTION public._support_response_equivalent(jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._support_response_equivalent(jsonb,jsonb) TO service_role;

DO $patch$
DECLARE def text; old text; fresh text;
BEGIN
 SELECT pg_get_functiondef('public._check_exchange_eligibility_core(text,text,date,text)'::regprocedure) INTO def;
 old:='  IF v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source IN (''carrier'',''retirada'') THEN';
 IF position(old IN def)=0 THEN RAISE EXCEPTION 'core de elegibilidade mudou; revisão necessária'; END IF;
 def:=replace(def,'v_defect boolean :=','v_support jsonb; v_defect boolean :=');
 fresh:=$branch$  v_support := CASE WHEN auth.role()='service_role' THEN nullif(current_setting('app.support_delivery_evidence',true),'')::jsonb ELSE NULL END;
  IF v_support IS NULL OR v_support->>'sale_id' IS DISTINCT FROM v_sale::text THEN
    SELECT delivery_evidence->v_sale::text INTO v_support FROM public.support_auto_suggestions
    WHERE delivery_evidence <> '{}'::jsonb AND delivery_evidence ? v_sale::text
    ORDER BY (delivery_evidence->v_sale::text->>'source'='carrier') DESC,(delivery_evidence->v_sale::text->>'at')::timestamptz LIMIT 1;
  END IF;
  IF v_sim.delivered_at IS NOT NULL AND v_sim.delivered_source IN ('carrier','retirada') THEN$branch$;
 def:=replace(def,old,fresh);
 old:='  ELSIF p_customer_reported_date IS NOT NULL THEN';
 fresh:=$branch$  ELSIF v_support->>'source' IN ('carrier','customer_informed') AND (v_support->>'at')::timestamptz<=now()
    AND (v_support->>'source'='carrier' OR v_shipped IS NOT NULL AND (v_support->>'message_at')::timestamptz>=v_shipped) THEN
    v_deliv := (v_support->>'at')::timestamptz; v_src := v_support->>'source';
  ELSIF p_customer_reported_date IS NOT NULL THEN$branch$;
 IF position(old IN def)=0 THEN RAISE EXCEPTION 'ramo de data mudou'; END IF;
 EXECUTE replace(def,old,fresh);
END $patch$;

CREATE OR REPLACE FUNCTION public.support_delivery_eligibility(p_sale uuid,p_type text,p_reason text,p_at timestamptz,p_source text,p_message_at timestamptz,p_persist boolean DEFAULT false,p_suggestion uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE sale record; e jsonb; ev jsonb; prev text; stored jsonb;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'forbidden'; END IF;
 SELECT id,shipped_at INTO sale FROM public.pos_sales WHERE id=p_sale;
 IF NOT FOUND OR p_source IS NULL OR p_source NOT IN ('carrier','customer_informed') OR p_at IS NULL OR p_at>now() THEN RAISE EXCEPTION 'evidencia_entrega_invalida'; END IF;
 IF p_source='customer_informed' AND (sale.shipped_at IS NULL OR p_message_at IS NULL OR p_message_at<sale.shipped_at OR p_message_at>now()
   OR (p_at AT TIME ZONE 'America/Sao_Paulo')::date<(sale.shipped_at AT TIME ZONE 'America/Sao_Paulo')::date OR p_at>p_message_at) THEN RAISE EXCEPTION 'declaracao_recebimento_invalida'; END IF;
 e:=public.check_exchange_eligibility(p_sale::text,p_type,NULL,p_reason);
 IF e->>'reason'<>'sem_data_de_entrega' AND NOT (e->>'delivered_source'='customer_informed' AND p_source='carrier') THEN RETURN e; END IF;
 ev:=jsonb_build_object('sale_id',p_sale,'at',p_at,'source',p_source,'message_at',p_message_at);
 IF p_persist THEN
   IF p_suggestion IS NULL THEN RAISE EXCEPTION 'sugestao_obrigatoria'; END IF;
   SELECT delivery_evidence->p_sale::text INTO stored FROM public.support_auto_suggestions WHERE id=p_suggestion FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'sugestao_inexistente'; END IF;
   IF stored IS NULL OR stored->>'source'='customer_informed' AND p_source='carrier' THEN
     UPDATE public.support_auto_suggestions SET delivery_evidence=delivery_evidence||jsonb_build_object(p_sale::text,ev) WHERE id=p_suggestion;
   ELSE ev:=stored; END IF;
 END IF;
 prev:=current_setting('app.support_delivery_evidence',true);
 PERFORM set_config('app.support_delivery_evidence',ev::text,true);
 e:=public.check_exchange_eligibility(p_sale::text,p_type,NULL,p_reason);
 PERFORM set_config('app.support_delivery_evidence',coalesce(prev,''),true);
 RETURN e;
END $$;
REVOKE ALL ON FUNCTION public.support_delivery_eligibility(uuid,text,text,timestamptz,text,timestamptz,boolean,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.support_delivery_eligibility(uuid,text,text,timestamptz,text,timestamptz,boolean,uuid) TO service_role;

DO $patch$
DECLARE def text; old text;
BEGIN
 SELECT pg_get_functiondef('public.central_context(text,text)'::regprocedure) INTO def;
 old:='SELECT coalesce(delivered_source IN (''carrier'',''retirada'') AND delivered_at<=now(),false) INTO trusted FROM shipment_simulations WHERE sale_id=s.id AND merged_into_id IS NULL ORDER BY created_at DESC LIMIT 1;';
 IF position(old IN def)=0 THEN RAISE EXCEPTION 'contexto da Central mudou'; END IF;
 EXECUTE replace(def,old,'trusted := e->>''delivered_source'' IN (''carrier'',''retirada'',''customer_informed'') AND (e->>''delivered_at'')::timestamptz<=now();');
END $patch$;
CREATE OR REPLACE FUNCTION public._central_group_delivery(p_sales uuid[])
RETURNS TABLE(delivered_at timestamptz,delivered_source text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH carrier AS (SELECT ss.delivered_at,ss.delivered_source FROM public.shipment_simulations ss WHERE ss.sale_id=ANY(p_sales) AND ss.delivered_source IN ('carrier','retirada') AND ss.delivered_at<=now()),
 evidence_raw AS (SELECT v.key,(v.value->>'at')::timestamptz at,v.value->>'source' source FROM public.support_auto_suggestions s
 CROSS JOIN LATERAL jsonb_each(s.delivery_evidence) v
 WHERE s.delivery_evidence <> '{}'::jsonb AND s.delivery_evidence ?| ARRAY(SELECT x::text FROM unnest(p_sales) x)
 AND v.key=ANY(ARRAY(SELECT x::text FROM unnest(p_sales) x)) AND v.value->>'source' IN ('carrier','customer_informed') AND (v.value->>'at')::timestamptz<=now()),
 evidence AS (SELECT DISTINCT ON(key) at,source FROM evidence_raw ORDER BY key,(source='carrier') DESC,at)
 SELECT c.delivered_at,c.delivered_source FROM carrier c
 UNION ALL SELECT e.at,e.source FROM evidence e WHERE NOT EXISTS(SELECT 1 FROM carrier)
 ORDER BY delivered_at DESC LIMIT 1
$$;

DO $patch$
DECLARE def text; old text; fresh text;
BEGIN
 SELECT pg_get_functiondef('public.support_suggestion_auto_enqueue(uuid)'::regprocedure) INTO def;
 def:=replace(def,'v_prev record;','v_prev record; v_day timestamptz; v_count integer;');
 old:='  v_active := s.return_flow_continuation';
 fresh:=$branch$  PERFORM pg_advisory_xact_lock(hashtextextended('support_auto_customer:'||public._support_auto_customer_key(s.phone),0));
  SELECT id INTO v_id FROM public.support_outbox WHERE idempotency_key='assistant-'||s.id::text;
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('queued',false,'reason','ja_na_fila'); END IF;
  IF s.reason='pediu_humano' THEN RETURN public._support_hold_to_team(s.id,'pediu_humano'); END IF;
  v_day:=date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  SELECT count(*) INTO v_count FROM public.support_outbox o WHERE o.requested_by='assistant_auto'
    AND public._support_auto_customer_key(o.phone)=public._support_auto_customer_key(s.phone)
    AND (o.status='sent' AND o.sent_at>=v_day OR o.status='pending');
  v_count:=v_count-(SELECT count(*) FROM public.support_outbox o WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='pending' AND o.claimed_at IS NULL);
  IF v_count>=4 THEN RETURN public._support_hold_to_team(s.id,'limite_4_respostas_dia'); END IF;
  SELECT coalesce(to_jsonb(p),jsonb_build_object('intent',s.intent,'sale_id',s.sale_id,'link_type',s.link_type,'link_groups',s.link_groups,'suggested_text',o.text)) payload INTO v_prev FROM public.support_outbox o LEFT JOIN public.support_auto_suggestions p ON p.id=o.suggestion_id
    WHERE o.requested_by='assistant_auto' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status='sent' AND o.sent_at>=now()-interval '24 hours' ORDER BY o.sent_at DESC LIMIT 1;
  IF public._support_response_equivalent(to_jsonb(s),v_prev.payload) THEN RETURN public._support_hold_to_team(s.id,'trava_24h_cliente_escreveu_de_novo'); END IF;
  v_active := s.return_flow_continuation$branch$;
 IF position(old IN def)=0 THEN RAISE EXCEPTION 'enqueue mudou'; END IF;
 def:=replace(def,old,fresh);
 old:=substring(def FROM '  ELSIF EXISTS\(SELECT 1 FROM public.support_outbox o WHERE o.requested_by=''assistant_auto'' AND o.phone=s.phone AND o.whatsapp_number_id=s.whatsapp_number_id AND o.status=''sent'' AND o.sent_at>=now\(\)-interval ''24 hours''\) THEN.*?\n  END IF;');
 IF old IS NULL THEN RAISE EXCEPTION 'trava antiga não encontrada'; END IF;
 def:=replace(def,old,E'  END IF;');
 def:=replace(def,'AND trim(o.text)=trim(s.suggested_text)','AND trim(o.text)=trim(s.suggested_text) AND public._support_response_equivalent(to_jsonb(s),(SELECT to_jsonb(p) FROM public.support_auto_suggestions p WHERE p.id=o.suggestion_id))');
 EXECUTE def;
END $patch$;

DO $patch$
DECLARE def text; old text; fresh text;
BEGIN
 SELECT pg_get_functiondef('public.support_outbox_claim(integer)'::regprocedure) INTO def;
 old:='      IF r.suggestion_id IS NOT NULL THEN';
 fresh:=$branch$      IF r.requested_by='assistant_auto' AND (SELECT count(*) FROM public.support_outbox o
        WHERE o.requested_by='assistant_auto' AND public._support_auto_customer_key(o.phone)=public._support_auto_customer_key(r.phone)
        AND (o.status='sent' AND o.sent_at>=(date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')
          OR o.claimed_at>=(date_trunc('day',now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AND o.status IN ('pending','failed')))>=4 THEN
        UPDATE public.support_outbox SET status='cancelled',error='Limite de quatro respostas automáticas por cliente no dia' WHERE id=r.id;
        IF r.suggestion_id IS NOT NULL THEN PERFORM public._support_hold_to_team(r.suggestion_id,'limite_4_respostas_dia'); END IF;
        CONTINUE;
      END IF;
      IF r.suggestion_id IS NOT NULL THEN$branch$;
 IF position(old IN def)=0 THEN RAISE EXCEPTION 'claim mudou'; END IF;
 EXECUTE replace(def,old,fresh);
END $patch$;

DO $patch$
DECLARE def text;
BEGIN
 SELECT pg_get_functiondef('public._support_hold_to_team(uuid,text)'::regprocedure) INTO def;
 def:=replace(def,'ELSE ''Cliente escreveu de novo e a trava de 1 resposta automática/24h segurou a IA.''',
 'WHEN ''limite_4_respostas_dia'' THEN ''Cliente atingiu quatro respostas automáticas no dia; a equipe continua o atendimento.'' WHEN ''pediu_humano'' THEN ''Cliente pediu atendimento da equipe.'' ELSE ''A nova resposta seria equivalente à anterior nas últimas 24h; a equipe continua o atendimento.''');
 EXECUTE def;
END $patch$;