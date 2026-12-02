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

SELECT 'RESULT_JSON:' || jsonb_object_agg(caso, resultado)::text FROM results;
ROLLBACK;
