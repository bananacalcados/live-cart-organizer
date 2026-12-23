import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Telefone digitado errado no cadastro da live (23/12/2026), rodando as funções reais em PostgreSQL descartável.
describe('Telefones da cliente da live', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'liveCustomerPhones.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  const order = '00000000-0000-0000-0000-000000000001';
  it('reproduz a falha: código enviado de outro número soltava o pedido', () => expect(r.antes).toBe('0'));
  it('mesmo final informado na live: o pedido continua com a cliente', () => expect(r.depois).toBe(order));
  it('número com outro final não leva o pedido', () => expect(r.final_diferente).toBe('0'));
  it('sem vínculo pelo final da live, nada muda', () => expect(r.sem_vinculo_pelo_final).toBe('0'));
  it('pedido já confirmado por outra pessoa não é tomado', () => expect(r.ja_confirmado_por_outra).toBe('0'));
  it('confirmar pelo mesmo número digitado segue igual', () => expect(r.mesmo_numero).toBe(order));
  it('a conversa passa ao número que enviou o código', () => expect(r.confirmacao_numero).toBe('5511942464979'));
  it('o número digitado errado fica guardado, não some', () => expect(r.confirmacao_guardou).toBe('5511945464979:cadastro'));
  it('só a equipe da live troca o número', () => {
    expect(r.sem_login).toBe('42501');
    expect(r.fora_da_equipe).toBe('42501');
    expect(r.anon_executa).toBe('false');
  });
  it('número incompleto é recusado', () => expect(r.invalido).toBe('telefone_invalido'));
  it('trocar o número guarda o anterior', () => expect(r.troca).toBe('5511977776666|5511988887777:anterior'));
  it('voltar ao anterior troca os dois de lugar sem duplicar', () => expect(r.destroca).toBe('5511988887777|1|5511977776666'));
  it('excluir tira o outro número e mantém o da conversa', () => expect(r.excluiu).toBe('vazio|5511988887777'));
  it('avisa quando o número já está em outro @ e leva a ficha do pedido junto', () => {
    expect(r.aviso_outro_arroba).toBe('@terceira');
    expect(r.ficha_do_pedido).toBe('5511988887777');
  });
});
