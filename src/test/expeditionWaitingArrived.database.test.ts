import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

describe('Aguardando: "Chegou" transacional', () => {
  let r: Record<string, string>;
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionWaitingArrived.database.sql'], { encoding: 'utf8', timeout: 120000 });
    r = JSON.parse(out.split('\n').map((l) => l.trim()).find((l) => l.startsWith('RESULT_JSON:'))!.slice(12));
  }, 120000);
  it('a falta guarda desde quando e quem informou, e limpa quando o par sai de Aguardando', () => expect([r.carimbo, r.carimbo_limpo]).toEqual(['true:Kewinny', 'true']));
  it('chegaram 2 de 3: o pedido da frente recebe os dois e o outro continua aguardando', () => expect(r.chegaram_dois).toBe('2:1:2/0:0/1'));
  it('pedido completo vai para a Conferência sem a tag de falta; o outro fica em Aguardando', () => expect(r.etapas).toBe('conferencia/false:aguardando'));
  it('repetir a mesma tentativa não move de novo', () => expect(r.retry).toBe('true:1'));
  it('informar mais do que falta só move o que falta; sem nada a mover não inventa par', () => expect([r.acima_do_que_falta, r.nada_a_mover]).toEqual(['1:1/0', 'nothing']));
  it('não substitui a leitura obrigatória da caixa na Conferência', () => expect([r.nao_valida_conferencia, r.sem_caixa_nao_conclui]).toEqual(['0', 'bloqueado']));
  it('venda com outro par ainda não separado continua na Separação', () => expect(r.mantem_separacao).toBe('separacao:1'));
  it('venda cancelada não recebe par; quantidade zero e produto desconhecido são recusados', () => expect([r.cancelada, r.quantidade_zero, r.item_desconhecido]).toEqual(['nothing', 'recusado', 'recusado']));
  it('recusa sem login e não concede execução anônima', () => expect([r.sem_login, r.anon]).toEqual(['recusado', 'false']));
});
