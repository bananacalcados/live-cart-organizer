import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Trocas/Devoluções (18/12/2026): aviso de reversa entregue. Roda o SQL real da migração em PostgreSQL descartável.
describe('Trocas/Devoluções: reversa que já chegou na loja', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'reverseArrival.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('reversa nunca consultada entra na rotina, na frente da consulta mais antiga; consulta recente, troca encerrada e código de fora não entram', () => {
    expect(r.rotina).toBe('AA111111111BR:true,BB222222222BR:false');
    expect(r.rotina_lote).toBe('1');
  });
  it('reversa entregue sai da rotina e entra na fila, da mais antiga para a mais nova', () => {
    expect(r.fila_antes).toBe('vazia');
    expect(r.rotina_depois).toBe('BB222222222BR');
    expect(r.fila).toBe('TD-1:nao_se_aplica:true:2,TD-3:falta:false:2');
    expect(r.fila_itens).toBe('Ana|Tênis Branco|36');
    expect(r.fila_pagina).toBe('TD-3:2');
  });
  it('o cartão da reposição e a lista leem a situação da reversa numa consulta só', () => {
    expect(r.estado_reposicao).toBe('TD-1|entregue|true|true');
    expect(r.estado_lista).toBe('TD-2:em_transito,TD-4:sem_codigo,TD-6:fora');
  });
  it('devolução entregue sem estorno mostra "falta estornar"; estorno recusado não conta', () => {
    expect(r.estorno_recusado).toBe('falta');
    expect(r.estorno_pedido).toBe('em_andamento');
    expect(r.estorno_feito).toBe('estornado');
    expect(r.vale).toBe('vale');
  });
  it('nada muda status, estoque, reposição ou estorno sozinho', () => {
    expect(r.nada_mudou).toBe('true');
  });
  it('troca finalizada sai da fila', () => {
    expect(r.fila_apos_finalizar).toBe('TD-3:falta:false:1');
  });
  it('par conferido com finalização pendente continua na fila', () => {
    expect(r.fila_conferida).toBe('TD-3:recebido_conferencia');
  });
  it('funções fechadas para quem não é da equipe; a lista da rotina só para o servidor', () => {
    expect(r.funcoes_fechadas).toBe('exchange_arrived_queue:false:true,exchange_reverse_states:false:true,reverse_tracking_due:false:false');
  });
});
