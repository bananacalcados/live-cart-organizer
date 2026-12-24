-- Alerta "na agência agora": roda as migrações reais num Postgres descartável (bash src/test/runLiveShownReappear.sh supportAgencyAlerts.database.sql).
\set ON_ERROR_STOP on
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('test.role', true),''),'authenticated') $$;
CREATE PUBLICATION supabase_realtime;
CREATE TABLE public.profiles(user_id uuid, display_name text);
CREATE TABLE public.whatsapp_numbers(id uuid PRIMARY KEY, label text);
CREATE TABLE public.whatsapp_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text, message text, direction text, media_type text,
  whatsapp_number_id uuid, channel text, sender_name text, is_group boolean, source text, created_at timestamptz DEFAULT now());
CREATE TABLE public.chat_conversation_lanes(phone_key text, whatsapp_number_id text, lane text, moved_by uuid, moved_at timestamptz, PRIMARY KEY(phone_key, whatsapp_number_id));
CREATE TABLE public.team(uid uuid);
CREATE FUNCTION public.is_team_member(_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.team WHERE uid=_uid) $$;
CREATE FUNCTION public.support_normalize_text(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(translate(lower(coalesce(p,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '\s+', ' ', 'g') $$;
CREATE FUNCTION public._support_move_to_support_line(p_phone text, p_number uuid, p_by uuid) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN INSERT INTO public.chat_conversation_lanes VALUES (right(regexp_replace(p_phone,'\D','','g'),8), coalesce(p_number::text,''), 'support', p_by, now())
  ON CONFLICT (phone_key, whatsapp_number_id) DO UPDATE SET lane='support'; RETURN true; END $$;
CREATE FUNCTION public.pickup_shipping_question(t text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.support_ai_enqueue(a uuid, b text, c uuid, d text, e text) RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
\i drizzle/migrations/0516_support_agency_alerts.sql
\i drizzle/migrations/0517_support_agency_text_match_payment_guard.sql
CREATE TRIGGER trg_support_auto_detect AFTER INSERT ON public.whatsapp_messages FOR EACH ROW
  WHEN (NEW.direction='incoming' AND NEW.is_group IS NOT TRUE AND NEW.message IS NOT NULL AND NEW.source IS DISTINCT FROM 'instagram_backfill')
  EXECUTE FUNCTION public.support_auto_detect_trigger();

INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-0000000000a1','bia@loja.test'),('00000000-0000-0000-0000-0000000000a2','ana@loja.test'),('00000000-0000-0000-0000-0000000000b9','fora@x.test');
INSERT INTO public.team VALUES ('00000000-0000-0000-0000-0000000000a1'),('00000000-0000-0000-0000-0000000000a2');
INSERT INTO public.profiles VALUES ('00000000-0000-0000-0000-0000000000a1','Bia');
INSERT INTO public.whatsapp_numbers VALUES ('00000000-0000-0000-0000-000000000011','Meta Pérola'),('00000000-0000-0000-0000-000000000022','Whats Centro'),('00000000-0000-0000-0000-000000000033','@bananacalcados');

DO $$
DECLARE n int; a public.support_agency_alerts%ROWTYPE; j jsonb;
BEGIN
  -- 1) Texto: termos pedidos e relatos reais disparam; pagamento/conversa normal não.
  ASSERT public.support_agency_text_match('Está informando contrato suspenso de voces');
  ASSERT public.support_agency_text_match('E deu a mensagem cartão suspenso');
  ASSERT public.support_agency_text_match('O meu código está cancelado');
  ASSERT public.support_agency_text_match('Código não aceito') AND public.support_agency_text_match('não aceitou o código');
  ASSERT public.support_agency_text_match('código inválido') AND public.support_agency_text_match('Não consegui postar');
  ASSERT public.support_agency_text_match('Estou na agência e não deixam postar');
  ASSERT public.support_agency_text_match('aqui nos correios deu erro na postagem');
  ASSERT NOT public.support_agency_text_match('Estou no correio postando agora, deu tudo certo');
  ASSERT NOT public.support_agency_text_match('meu cartão foi bloqueado, posso pagar no pix?');
  ASSERT NOT public.support_agency_text_match('o codigo pix esta invalido');
  ASSERT NOT public.support_agency_text_match('Qual o código de rastreio?');

  -- 2) Mensagem comum não cria alerta; mensagem com o problema cria (Meta), com trecho, instância e linha de Suporte.
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,channel,sender_name) VALUES ('5511999990001','Oi, tudo bem?','incoming','00000000-0000-0000-0000-000000000011','whatsapp','Cliente Um');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=0;
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,channel,sender_name) VALUES ('5511999990001','Estou no correio e disseram contrato suspenso','incoming','00000000-0000-0000-0000-000000000011','whatsapp','Cliente Um');
  SELECT * INTO a FROM public.support_agency_alerts;
  ASSERT a.status='aberto' AND a.phone_key='99990001' AND a.customer_name='Cliente Um' AND a.excerpt LIKE '%contrato suspenso%';
  ASSERT (SELECT lane FROM public.chat_conversation_lanes WHERE phone_key='99990001')='support';
  ASSERT (SELECT count(*) FROM public.support_correios_incidents)=0, 'uma cliente só não abre aviso geral';

  -- 3) Nova mensagem da mesma cliente só atualiza a última mensagem (sem alerta duplicado). Enviadas por nós e grupos não contam.
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,channel) VALUES ('5511999990001','código cancelado, e agora?','incoming','00000000-0000-0000-0000-000000000011','whatsapp');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=1 AND (SELECT last_message FROM public.support_agency_alerts)='código cancelado, e agora?';
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id) VALUES ('5511999990077','contrato suspenso','outgoing','00000000-0000-0000-0000-000000000011');
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,is_group) VALUES ('5511999990078','contrato suspenso','incoming','00000000-0000-0000-0000-000000000011',true);
  -- Mensagem antiga reimportada não é "agora".
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,created_at) VALUES ('5511999990079','contrato suspenso','incoming','00000000-0000-0000-0000-000000000011',now()-interval '3 hours');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=1;

  -- 4) Imagem: sozinha não dispara; com relato parecido nos últimos 10 min (uazapi) dispara.
  INSERT INTO public.whatsapp_messages(phone,message,direction,media_type,whatsapp_number_id) VALUES ('5533988880002','📎 image','incoming','image','00000000-0000-0000-0000-000000000022');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=1;
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,created_at) VALUES ('5533988880003','vou tentar postar hoje','incoming','00000000-0000-0000-0000-000000000022',now()-interval '4 minutes');
  INSERT INTO public.whatsapp_messages(phone,message,direction,media_type,whatsapp_number_id) VALUES ('5533988880003','📎 image','incoming','image','00000000-0000-0000-0000-000000000022');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=1, 'texto sem problema + imagem não dispara';
  -- 5) Instagram: segunda cliente diferente em 60 min abre o aviso geral.
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id,channel,sender_name) VALUES ('17841400000004','não consigo postar, o código não foi aceito','incoming','00000000-0000-0000-0000-000000000033','instagram','@cliente.dois');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=2;
  ASSERT (SELECT count(*) FROM public.support_correios_incidents WHERE status='aberto')=1;
  INSERT INTO public.whatsapp_messages(phone,message,direction,media_type,whatsapp_number_id) VALUES ('17841400000004','📎 image','incoming','image','00000000-0000-0000-0000-000000000033');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts)=2, 'imagem da mesma cliente não duplica';

  -- 6) IA: aberto e sem resposta → responde uma vez; depois silêncio.
  PERFORM set_config('test.role','service_role',false);
  j := public.support_agency_ai_state('+55 (11) 99999-0001');
  ASSERT (j->>'open')::boolean AND NOT (j->>'replied')::boolean;
  PERFORM public.support_agency_ai_replied((j->>'id')::uuid);
  ASSERT (public.support_agency_ai_state('5511999990001')->>'replied')::boolean;
  ASSERT NOT (public.support_agency_ai_state('5511777770000')->>'open')::boolean;
  PERFORM set_config('test.role','authenticated',false);

  -- 7) Quem não é da equipe não lê nem assume.
  PERFORM set_config('test.uid','00000000-0000-0000-0000-0000000000b9',false);
  BEGIN PERFORM public.support_agency_state(); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.support_agency_claim(a.id); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;

  -- 8) Assumir: só a primeira pessoa fica registrada, com o tempo que levou.
  PERFORM set_config('test.uid','00000000-0000-0000-0000-0000000000a1',false);
  j := public.support_agency_state();
  ASSERT jsonb_array_length(j->'alerts')=2 AND (j->'incident'->>'clientes')::int=2;
  ASSERT EXISTS(SELECT 1 FROM jsonb_array_elements(j->'alerts') e WHERE e->>'phone'='5511999990001' AND e->>'instance_label'='Meta Pérola' AND e->>'status'='aberto');
  ASSERT (public.support_agency_claim(a.id)->>'ok')::boolean;
  PERFORM set_config('test.uid','00000000-0000-0000-0000-0000000000a2',false);
  j := public.support_agency_claim(a.id);
  ASSERT NOT (j->>'ok')::boolean AND j->>'assumido_por_nome'='Bia';
  SELECT * INTO a FROM public.support_agency_alerts WHERE id=a.id;
  ASSERT a.status='assumido' AND a.assumido_por_nome='Bia' AND a.segundos_ate_assumir>=0;

  -- 9) Resolver exige dizer como; registra quem e como. Depois disso a IA volta ao normal e novo relato abre novo alerta.
  BEGIN PERFORM public.support_agency_resolve(a.id,'qualquer'); ASSERT false; EXCEPTION WHEN raise_exception THEN NULL; END;
  ASSERT (public.support_agency_resolve(a.id,'frenet','Etiqueta nova enviada')->>'ok')::boolean;
  SELECT * INTO a FROM public.support_agency_alerts WHERE id=a.id;
  ASSERT a.status='resolvido' AND a.resolucao='frenet' AND a.resolvido_por_nome='ana' AND a.assumido_por_nome='Bia';
  ASSERT jsonb_array_length(public.support_agency_state()->'alerts')=1;
  -- Imagem logo após resolver não reabre pelo relato antigo.
  INSERT INTO public.whatsapp_messages(phone,message,direction,media_type,whatsapp_number_id) VALUES ('5511999990001','📎 image','incoming','image','00000000-0000-0000-0000-000000000011');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts WHERE phone_key='99990001')=1;
  INSERT INTO public.whatsapp_messages(phone,message,direction,whatsapp_number_id) VALUES ('5511999990001','voltei e o código foi recusado de novo','incoming','00000000-0000-0000-0000-000000000011');
  ASSERT (SELECT count(*) FROM public.support_agency_alerts WHERE phone_key='99990001')=2;

  -- 10) Faixa: fica até "Normalizado"; só volta com novo par de clientes.
  ASSERT (public.support_correios_incident_normalize()->>'ok')::boolean;
  ASSERT public.support_agency_state()->'incident' = 'null'::jsonb;
  ASSERT (SELECT normalizado_por_nome FROM public.support_correios_incidents)='ana';

  -- 11) Acesso direto: equipe só lê; ninguém anônimo.
  ASSERT has_table_privilege('authenticated','public.support_agency_alerts','SELECT') AND NOT has_table_privilege('authenticated','public.support_agency_alerts','UPDATE');
  ASSERT NOT has_table_privilege('anon','public.support_agency_alerts','SELECT');
  ASSERT NOT has_function_privilege('anon','public.support_agency_state()','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.support_agency_ai_replied(uuid)','EXECUTE');
  RAISE NOTICE 'OK: alerta na agência';
END $$;
