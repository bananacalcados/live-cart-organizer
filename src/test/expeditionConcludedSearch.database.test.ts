import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Busca dos Concluídos e contador "Com aviso": a SQL da migração roda em PostgreSQL descartável, nunca na produção.
describe('Expedição: busca dos Concluídos no servidor', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionConcludedSearch.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('com 900 concluídos, acha o pedido antigo fora da primeira página por produto, SKU e tamanho', () => {
    expect([r.produto_sem_acento, r.produto_sku, r.produto_tamanho]).toEqual(['true', 'true', 'true']);
  });
  it('produto junto com cliente, rastreio ou telefone', () => {
    expect([r.produto_e_cliente, r.produto_e_rastreio, r.produto_e_telefone]).toEqual(['true', 'true', 'true']);
  });
  it('respeita período, loja, teto de 200 e paginação; texto curto e curinga não trazem tudo', () => {
    expect([r.dentro_do_periodo, r.fora_do_periodo, r.todas_as_lojas]).toEqual(['1', '0', '2']);
    expect([r.teto, r.proxima_pagina, r.curto, r.curinga_literal]).toEqual(['200', '100', '0', '0']);
  });
  it('contador "Com aviso" segue a regra das abas e as leituras não ficam abertas a quem não é da equipe', () => {
    expect(r.avisos_loja).toBe('aguardando=1,conferencia=1,novo=1,preparacao=1'); expect(r.avisos_todas).toBe('5');
    expect(r.fechadas).toBe('false:true:false');
  });
});
