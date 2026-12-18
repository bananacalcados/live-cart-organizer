import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Expedição (18/12/2026): aviso de atenção do envio. Roda o SQL real da migração em PostgreSQL descartável.
describe('Expedição: escrever, editar e limpar o aviso do envio', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionShippingNote.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('usuário comum e quem não está logado não editam nem limpam', () => {
    expect(r.comum_recusado).toBe('Só administrador pode escrever, editar ou limpar o aviso do envio');
    expect(r.comum_texto).toBe('⚠️ ATENÇÃO (auditoria 18/12) — NÃO ENVIAR');
    expect(r.sem_login).toBe('recusado');
    expect(r.fechada).toBe('false:true');
  });
  it('admin edita, limpa e escreve; texto igual não regrava', () => {
    expect(r.igual).toBe('false:0');
    expect(r.editou).toBe('edited:⚠️ Conferir com a cliente');
    expect(r.limpou).toBe('cleared:vazio');
    expect(r.escreveu).toBe('written:3');
  });
  it('a limpeza guarda quem limpou, quando e o texto que estava', () => {
    expect(r.registro_limpeza).toBe('cleared|⚠️ Conferir com a cliente|Matthews|true|true');
  });
  it('só a observação muda: etapa, rastreio e valor ficam como estavam', () => {
    expect(r.so_observacao).toBe('true');
    expect(r.pedido_inexistente).toBe('Pedido não encontrado');
    expect(r.longo).toBe('recusado');
  });
});
