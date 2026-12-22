import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Crédito da troca/devolução = valor pago pelo produto (dono, 22/12/2026), rodando o SQL real em PostgreSQL descartável.
describe('Valor pago do item devolvido', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'exchangeReturnedPaid.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('produto de R$ 359,99 comprado em promoção vale os R$ 150,00 pagos (só o item devolvido)', () => expect(r.promo).toBe('150.00'));
  it('registro que já guarda o valor pago não recebe desconto de novo', () => expect(r.ja_liquido).toBe('150'));
  it('venda sem desconto mantém o valor cheio', () => expect(r.sem_desconto).toBe('199.99'));
  it('crédito de uma troca anterior não é tratado como promoção', () => expect(r.espelho).toBe('300'));
  it('desconto da venda é rateado no item devolvido', () => expect(r.parcial).toBe('180.00'));
  it('visitante sem login não executa', () => expect(r.anon).toBe('false'));
});
