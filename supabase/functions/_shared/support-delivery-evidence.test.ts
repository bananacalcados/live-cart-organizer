import { assertEquals } from 'jsr:@std/assert';
import { supportDeliveryEvidence } from './support-delivery-evidence.ts';
const now = Date.parse('2026-12-09T00:55:00Z');
const conv = [{ from: 'cliente' as const, text: 'acabei de receber', at: '2026-12-08T20:00:00Z' }];
Deno.test('evento de entrega prevalece sobre declaração e insucesso não entrega', () => {
  const sim = { real_events: [{ at: '2026-12-07T12:00:00Z', description: 'Objeto entregue ao destinatário', type: 'BDE', status: '01' }] };
  assertEquals(supportDeliveryEvidence(sim, conv, '2026-12-01T10:00:00Z', now), { at: '2026-12-07T12:00:00Z', source: 'carrier', messageAt: null });
  assertEquals(supportDeliveryEvidence({ real_events: [{ at: '2026-12-07T12:00:00Z', description: 'Objeto não entregue', type: 'BDE', status: '20' }] }, [], '2026-12-01T10:00:00Z', now), null);
});
Deno.test('relato da cliente usa instante exato e não pode ser aplicado a pedidos ambíguos', () => {
  assertEquals(supportDeliveryEvidence({}, conv, '2026-12-01T10:00:00Z', now), { at: '2026-12-08T20:00:00Z', source: 'customer_informed', messageAt: '2026-12-08T20:00:00Z' });
  assertEquals(supportDeliveryEvidence({}, conv, '2026-12-01T10:00:00Z', now, false), null);
});