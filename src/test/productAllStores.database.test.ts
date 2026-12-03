import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regra do dono: o cadastro vale para todas as lojas reais; saldos nunca mudam.
const program = readFileSync('src/test/productAllStores.database.sql', 'utf8')
  + readFileSync('drizzle/migrations/0377_product_registration_all_stores_triggers.sql', 'utf8')
  + readFileSync('src/test/productAllStores.cases.sql', 'utf8');
const out = Object.fromEntries(execFileSync('bash', ['src/test/runEventShippingIsolated.sh'], { input: program, encoding: 'utf8' })
  .trim().split('\n').filter((l) => l.startsWith('{')).map((l) => { const o = JSON.parse(l); return [o.t, o]; }));

describe('cadastro em todas as lojas', () => {
  it('criar variação cria 3 linhas (sem a loja de simulação) com estoque 0', () => expect(out.criar_variacao.v).toEqual({ rows: 3, stock: 0, b: ['111'] }));
  it('linha nova numa loja aparece nas outras sem mexer no saldo', () => { expect(out.ativar.v).toBe(3); expect(out.ativar.s).toBe(5); });
  it('inserir linha numa loja com variação ativa cria as outras com 0', () => { expect(out.apagadas.v).toBe(1); expect(out.reinserir.v).toBe(3); expect(out.reinserir.s).toBe(5); });
  it('trocar o código numa loja troca nas 3 e no catálogo, saldos iguais', () => {
    expect(out.mudar_barcode.v).toEqual({ rows: 6, stock: 8, b: ['999'] }); expect(out.mudar_barcode.g).toBe('999');
  });
  it('código de outra variação é bloqueado com mensagem clara', () => {
    expect(out.msgs.v).toHaveLength(2);
    for (const m of out.msgs.v) expect(m).toMatch(/^Esse código de barras já é de outro produto: /);
  });
});
