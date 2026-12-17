\set ON_ERROR_STOP 1
BEGIN;
-- Esquema sintético e descartável: nunca conecta na produção.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TABLE auth.ctx(uid uuid); INSERT INTO auth.ctx VALUES ('00000000-0000-0000-0000-0000000000a1'); GRANT SELECT ON auth.ctx TO authenticated;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT uid FROM auth.ctx $$;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
GRANT USAGE ON SCHEMA public TO authenticated;
CREATE TYPE app_role AS ENUM ('admin','manager','user');
CREATE TABLE user_roles(user_id uuid, role app_role);
CREATE TABLE user_module_permissions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, module text, created_at timestamptz DEFAULT now());
CREATE FUNCTION has_role(_user_id uuid, _role app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=_user_id AND role=_role) $$;
GRANT EXECUTE ON FUNCTION has_role(uuid, app_role) TO authenticated;
CREATE TABLE pos_stores(id uuid PRIMARY KEY, name text);
INSERT INTO pos_stores VALUES ('1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','Loja Perola'), ('4ade7b44-5043-4ab1-a124-7a6ab5468e29','Loja Centro');
CREATE TABLE pos_sellers(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, store_id uuid, is_active boolean DEFAULT true, created_at timestamptz DEFAULT now());
CREATE TABLE pos_commission_people(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, created_at timestamptz DEFAULT now());
INSERT INTO pos_sellers(name, store_id) VALUES ('Ana Clara','1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2');
INSERT INTO pos_commission_people(name) VALUES ('Viviane');
\ir ../../docs/database/20261207_escala_5x2.sql

CREATE TEMP TABLE results(caso text, resultado text);
GRANT ALL ON results TO authenticated;
CREATE FUNCTION t_try(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'passou'; EXCEPTION WHEN others THEN RETURN 'bloqueado:' || SQLERRM; END $$;
CREATE FUNCTION t_as(q text) RETURNS text LANGUAGE plpgsql AS $$ DECLARE r text; BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated'; EXECUTE q INTO r; EXECUTE 'RESET ROLE'; RETURN coalesce(r, 'null');
  EXCEPTION WHEN others THEN RETURN 'erro:' || SQLSTATE; END $$;
CREATE FUNCTION fid(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM escala_funcionarios WHERE nome = n $$;
CREATE FUNCTION alt(n text, d date, tipo text, ent text, sai text, alm int DEFAULT 60, loja text DEFAULT 'P', ali text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('funcionario_id', fid(n), 'data', d, 'tipo', tipo, 'entrada', ent, 'saida', sai, 'almoco_min', alm, 'almoco_inicio', ali,
    'loja_id', CASE loja WHEN 'P' THEN '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2' WHEN 'C' THEN '4ade7b44-5043-4ab1-a124-7a6ab5468e29' END) $$;
-- novas violações de uma regra para uma alteração
CREATE FUNCTION nv(a jsonb, regra text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(v->>'gravidade', ',' ORDER BY v->>'gravidade'), 'nenhuma') FROM jsonb_array_elements(
    escala_marcar_novas(escala_validar_core('2026-12-07', '[]'), escala_validar_core('2026-12-07', a))->'violacoes') v
  WHERE v->>'regra' = regra AND (v->>'nova')::boolean $$;

-- Usuários: admin, gerente Pérola (Viviane), gerente Centro (Valéria), funcionária (Sara), comum
INSERT INTO auth.users VALUES ('00000000-0000-0000-0000-0000000000a1','admin@x'),('00000000-0000-0000-0000-0000000000b1','vivi@x'),
  ('00000000-0000-0000-0000-0000000000c1','sara@x'),('00000000-0000-0000-0000-0000000000d1','comum@x');
INSERT INTO user_roles VALUES ('00000000-0000-0000-0000-0000000000a1','admin');

DO $$ DECLARE r jsonb; BEGIN
  -- Escala semeada
  r := escala_validar_core('2026-12-07', '[]');
  INSERT INTO results VALUES ('seed_bloqueios', (SELECT string_agg(v->>'regra' || ':' || (v->>'mensagem'), ' || ' ORDER BY v->>'data', v->>'regra') FROM jsonb_array_elements(r->'violacoes') v WHERE v->>'gravidade'='bloqueio'));
  INSERT INTO results VALUES ('seed_avisos', (SELECT string_agg(v->>'mensagem', ' || ' ORDER BY v->>'data') FROM jsonb_array_elements(r->'violacoes') v WHERE v->>'gravidade'='aviso'));
  INSERT INTO results VALUES ('seed_horas', (SELECT string_agg((p->>'nome') || '=' || escala_h((p->>'minutos')::numeric) || '/' || (p->>'dias'), ',' ORDER BY p->>'nome') FROM jsonb_array_elements(r->'pessoas') p));
  INSERT INTO results VALUES ('seed_lojas', (SELECT string_agg(to_char((l->>'data')::date,'Dy') || ':' || (l->>'presentes') || '/' || (l->>'minimo'), ',' ORDER BY l->>'loja_id', l->>'data') FROM jsonb_array_elements(r->'lojas') l));

  -- a/b) Jéssica trabalha a sexta e mantém o sábado
  INSERT INTO results VALUES ('jessica_sexta', nv(jsonb_build_array(alt('Jéssica','2026-12-11','cobertura','09:00','18:00',60)), 'a') || '|' || nv(jsonb_build_array(alt('Jéssica','2026-12-11','cobertura','09:00','18:00',60)), 'b'));
  INSERT INTO results VALUES ('jessica_msg', (SELECT string_agg(v->>'mensagem', ' || ') FROM jsonb_array_elements(escala_validar_core('2026-12-07', jsonb_build_array(alt('Jéssica','2026-12-11','cobertura','09:00','18:00',60)))->'violacoes') v WHERE v->>'pessoa'='Jéssica'));
  -- a/b passa: troca de folga (trabalha sexta, folga sábado)
  INSERT INTO results VALUES ('jessica_troca', nv(jsonb_build_array(alt('Jéssica','2026-12-11','troca_folga','09:00','18:00',60), jsonb_build_object('funcionario_id', fid('Jéssica'), 'data', '2026-12-12', 'tipo', 'folga')), 'a') || '|' ||
    nv(jsonb_build_array(alt('Jéssica','2026-12-11','troca_folga','09:00','18:00',60), jsonb_build_object('funcionario_id', fid('Jéssica'), 'data', '2026-12-12', 'tipo', 'folga')), 'b'));
  -- c) almoço
  INSERT INTO results VALUES ('c_bloqueia', nv(jsonb_build_array(alt('Viviane','2026-12-07','troca_folga','09:00','18:00',30)), 'c'));
  INSERT INTO results VALUES ('c_passa', nv(jsonb_build_array(alt('Viviane','2026-12-07','troca_folga','09:00','18:00',60)), 'c'));
  -- d) descanso 11h (segunda até 23h, terça 9h)
  INSERT INTO results VALUES ('d_bloqueia', nv(jsonb_build_array(alt('Viviane','2026-12-07','troca_folga','13:00','23:00',60)), 'd'));
  INSERT INTO results VALUES ('d_passa', nv(jsonb_build_array(alt('Viviane','2026-12-07','troca_folga','12:00','22:00',60)), 'd'));
  -- e) hora extra diária
  INSERT INTO results VALUES ('e_bloqueia', nv(jsonb_build_array(alt('Viviane','2026-12-07','hora_extra','09:00','21:00',60)), 'e'));
  INSERT INTO results VALUES ('e_passa', nv(jsonb_build_array(alt('Viviane','2026-12-07','hora_extra','09:00','20:00',60)), 'e') || '|' || nv(jsonb_build_array(alt('Viviane','2026-12-07','hora_extra','09:00','20:00',60)), 'a'));
  -- f) mínimo do salão (terça tem 3)
  INSERT INTO results VALUES ('f_bloqueia', nv(jsonb_build_array(jsonb_build_object('funcionario_id', fid('Emilly'), 'data', '2026-12-08', 'tipo', 'atestado')), 'f'));
  INSERT INTO results VALUES ('f_passa', nv(jsonb_build_array(jsonb_build_object('funcionario_id', fid('Jéssica'), 'data', '2026-12-08', 'tipo', 'atestado')), 'f'));
  -- g) funções da live
  INSERT INTO results VALUES ('g_bloqueia', nv(jsonb_build_array(jsonb_build_object('funcionario_id', fid('Kewiny'), 'data', '2026-12-07', 'tipo', 'atestado')), 'g'));
  INSERT INTO results VALUES ('g_passa', nv(jsonb_build_array(jsonb_build_object('funcionario_id', fid('Emilly'), 'data', '2026-12-07', 'tipo', 'atestado')), 'g'));
  -- h) Centro: segunda com volante cobrindo resolve o aviso; atestado da Valéria esvazia o Centro (bloqueio f)
  r := escala_validar_core('2026-12-07', '[]');
  INSERT INTO results VALUES ('h_seg_aviso', (SELECT v->>'mensagem' FROM jsonb_array_elements(r->'violacoes') v WHERE v->>'regra'='h' AND v->>'data'='2026-12-07'));
  INSERT INTO results VALUES ('h_volante_resolve', coalesce((SELECT 'ainda' FROM jsonb_array_elements(escala_validar_core('2026-12-07', jsonb_build_array(alt('Emilly','2026-12-07','cobertura','09:00','18:00',60,'C','13:00')))->'violacoes') v WHERE v->>'regra'='h' AND v->>'data'='2026-12-07'), 'resolvido'));
  INSERT INTO results VALUES ('h_centro_vazio', nv(jsonb_build_array(jsonb_build_object('funcionario_id', fid('Valéria'), 'data', '2026-12-07', 'tipo', 'atestado')), 'f'));
  -- i) mesma pessoa duas vezes no dia / loja não liberada
  INSERT INTO results VALUES ('i_duplo', nv(jsonb_build_array(alt('Emilly','2026-12-07','cobertura','09:00','13:00',0,'C'), alt('Emilly','2026-12-07','cobertura','13:00','18:00',0,'P')), 'i'));
  INSERT INTO results VALUES ('i_loja', nv(jsonb_build_array(alt('Viviane','2026-12-07','cobertura','09:00','18:00',60,'C')), 'i'));
  INSERT INTO results VALUES ('i_passa', nv(jsonb_build_array(alt('Emilly','2026-12-07','cobertura','09:00','18:00',60,'C','13:00')), 'i'));
END $$;

-- ===== Domingo, repousos e loja fechada =====
CREATE FUNCTION nv2(sem date, a jsonb, regra text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(v->>'gravidade', ',' ORDER BY v->>'gravidade'), 'nenhuma') FROM jsonb_array_elements(
    escala_marcar_novas(escala_validar_core(sem, '[]'), escala_validar_core(sem, a))->'violacoes') v
  WHERE v->>'regra' = regra AND (v->>'nova')::boolean $$;
CREATE FUNCTION folga(n text, d date) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('funcionario_id', fid(n), 'data', d, 'tipo', 'folga') $$;
CREATE FUNCTION todas_folga(d date) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_agg(jsonb_build_object('funcionario_id', id, 'data', d, 'tipo', 'folga')) FROM escala_funcionarios $$;
CREATE FUNCTION nfg(sem date, a jsonb, d date, loja uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM jsonb_array_elements(escala_validar_core(sem, a)->'violacoes') v
  WHERE v->>'regra' IN ('f','g','h') AND v->>'data' = d::text AND (loja IS NULL OR v->>'loja_id' = loja::text) $$;
DO $$ DECLARE r jsonb; a jsonb; lp uuid := '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'; lc uuid := '4ade7b44-5043-4ab1-a124-7a6ab5468e29'; BEGIN
  -- domingo é folga por padrão: ninguém tem linha de domingo e ninguém trabalha
  INSERT INTO results VALUES ('dom_padrao', (SELECT count(*) FROM escala_base WHERE dia_semana = 7) || '|' ||
    (SELECT count(*) FILTER (WHERE trabalha) || '/' || count(*) FILTER (WHERE tipo = 'folga') FROM escala_turnos('2026-12-13', '2026-12-13')));
  r := escala_validar_core('2026-12-07', '[]');
  INSERT INTO results VALUES ('dom_repousos_seed', (SELECT string_agg(DISTINCT p->>'repousos', ',') FROM jsonb_array_elements(r->'pessoas') p WHERE p->>'nome' <> 'Naira'));
  -- domingo trabalhado sem compensação: 6 dias bloqueia e avisa pagamento em dobro
  a := jsonb_build_array(alt('Viviane', '2026-12-13', 'troca_folga', '09:00', '13:00', 0));
  INSERT INTO results VALUES ('dom_sem_comp', nv(a, 'b') || '|' || nv(a, 'j') || '|' || nv(a, 'k'));
  INSERT INTO results VALUES ('dom_sem_comp_msg', (SELECT v->>'mensagem' FROM jsonb_array_elements(escala_validar_core('2026-12-07', a)->'violacoes') v WHERE v->>'regra' = 'k'));
  INSERT INTO results VALUES ('dom_conta_horas', (SELECT (p->>'minutos') || '|' || (p->>'dias') FROM jsonb_array_elements(escala_validar_core('2026-12-07', a)->'pessoas') p WHERE p->>'nome' = 'Viviane'));
  -- com folga compensatória no sábado: nada
  a := a || folga('Viviane', '2026-12-12');
  INSERT INTO results VALUES ('dom_com_comp', nv(a, 'a') || '|' || nv(a, 'b') || '|' || nv(a, 'j') || '|' || nv(a, 'k'));
  -- hora extra no dia de folga deixava só aviso; agora fica com 1 repouso e bloqueia
  a := jsonb_build_array(alt('Viviane', '2026-12-10', 'hora_extra', '09:00', '11:00', 0));
  INSERT INTO results VALUES ('repouso_hora_extra', nv(a, 'b') || '|' || nv(a, 'j'));

  -- Natal: 25/12 (sexta) loja fechada. Viviane trabalha a quinta (folga fixa dela) e folga sexta + domingo = 2 repousos
  a := jsonb_build_array(alt('Viviane', '2026-12-24', 'troca_folga', '09:00', '18:00', 60), folga('Viviane', '2026-12-25'));
  INSERT INTO results VALUES ('natal_sem_marca_fg', nfg('2026-12-21', todas_folga('2026-12-25'), '2026-12-25'));
  INSERT INTO escala_dias_especiais(data, loja_id, titulo, loja_fechada) VALUES ('2026-12-25', NULL, 'Natal — lojas fechadas', true);
  INSERT INTO results VALUES ('natal_repousos', nv2('2026-12-21', a, 'a') || '|' || nv2('2026-12-21', a, 'b') || '|' || nv2('2026-12-21', a, 'j') || '|' ||
    (SELECT p->>'repousos' FROM jsonb_array_elements(escala_validar_core('2026-12-21', a)->'pessoas') p WHERE p->>'nome' = 'Viviane'));
  INSERT INTO results VALUES ('natal_fechada_fg', nfg('2026-12-21', todas_folga('2026-12-25'), '2026-12-25'));
  -- feriado não compensa domingo: folga quinta (fixa) + sexta fechada + trabalha domingo = 2 repousos, sem bloqueio, com aviso
  a := jsonb_build_array(folga('Viviane', '2026-12-25'), alt('Viviane', '2026-12-27', 'troca_folga', '09:00', '13:00', 0));
  INSERT INTO results VALUES ('natal_domingo', nv2('2026-12-21', a, 'b') || '|' || nv2('2026-12-21', a, 'j') || '|' || nv2('2026-12-21', a, 'k'));

  -- segunda de live (28/12) com todo mundo de folga: sem a marca cobra mínimos e funções da live; com a marca não cobra
  INSERT INTO results VALUES ('live_sem_marca', (nfg('2026-12-28', todas_folga('2026-12-28'), '2026-12-28')::int > 0)::text);
  INSERT INTO escala_dias_especiais(data, loja_id, titulo, loja_fechada) VALUES ('2026-12-28', NULL, 'Teste — lojas fechadas', true);
  INSERT INTO results VALUES ('live_fechada', nfg('2026-12-28', todas_folga('2026-12-28'), '2026-12-28'));
  -- evento especial comum (sem loja fechada) continua cobrando
  INSERT INTO escala_dias_especiais(data, loja_id, titulo) VALUES ('2026-12-29', NULL, 'Lançamento');
  INSERT INTO results VALUES ('evento_comum_cobra', (nfg('2026-12-28', todas_folga('2026-12-29'), '2026-12-29')::int > 0)::text);
  -- fechada só no Centro: Centro não cobra, Pérola cobra
  INSERT INTO escala_dias_especiais(data, loja_id, titulo, loja_fechada) VALUES ('2026-12-30', lc, 'Centro fechado', true);
  INSERT INTO results VALUES ('so_centro', nfg('2026-12-28', todas_folga('2026-12-30'), '2026-12-30', lc) || '|' || (nfg('2026-12-28', todas_folga('2026-12-30'), '2026-12-30', lp)::int > 0)::text);
END $$;

-- ===== Permissões =====
-- Admin grava; bloqueio impede gravação
INSERT INTO results SELECT 'admin_salva', escala_salvar(jsonb_build_array(alt('Emilly','2026-12-07','cobertura','09:00','18:00',60,'C','13:00')), NULL)->>'ok';
INSERT INTO results SELECT 'admin_bloqueio_nao_grava', (escala_salvar(jsonb_build_array(alt('Jéssica','2026-12-11','cobertura','09:00','18:00',60)), 'x')->>'motivo') || '|' || (SELECT count(*) FROM escala_excecoes WHERE funcionario_id = fid('Jéssica'));

-- Gerente Pérola: Viviane com login e liberação "escala"
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000a1';
INSERT INTO results SELECT 'admin_liga_gerente', escala_funcionario_salvar(jsonb_build_object('id', fid('Viviane'), 'login_email', 'vivi@x'))->>'ok';
INSERT INTO results SELECT 'modulo_escala', count(*)::text FROM user_module_permissions WHERE user_id = '00000000-0000-0000-0000-0000000000b1' AND module = 'escala';
INSERT INTO results SELECT 'admin_liga_sara', escala_funcionario_salvar(jsonb_build_object('id', fid('Sara'), 'login_email', 'sara@x'))->>'ok';
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000b1';
INSERT INTO results SELECT 'gerente_centro', t_try(format('SELECT escala_salvar(%L::jsonb)', jsonb_build_array(jsonb_build_object('funcionario_id', fid('Valéria'), 'data', '2026-12-09', 'tipo', 'ferias'))));
INSERT INTO results SELECT 'gerente_propria', escala_salvar(jsonb_build_array(alt('Ana Clara','2026-12-10','troca_folga','09:00','18:00',60,'P','12:30'), jsonb_build_object('funcionario_id', fid('Ana Clara'), 'data', '2026-12-12', 'tipo', 'folga')))->>'ok';
INSERT INTO results SELECT 'gerente_hora_extra', (SELECT r->>'ok' || '|' || (r->>'pendentes_aprovacao') FROM (SELECT escala_salvar(jsonb_build_array(alt('Sara','2026-12-09','hora_extra','09:00','19:00',60,'P','11:30')), NULL) r) x);
INSERT INTO results SELECT 'gerente_nao_aprova', t_try(format('SELECT escala_aprovar_excecao(%L, true)', (SELECT id FROM escala_excecoes WHERE status = 'proposta')));
INSERT INTO results SELECT 'gerente_le', t_as('SELECT string_agg(nome, '','' ORDER BY ordem) FROM escala_funcionarios');
INSERT INTO results SELECT 'gerente_mes_centro', t_as($q$SELECT jsonb_array_length(escala_mes('2026-12-07','2026-12-13','4ade7b44-5043-4ab1-a124-7a6ab5468e29')->'funcionarios')::text$q$);
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000a1';
INSERT INTO results SELECT 'admin_aprova', escala_aprovar_excecao((SELECT id FROM escala_excecoes WHERE status = 'proposta'), true)->>'ok';
INSERT INTO results SELECT 'admin_aprova_status', status FROM escala_excecoes WHERE funcionario_id = fid('Sara') AND data = '2026-12-09' AND status <> 'cancelada';
-- Funcionária Sara: lê só a própria escala
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000c1';
INSERT INTO results SELECT 'func_le_tabela', t_as('SELECT string_agg(nome, '','') FROM escala_funcionarios');
INSERT INTO results SELECT 'func_le_base_outros', t_as($q$SELECT count(*)::text FROM escala_base WHERE funcionario_id <> (SELECT id FROM escala_funcionarios WHERE nome='Sara')$q$);
INSERT INTO results SELECT 'func_mes', t_as($q$SELECT (SELECT string_agg(f->>'nome', ',') FROM jsonb_array_elements(escala_mes('2026-12-07','2026-12-13')->'funcionarios') f)$q$);
INSERT INTO results SELECT 'func_validar', t_as($q$SELECT escala_validar('2026-12-07')::text$q$);
INSERT INTO results SELECT 'func_salvar', t_as($q$SELECT escala_salvar('[{"tipo":"folga"}]')::text$q$);
-- Usuário comum: nada
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000d1';
INSERT INTO results SELECT 'comum_tabela', t_as('SELECT count(*)::text FROM escala_funcionarios');
INSERT INTO results SELECT 'comum_mes', t_as($q$SELECT escala_mes('2026-12-07','2026-12-13')::text$q$);
-- Gravação direta negada até para admin
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000a1';
INSERT INTO results SELECT 'direto_insert', t_as(format($q$INSERT INTO escala_excecoes(funcionario_id, data, tipo) VALUES (%L, '2026-12-08', 'falta') RETURNING 'gravou'$q$, fid('Viviane')));
INSERT INTO results SELECT 'direto_update', t_as($q$UPDATE escala_funcionarios SET horas_semanais_max = 44 RETURNING 'gravou'$q$);
INSERT INTO results SELECT 'direto_delete', t_as($q$DELETE FROM escala_base RETURNING 'gravou'$q$);
INSERT INTO results SELECT 'anon_exec', (SELECT has_function_privilege('anon', 'escala_salvar(jsonb,text,text)', 'EXECUTE')::text);
INSERT INTO results SELECT 'log_registros', count(*)::text FROM escala_log;
-- Horário fixo: mudar a folga da Sara para sábado sem compensar deixa 6 dias -> desfaz
INSERT INTO results SELECT 'base_bloqueia', (escala_base_salvar(fid('Sara'), 2, '2026-12-14', false, '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2', '09:00', '18:00', 60, '11:30')->>'motivo') || '|' || (SELECT count(*) FROM escala_base WHERE funcionario_id = fid('Sara'));

-- ===== Opção "Trabalho" =====
UPDATE auth.ctx SET uid = '00000000-0000-0000-0000-0000000000a1';
-- só naquela data, em dia de folga (domingo): vira exceção troca_folga; sem a folga em troca não grava
INSERT INTO results SELECT 'trabalho_dom_bloqueia', escala_salvar(jsonb_build_array(alt('Viviane','2026-12-20','troca_folga','09:00','13:00',0)), 'x')->>'motivo';
INSERT INTO results SELECT 'trabalho_dom_salva', escala_salvar(jsonb_build_array(alt('Viviane','2026-12-20','troca_folga','09:00','13:00',0), folga('Viviane','2026-12-19')), NULL)->>'ok';
INSERT INTO results SELECT 'trabalho_dom_excecao', (SELECT string_agg(tipo || ':' || status, ',' ORDER BY data) FROM escala_excecoes WHERE funcionario_id = fid('Viviane') AND data IN ('2026-12-19','2026-12-20') AND status = 'aprovada')
;
INSERT INTO results SELECT 'trabalho_dom_turno', trabalha || ' ' || left(entrada::text, 5) || '-' || left(saida::text, 5) FROM escala_turnos('2026-12-20','2026-12-20') WHERE funcionario_id = fid('Viviane');
-- só naquela data, em dia que já é de trabalho: ajuste de horário como cobertura
INSERT INTO results SELECT 'trabalho_ajuste', escala_salvar(jsonb_build_array(alt('Viviane','2026-12-15','cobertura','09:00','18:00',60,'P','13:00')), NULL)->>'ok';
INSERT INTO results SELECT 'trabalho_ajuste_turno', tipo || ' ' || liquido_min || ' ' || left(almoco_inicio::text, 5) FROM escala_turnos('2026-12-15','2026-12-15') WHERE funcionario_id = fid('Viviane');
-- toda semana a partir de uma data, inclusive domingo: grava no horário fixo
INSERT INTO results SELECT 'base_dom_invalido', t_try(format('SELECT escala_base_salvar(%L, 8, %L, true)', fid('Naira'), '2026-12-21'));
INSERT INTO results SELECT 'base_dom_salva', escala_base_salvar(fid('Naira'), 7, '2026-12-21', false, '4ade7b44-5043-4ab1-a124-7a6ab5468e29', '09:00', '13:00', 0, NULL, NULL)->>'ok';
INSERT INTO results SELECT 'base_dom_linhas', (SELECT count(*) FROM escala_base WHERE dia_semana = 7 AND NOT e_folga)
  || '|' || (SELECT count(*) FILTER (WHERE trabalha) FROM escala_turnos('2026-12-20','2027-01-03') WHERE funcionario_id = fid('Naira') AND extract(isodow FROM data) = 7);
-- horário fixo de domingo para quem já trabalha 5 dias: fica com 1 repouso e não grava
INSERT INTO results SELECT 'base_dom_bloqueia', escala_base_salvar(fid('Emilly'), 7, '2026-12-21', false, '1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2', '09:00', '13:00', 0, NULL, 'x')->>'motivo';
INSERT INTO results SELECT 'base_dom_bloqueia_linhas', count(*)::text FROM escala_base WHERE funcionario_id = fid('Emilly') AND dia_semana = 7;
-- dia especial com loja fechada pela função da tela, e leitura do mês
INSERT INTO results SELECT 'especial_fechada', escala_dia_especial('2027-01-01', 'Ano-Novo', NULL, false, true)->>'ok';
INSERT INTO results SELECT 'especial_fechada_lida', (SELECT loja_fechada::text FROM escala_dias_especiais WHERE data = '2027-01-01')
  || '|' || (SELECT d->>'loja_fechada' FROM jsonb_array_elements(escala_mes('2026-12-28','2027-01-03')->'dias_especiais') d WHERE d->>'data' = '2027-01-01');
INSERT INTO results SELECT 'especial_padrao', escala_dia_especial('2027-01-05', 'Lançamento', NULL)->>'ok';
INSERT INTO results SELECT 'especial_padrao_lida', loja_fechada::text FROM escala_dias_especiais WHERE data = '2027-01-05';
INSERT INTO results SELECT 'anon_exec_novas', has_function_privilege('anon', 'escala_dia_especial(date,text,uuid,boolean,boolean)', 'EXECUTE')::text || '|' || has_function_privilege('anon', 'escala_loja_fechada(date,uuid)', 'EXECUTE')::text;

SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
