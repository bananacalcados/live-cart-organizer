import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Foto da cor nos produtos do ERP: SQL real em PostgreSQL descartável, nunca na produção.
describe('Foto do item ERP pela cor da variante', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'erpPhotoColorKey.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('cor com foto usa a foto da cor de menor posição, não a capa', () => expect(r.com_foto).toBe('bm0'));
  it('cor sem foto cai na capa Geral', () => expect(r.sem_foto).toBe('capa'));
  it('acentos, espaços e maiúsculas são normalizados', () => expect(r.acento).toBe('cafe'));
  it('"Branco/Marinho" vira "branco-marinho"', () => expect(r.slug).toBe('branco-marinho'));
});
