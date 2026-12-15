import { describe, expect, it } from 'vitest';
import { exchangeBadgeLabel, replacementShipmentLine, reverseTrackingLine, staleReverseCodes, type SaleExchange } from './saleExchanges';
const base: SaleExchange = { id: '1', sale_id: 's', codigo: 'TD-2026-000464', tipo: 'devolucao', status: 'aguardando_retorno', created_at: '2026-12-02T15:06:41Z', reverse_code: 'AP836255962BR', valid_until: '2026-12-09', tracking_status: null, tracking_posted_at: null, tracking_delivered_at: null, tracking_last_event: null, tracking_checked_at: null };
describe('trocas no chat', () => {
  it('devolução aberta sem postagem', () => expect(exchangeBadgeLabel(base)).toBe('Devolução aberta · aguardando postagem'));
  it('troca em trânsito', () => expect(exchangeBadgeLabel({ ...base, tipo: 'troca', tracking_status: 'em_transito' })).toBe('Troca aberta · em trânsito para a loja'));
  it('entregue sem conferência avisa', () => expect(reverseTrackingLine({ ...base, tracking_status: 'entregue', tracking_delivered_at: '2026-12-04T15:00:00Z' })).toBe('Entregue na loja em 04/12 · falta conferir'));
  it('ainda não postou', () => expect(reverseTrackingLine({ ...base, tracking_status: 'nao_postado' })).toBe('Ainda não postou'));
  it('consulta os Correios só com cache vencido e troca aberta', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    expect(staleReverseCodes([base, { ...base, id: '2', reverse_code: 'AP1', tracking_checked_at: '2026-12-03T09:50:00Z' }, { ...base, id: '3', reverse_code: 'AP2', status: 'concluida' }], now)).toEqual(['AP836255962BR']);
  });
  it('troca concluída mostra o envio do novo par', () => expect(replacementShipmentLine({ ...base, tipo: 'troca', status: 'concluida', replacement_sale_id: 'n', replacement_shipped_at: '2026-12-11T19:47:25Z' })).toBe('Novo par enviado em 11/12'));
  it('troca concluída sem despacho avisa que o novo par não saiu', () => expect(replacementShipmentLine({ ...base, tipo: 'troca', status: 'concluida', replacement_sale_id: 'n', replacement_shipped_at: null })).toBe('Novo par ainda não despachado'));
  it('devolução e troca ainda aguardando o retorno não falam de novo par', () => {
    expect(replacementShipmentLine({ ...base, status: 'concluida', replacement_sale_id: 'n', replacement_shipped_at: '2026-12-11T19:47:25Z' })).toBeNull();
    expect(replacementShipmentLine({ ...base, tipo: 'troca', replacement_sale_id: 'n' })).toBeNull();
  });
});
