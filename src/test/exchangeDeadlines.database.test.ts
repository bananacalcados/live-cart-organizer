import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Prazos de troca/devolução decididos pelo dono (01/12/2026), rodando o SQL real em PostgreSQL descartável.
describe('Prazos da troca, frete fora do prazo e defeito aprovado', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'exchangeDeadlines.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('faixas: dia 5 normal, dia 10 frete pago, dia 15 encerrado, dia 30 sem defeito encerrado, dia 30 defeito pendente', () => {
    expect(r.dia5_faixa).toBe('normal');
    expect(r.dia10_faixa).toBe('fora_prazo_frete_cliente');
    expect(r.dia15_faixa).toBe('encerrado');
    expect(r.dia30_nao_serviu).toBe('encerrado');
    expect(r.dia30_defeito_faixa).toBe('defeito_pendente_aprovacao');
  });
  it('dia 6: troca normal', () => expect(r.dia6_troca).toBe('eligible|dentro_do_prazo'));
  it('dia 8 e 14: troca só com frete pago pela cliente', () => {
    expect(r.dia8_troca).toBe('paid_shipping|troca_frete_cliente');
    expect(r.dia14_troca).toBe('paid_shipping|troca_frete_cliente');
  });
  it('dia 15: equipe com fora_do_prazo_14d e sem link de frete', () => {
    expect(r.dia15_troca).toBe('needs_human|fora_do_prazo_14d');
    expect(r.dia15_link).toBe('fora_do_prazo_14d');
  });
  it('devolução fora dos 7 dias continua com a equipe', () => expect(r.dia8_devolucao).toBe('needs_human|fora_do_prazo'));
  it('link do frete: R$ 30, reaproveitado, e só libera depois de pago', () => {
    expect(r.link_frete_valor).toBe('30.00');
    expect(r.link_reaproveitado).toBe('true');
    expect(r.dia10_sem_pagar).toBe('paid_shipping|troca_frete_cliente');
    expect(r.dia10_frete_pago).toBe('eligible|troca_frete_pago');
  });
  it('"defeito" dito sem foto no dia 30 não libera', () => expect(r.dia30_defeito_dito).toBe('needs_human|defeito_aguardando_aprovacao'));
  it('defeito sem foto não pode ser aprovado', () => expect(r.aprovar_sem_foto).toBe('bloqueado'));
  it('defeito com foto mas sem aprovação não libera', () => expect(r.dia30_defeito_sem_aprovacao).toBe('needs_human|defeito_aguardando_aprovacao'));
  it('defeito aprovado libera 90 dias, inclusive na Central', () => {
    expect(r.dia30_defeito_aprovado).toBe('eligible|defeito_aprovado');
    expect(r.dia30_aprovado_central_sem_motivo).toBe('eligible|defeito_aprovado');
  });
  it('defeito recusado não libera', () => expect(r.dia30_defeito_recusado).toBe('needs_human|fora_do_prazo_14d'));
  it('defeito aprovado não passa de 90 dias', () => expect(r.dia91_defeito_aprovado).toBe('needs_human|fora_do_prazo_14d'));
});
