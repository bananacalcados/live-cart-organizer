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
  it('domingo é folga por padrão e entra na semana (segunda a domingo)', () => {
    expect(r.dom_padrao).toBe('0|0/9');
    expect(r.dom_repousos_seed).toBe('2');
    expect(r.dom_conta_horas).toBe('2520|6');
  });
  it('domingo trabalhado: sem folga em troca bloqueia (6 dias) e avisa pagamento em dobro; com folga em troca passa limpo', () => {
    expect(r.dom_sem_comp).toBe('bloqueio|nenhuma|aviso');
    expect(r.dom_sem_comp_msg).toContain('domingo sem compensação: pagar em dobro');
    expect(r.dom_com_comp).toBe('nenhuma|nenhuma|nenhuma|nenhuma');
  });
  it('menos de 2 repousos na semana bloqueia, mesmo quando o 6º dia é hora extra', () => { expect(r.repouso_hora_extra).toBe('aviso|bloqueio'); });
  it('Natal: folga na sexta 25/12 (loja fechada) + domingo = 2 repousos, sem bloqueio', () => {
    expect(r.natal_repousos).toBe('nenhuma|nenhuma|nenhuma|2');
    expect(r.natal_domingo).toBe('nenhuma|nenhuma|aviso');
  });
  it('loja fechada não cobra mínimos nem funções da live; evento comum e a outra loja continuam cobrando', () => {
    expect(Number(r.natal_sem_marca_fg)).toBeGreaterThan(0);
    expect(r.natal_fechada_fg).toBe('0');
    expect(r.live_sem_marca).toBe('true');
    expect(r.live_fechada).toBe('0');
    expect(r.evento_comum_cobra).toBe('true');
    expect(r.so_centro).toBe('0|true');
    expect(r.especial_fechada).toBe('true');
    expect(r.especial_fechada_lida).toBe('true|true');
    expect(r.especial_padrao_lida).toBe('false');
    expect(r.anon_exec_novas).toBe('false|false');
  });
  it('opção Trabalho: cria exceção na data (inclusive domingo) e horário fixo semanal no domingo', () => {
    expect(r.trabalho_dom_bloqueia).toBe('bloqueios');
    expect(r.trabalho_dom_salva).toBe('true');
    expect(r.trabalho_dom_excecao).toBe('folga:aprovada,troca_folga:aprovada');
    expect(r.trabalho_dom_turno).toBe('true 09:00-13:00');
    expect(r.trabalho_ajuste).toBe('true');
    expect(r.trabalho_ajuste_turno).toBe('cobertura 480 13:00');
    expect(r.base_dom_invalido).toContain('Dia da semana inválido');
    expect(r.base_dom_salva).toBe('true');
    expect(r.base_dom_linhas).toBe('1|2');
    expect(r.base_dom_bloqueia).toBe('bloqueios');
    expect(r.base_dom_bloqueia_linhas).toBe('0');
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
