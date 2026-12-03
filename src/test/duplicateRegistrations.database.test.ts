import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Cadastro duplicado (órfã): movimento vai para a gêmea do catálogo; saldos e baixas nunca duplicam.
const r = (f: string) => readFileSync(f, 'utf8');
const program = "CREATE DATABASE t ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0;\n\\c t\n"
  + r('src/test/duplicateRegistrations.setup.sql') + r('src/test/duplicateRegistrations.prodfns.sql')
  + r('drizzle/migrations/0378_close_duplicate_registrations.sql') + r('src/test/duplicateRegistrations.cases.sql');
const out = Object.fromEntries(execFileSync('bash', ['src/test/runEventShippingIsolated.sh'], { input: program, encoding: 'utf8' })
  .trim().split('\n').filter((l) => l.startsWith('{')).map((l) => { const o = JSON.parse(l); return [o.t, o]; }));

describe('cadastros duplicados', () => {
  it('venda na órfã baixa a gêmea, órfã fica 0, lançamento antes e com a venda', () => expect(out.venda).toMatchObject({ orf: 0, gem: 4, adj: 1, blind: 0 }));
  it('reprocessar a venda não baixa de novo', () => expect(out.reprocessa).toMatchObject({ orf: 0, gem: 4 }));
  it('cancelamento devolve na gêmea', () => expect(out.cancela).toMatchObject({ orf: 0, gem: 5 }));
  it('órfã sem gêmea funciona como antes', () => expect(out.sem_gemea.v).toBe(3));
  it('venda nova com código da órfã nasce no cadastro do catálogo e baixa uma vez', () => expect(out.nova).toMatchObject({ sku: 'B38', gem: 4, orf: 0 }));
  it('Site/Live continua indo para a Pérola', () => expect(out.site).toMatchObject({ site: 0, perola: 3 }));
  it('não cria segunda variação para a mesma cor/numeração (acento/maiúscula)', () => {
    expect(out.dup.n).toBe(1); expect(out.dup.m).toMatch(/já existem neste produto/);
  });
});
