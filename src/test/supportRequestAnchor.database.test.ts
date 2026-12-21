import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Prazo de troca/devolução pela data do primeiro pedido da cliente: a migração roda sobre a cópia das funções de produção em PostgreSQL descartável.
describe('Suporte: prazo pela data do primeiro pedido da cliente', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'supportRequestAnchor.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);

  it('caso Klautau: pediu no dia da entrega, resposta no 8º dia → dentro do prazo (troca e devolução)', () => {
    expect(r.klautau_sem_data_do_pedido).toBe('paid_shipping|troca_frete_cliente|-');
    expect(r.klautau_com_data_do_pedido).toBe('eligible|dentro_do_prazo|customer_request');
    expect(r.klautau_devolucao).toBe('eligible|dentro_do_prazo|customer_request');
  });
  it('simulação não grava; envio real grava e a Central passa a enxergar dentro do prazo', () => {
    expect(r.simulacao_nao_grava).toBe('paid_shipping|troca_frete_cliente|-');
    expect([r.central_enxerga, r.central_devolucao_enxerga]).toEqual(['eligible|dentro_do_prazo|customer_request', 'eligible|dentro_do_prazo|customer_request']);
    expect([r.data_gravada, r.primeira_data_fica]).toEqual(['true', 'true']);
  });
  it('primeiro pedido no 9º dia: troca com frete de R$ 30 mesmo respondendo depois; devolução encerrada', () => {
    expect([r.dia9_resposta_dia12, r.dia9_resposta_dia20]).toEqual(['paid_shipping|troca_frete_cliente|customer_request', 'paid_shipping|troca_frete_cliente|customer_request']);
    expect(r.dia9_taxa).toBe('30'); expect(r.dia9_devolucao).toContain('needs_human|fora_do_prazo|');
  });
  it('o que não muda: sem pedido anterior, pedido após o 14º dia, antes da entrega, há mais de 30 dias, defeito e prazo normal', () => {
    expect(r.dia20_sem_pedido_anterior).toBe('needs_human|fora_do_prazo_14d|-'); expect(r.pedido_dia15).toContain('needs_human|fora_do_prazo_14d|');
    expect(r.pedido_antes_da_entrega).toBe('paid_shipping|troca_frete_cliente|-'); expect(r.pedido_ha_mais_de_30_dias).toBe('needs_human|fora_do_prazo_14d|-');
    expect(r.defeito_dia30).toBe('needs_human|defeito_aguardando_aprovacao|-'); expect(r.dia3_normal).toBe('eligible|dentro_do_prazo|-');
    expect(r.data_futura).toBe('pedido_da_cliente_invalido');
  });
  it('mensagens da cliente vêm de todas as instâncias do telefone, só recebidas e depois da entrega', () => {
    expect(r.janela_mensagens).toBe('ficou apertado, quero trocar / Nike Air Force 41 / mensagem arquivada');
  });
  it('só o servidor chama; envio agrupado usa a mesma regra', () => {
    expect(r.grants).toBe('f|f|f|f|t'); expect([r.janela_sem_servico, r.prazo_sem_servico]).toEqual(['forbidden', 'forbidden']);
    expect(r.agrupado_usa_a_regra).toBe('_central_group_context=true,central_submit_group_atomic=true');
  });
});
