import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

// Notas da SEFAZ: a mesma SQL aplicada na migração roda em PostgreSQL descartável, nunca na produção.
describe('Notas da SEFAZ: trava pela chave, lista e acesso', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'nfeReceived.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('a SQL provada é a mesma da migração aplicada', () => {
    expect(readFileSync('src/test/nfeReceived.migration.sql', 'utf8')).toBe(readFileSync('drizzle/migrations/0478_nfe_received_sefaz_tab.sql', 'utf8'));
  });
  it('padrão abre em não lançadas, mais recentes primeiro, com selo só na primeira nota do fornecedor', () => {
    expect(r.padrao).toBe('11:false,31:false,30:true');
    expect(r.padrao_total).toBe('3');
  });
  it('filtros: lançadas, canceladas, período, empresa e página', () => {
    expect(r.lancadas).toBe('20,10'); expect(r.canceladas).toBe('40'); expect(r.periodo).toBe('11');
    expect(r.empresa_b).toBe('0'); expect(r.pagina).toBe('31,30/6'); expect(r.empresas).toBe('Loja A=6,Loja B=0');
  });
  it('busca por fornecedor, número e chave; coringa não vira busca aberta', () => {
    expect(r.busca_nome).toBe('11,10'); expect(r.busca_numero).toBe('31'); expect(r.busca_chave).toBe('30'); expect(r.busca_coringa).toBe('nada');
  });
  it('trava nos dois sentidos: lançar marca quem/quando, importar à mão marca a nota da SEFAZ, a mesma chave não lança de novo', () => {
    expect(r.lancou).toBe('lancado|00000000-0000-0000-0000-00000000000b|true');
    expect(r.lancou_lista).toBe('lancado|Estoquista|draft');
    expect(r.manual).toBe('lancado'); expect(r.antiga).toBe('lancado|00000000-0000-0000-0000-00000000000a');
    expect(r.duplicada).toBe('barrada');
  });
  it('apagar o rascunho devolve a nota para não lançada e fica no histórico', () => {
    expect(r.desfez).toBe('nao_lancado|-'); expect(r.eventos_30).toBe('estoque_desfeito,estoque_lancado'); expect(r.historico).toBe('estoque_lancado:Estoquista');
  });
  it('nota cancelada pelo emitente não entra no estoque', () => { expect(r.cancelada_lanca).toContain('cancelada pelo emitente'); });
  it('acesso: só Estoque/gestão/admin; sem login e visitante não leem', () => {
    expect([r.sem_modulo, r.sem_modulo_hist, r.sem_login]).toEqual(['negado', 'negado', 'negado']);
    expect(r.anon_exec).toBe('false'); expect(r.auth_exec).toBe('true');
    expect(r.admin_flag).toBe('false'); expect(r.admin_flag_admin).toBe('true');
  });
});
