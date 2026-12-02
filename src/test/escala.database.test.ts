import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Escala 5x2 (Fase 2): SQL real da escala rodando em PostgreSQL descartável, nunca na produção.
describe('Escala 5x2: conferência, acesso e gravação', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'escala.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('escala semeada: 38/40h, 5 dias, só o buraco do Centro na quinta bloqueia', () => {
    expect(r.seed_horas).toBe('Ana Clara=38h/5,Emilly=38h/5,Jéssica=38h/5,Kewiny=38h/5,Naira=14h/3,Sara=38h/5,Valéria=36h/5,Vitória=38h/5,Viviane=38h/5');
    expect(r.seed_bloqueios).toBe('f:Loja Centro, quinta 10/12: 0 pessoa(s) às 14:00 (mínimo 1).');
  });
  it('a/b: Jéssica trabalha a sexta e mantém o sábado bloqueia por 46h e 6 dias, com sugestão', () => {
    expect(r.jessica_sexta).toBe('bloqueio|bloqueio');
    expect(r.jessica_msg).toContain('46h na semana (limite 40h)');
    expect(r.jessica_msg).toContain('6 dias trabalhados na semana (máximo 5)');
    expect(r.jessica_msg).toContain('trocar a folga');
    expect(r.jessica_msg).toContain('hora extra');
    expect(r.jessica_troca).toBe('nenhuma|nenhuma');
  });
  it('c: almoço de 60 min em turno acima de 6h', () => { expect(r.c_bloqueia).toBe('bloqueio'); expect(r.c_passa).toBe('nenhuma'); });
  it('d: 11h de descanso entre turnos', () => { expect(r.d_bloqueia).toBe('bloqueio'); expect(r.d_passa).toBe('nenhuma'); });
  it('e: no máximo 2h extras por dia (extra não conta no limite semanal)', () => { expect(r.e_bloqueia).toBe('bloqueio'); expect(r.e_passa).toBe('nenhuma|nenhuma'); });
  it('f: mínimo de 3 no salão da Pérola', () => { expect(r.f_bloqueia).toBe('bloqueio'); expect(r.f_passa).toBe('nenhuma'); });
  it('g: funções da live obrigatórias', () => { expect(r.g_bloqueia).toBe('bloqueio'); expect(r.g_passa).toBe('nenhuma'); });
  it('h: Centro sozinho no almoço pede cobertura e sugere volante; Centro vazio bloqueia', () => {
    expect(r.h_seg_aviso).toContain('Precisa de cobertura de almoço 12h–14h');
    expect(r.h_seg_aviso).toContain('Emilly');
    expect(r.h_volante_resolve).toBe('resolvido');
    expect(r.h_centro_vazio).toBe('bloqueio');
  });
  it('i: uma loja por horário e só lojas liberadas', () => {
    expect(r.i_duplo).toBe('bloqueio'); expect(r.i_loja).toBe('bloqueio'); expect(r.i_passa).toBe('nenhuma');
  });
  it('gravação: bloqueio não grava; admin grava e aprova hora extra', () => {
    expect(r.admin_salva).toBe('true');
    expect(r.admin_bloqueio_nao_grava).toBe('bloqueios|0');
    expect(r.admin_aprova).toBe('true');
    expect(r.admin_aprova_status).toBe('aprovada');
    expect(r.base_bloqueia).toBe('bloqueios|6');
  });
  it('gerente: só a própria loja; hora extra vira proposta; não aprova', () => {
    expect(r.modulo_escala).toBe('1');
    expect(r.gerente_centro).toContain('Você só pode alterar a escala da sua loja');
    expect(r.gerente_propria).toBe('true');
    expect(r.gerente_hora_extra).toBe('true|1');
    expect(r.gerente_nao_aprova).toContain('Só o admin aprova');
    expect(r.gerente_le).toBe('Viviane,Jéssica,Vitória,Kewiny,Emilly,Ana Clara,Sara');
  });
  it('funcionária lê só a própria escala e não confere nem grava', () => {
    expect(r.func_le_tabela).toBe('Sara');
    expect(r.func_le_base_outros).toBe('0');
    expect(r.func_mes).toBe('Sara');
    expect(r.func_validar).toBe('erro:42501');
    expect(r.func_salvar).toBe('erro:42501');
  });
  it('usuário comum não vê nada', () => { expect(r.comum_tabela).toBe('0'); expect(r.comum_mes).toBe('erro:42501'); });
  it('gravação direta nas tabelas é negada, mesmo para admin; anon sem acesso', () => {
    expect(r.direto_insert).toBe('erro:42501'); expect(r.direto_update).toBe('erro:42501'); expect(r.direto_delete).toBe('erro:42501');
    expect(r.anon_exec).toBe('false');
  });
});
