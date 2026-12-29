import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Faturamento da vendedora (29/12/2026): troca aberta não tira a venda da meta, cancelar a troca devolve
// a venda e o histórico registra o que mudou. Roda o SQL real da migração em PostgreSQL descartável.
describe('Faturamento: troca não derruba a venda e o histórico registra as mudanças', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'saleRevenueGuard.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('update antigo de troca é neutralizado em silêncio e a venda fica na Expedição', () => {
    expect(r.troca_antiga_neutralizada).toBe('paid|ativo|-|conferencia');
    expect(r.troca_antiga_log).toBe('sem registro');
    expect(r.ordem_gatilhos).toBe('ab_pos_sales_troca_keeps_revenue < trg_pos_sales_cancel_leaves_expedition');
  });
  it('devolução, cancelamento real e estorno continuam cancelando', () => {
    expect(r.devolucao_aberta).toBe('paid|cancelado|devolucao|concluido');
    expect(r.devolucao_concluida).toBe('cancelled|cancelado|devolucao|concluido');
    expect(r.cancelamento_real_troca).toBe('cancelled|cancelado|troca|cancelado');
    expect(r.estorno).toBe('cancelled|cancelado|-|cancelado');
  });
  it('cancelar a troca reativa a venda só quando nada mais a segura', () => {
    expect(r.cancelar_troca_reativa).toBe('paid|ativo|-|concluido');
    expect(r.cancelar_troca_reativa_log).toBe('0>359.99(359.99) status_cancelamento: Venda voltou a contar no faturamento');
    expect(r.estorno_recusado_reativa).toBe('paid|ativo|-|concluido');
    expect(r.com_estorno_nao_reativa).toBe('paid|cancelado|troca|concluido');
    expect(r.outra_troca_aberta_nao_reativa).toBe('paid|cancelado|troca|concluido');
    expect(r.ultima_troca_cancelada_reativa).toBe('paid|ativo|-|concluido');
    expect(r.devolucao_concluida_nao_reativa).toBe('paid|cancelado|devolucao|concluido');
    expect(r.cancelada_de_verdade_nao_reativa).toBe('cancelled|cancelado|troca|concluido');
  });
  it('devolução convertida em troca devolve a venda ao faturamento', () => {
    expect(r.converter_em_troca_reativa).toBe('paid|ativo|-|concluido');
    expect(r.converter_em_troca_log).toBe('0>359.99(359.99) status_cancelamento: Venda voltou a contar no faturamento');
    expect(r.converter_em_troca_tipo).toBe('troca');
    expect(r.converter_com_outra_devolucao).toBe('paid|cancelado|troca|concluido');
  });
  it('histórico grava cancelamento, mudança de valor, troca de vendedora e exclusão', () => {
    expect(r.devolucao_concluida_log).toBe('359.99>0(-359.99) status+status_cancelamento: Devolução concluída: venda cancelada');
    expect(r.estorno_log).toBe('359.99>0(-359.99) status+status_cancelamento: Venda cancelada');
    expect(r.log_valor_e_vendedora).toContain('359.99>300(-59.99) total: Valor da venda mudou de R$ 359,99 para R$ 300,00');
    expect(r.log_valor_e_vendedora).toContain('300>300(0) seller_id: Vendedora trocada: Ana Clara → Bia');
    expect(r.log_vendedoras).toBe('Ana Clara>Bia');
    expect(r.log_retirada_site).toBe('Venda passou a contar só como retirada do site');
    expect(r.log_exclusao).toBe('50>0(-50) excluida: Venda apagada');
    expect(r.log_sem_frete).toBe('100>0(-100) status: Venda cancelada');
  });
  it('pagamento normal de venda nova não entra no histórico', () => {
    expect(r.pagamento_normal_sem_log).toBe('sem registro');
  });
  it('falha no histórico nunca impede a venda', () => {
    expect(r.falha_no_log_nao_trava).toBe('cancelled|ativo|-|cancelado / sem registro');
  });
  it('só a equipe lê; ninguém grava pela tela e não há acesso sem login', () => {
    expect(r.rls_ligada).toBe('true');
    expect(r.anon_le).toBe('false');
    expect(r.equipe_le).toBe('true');
    expect(r.equipe_grava).toBe('false');
  });
});
