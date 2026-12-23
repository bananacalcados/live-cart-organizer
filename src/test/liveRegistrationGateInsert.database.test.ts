import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// "Liberar mesmo assim" em carrinho novo da live (23/12/2026), rodando a trava real em PostgreSQL descartável.
describe('Liberação de cadastro pendente em carrinho novo', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'liveRegistrationGateInsert.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('reproduz a falha: antes, o carrinho novo era recusado mesmo com a liberação', () => expect(r.antes).toBe('23503'));
  it('com a liberação, o carrinho novo é criado e a liberação fica ligada ao pedido', () => expect(r.depois).toBe('criado'));
  it('liberação já usada não vale para um segundo carrinho', () => expect(r.reuso).toBe('P0001'));
  it('sem liberação o carrinho continua barrado', () => expect(r.sem_liberacao).toBe('P0001'));
  it('liberação dada por outra pessoa não serve', () => expect(r.de_outra_pessoa).toBe('P0001'));
  it('qualquer conta da equipe que liberou cria o carrinho', () => expect(r.outra_conta).toBe('criado'));
  it('acrescentar item em carrinho existente continua funcionando', () => expect(r.acrescimo).toBe('ok'));
});
