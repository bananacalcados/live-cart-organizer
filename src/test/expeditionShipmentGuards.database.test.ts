import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';

// Expedição (18/12/2026): envio só conclui inteiro, etapa por venda, rastreio único, venda em dobro e cancelada fora da lista.
// Roda o SQL real da migração em PostgreSQL descartável.
describe('Expedição: pedidos despachados não ficam abertos', () => {
  let r: Record<string, string> = {};
  beforeAll(() => {
    const out = execFileSync('bash', ['src/test/runLiveShownReappear.sh', 'expeditionShipmentGuards.database.sql'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    const line = out.split('\n').find((l) => l.trim().startsWith('RESULT_JSON:'));
    if (!line) throw new Error('simulação SQL sem resultado');
    r = JSON.parse(line.trim().slice('RESULT_JSON:'.length));
  }, 120_000);
  it('grupo de 2 vendas concluído bipando só uma é recusado e nada muda', () => {
    expect(r.grupo_so_uma).toBe('bloqueado: Este envio tem mais pedidos da mesma cliente: confira todos antes de concluir');
    expect(r.grupo_so_uma_estado).toBe('conferencia|sem rastreio|aberta / conferencia|sem rastreio|aberta');
  });
  it('grupo completo conclui as duas com o mesmo rastreio', () => {
    expect(r.grupo_completo).toBe('passou');
    expect(r.grupo_completo_estado).toBe('concluido|AA111111111BR|finalizada / concluido|AA111111111BR|finalizada');
  });
  it('envio parcial só com confirmação: o que saiu conclui, o restante fica sem rastreio', () => {
    expect(r.parcial_sem_confirmar).toContain('Enviar parcial');
    expect(r.parcial_confirmado).toBe('passou');
    expect(r.parcial_estado).toBe('concluido|BB222222222BR|finalizada / aguardando|sem rastreio|aberta');
  });
  it('restante de envio parcial exige etiqueta nova', () => {
    expect(r.parcial_mesma_venda_estado).toBe('aguardando|DD444444444BR|aberta|1');
    expect(r.restante_mesma_etiqueta).toContain('precisa de etiqueta nova');
    expect(r.restante_etiqueta_nova).toBe('passou');
    expect(r.restante_estado).toBe('concluido|DD555555555BR|finalizada');
    // Parcial entre pedidos do mesmo grupo: o que ficou não reaproveita o código do que saiu.
    expect(r.grupo_restante_mesma_etiqueta).toContain('precisa de etiqueta nova');
    expect(r.grupo_restante_etiqueta_nova).toBe('passou');
    expect(r.grupo_restante_estado).toBe('concluido|BB999999999BR|finalizada|1');
  });
  it('produto fora da conferência e fora do aguardando impede concluir', () => {
    expect(r.item_fora_da_conferencia).toContain('fora da conferência');
    expect(r.item_fora_estado).toBe('conferencia|sem rastreio|aberta|0');
  });
  it('cada venda fica com a própria etapa', () => {
    expect(r.nao_arrasta_concluida).toBe('separacao / conferencia');
  });
  it('rastreio repetido em outra cliente é recusado com o nome dela; no mesmo grupo é aceito', () => {
    expect(r.rastreio_repetido).toContain('já está no pedido');
    expect(r.rastreio_repetido).toContain('de Ana');
    expect(r.rastreio_repetido_manual).toContain('de Ana');
    expect(r.rastreio_novo).toBe('passou');
    expect(r.rastreio_regravado_igual).toBe('passou');
    expect(r.codigo_de_cancelada_livre).toBe('passou');
  });
  it('reabrir envio concluído zera os concluídos e registra quem e quando', () => {
    expect(r.reabrir).toBe('conferencia|EE666666666BR|aberta|1/0|1:true');
  });
  it('criação dupla em poucos segundos gera uma venda só', () => {
    expect(r.venda_em_dobro).toContain('acabou de ser criada');
    expect(r.venda_outro_valor).toBe('passou');
    expect(r.venda_de_pedido_da_live).toBe('passou');
    expect(r.vendas_total).toBe('4');
    expect(r.chave_repetida).toContain('uq_pos_sales_creation_key');
  });
  it('cancelada sai da Expedição; com item já enviado fica para conferência; reativada volta', () => {
    expect(r.cancelada_sai).toBe('cancelado|NN777777777BR|aberta');
    expect(r.cancelada_pelo_outro_campo_sai).toBe('cancelado');
    expect(r.cancelada_com_concluido_fica).toBe('conferencia');
    expect(r.reativada_volta).toBe('novo');
  });
  it('funções auxiliares fechadas para visitante', () => {
    expect(r.funcoes_fechadas).toBe('_expedition_log_event:false,_expedition_open_group_siblings:false');
  });
});
