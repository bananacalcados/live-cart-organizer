import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { publicPackages, type PackageRow } from "./shipment-packages-public.ts";

const row = (seq: number, code: string, extra: Partial<PackageRow> = {}): PackageRow => ({
  sale_id: 's1', seq, tracking_code: code, shipped_at: `2026-12-${10 + seq}T15:00:00Z`, items: [{ name: `Produto ${seq}`, variant: 'Preto', size: '36', qty: 1 }], real_events: null, delivered_at: null, ...extra,
});
const toPublic = (real: unknown[]) => (real as { d: string; at: string }[]).map((e) => ({ title: e.d, at: e.at }));
const base = { currentCode: 'BB222222222BR', currentDeliveredAt: null, currentRealEvents: [{ d: 'Pedido em trânsito', at: '2026-12-13T10:00:00Z' }], toPublic, remaining: [] };

Deno.test("envio único não ganha bloco de pacotes", () => {
  assertEquals(publicPackages([row(1, 'AA111111111BR')], { ...base, currentCode: 'AA111111111BR' }), null);
});

Deno.test("dois pacotes: os dois aparecem, cada um com as próprias movimentações e sem código nem transportadora", () => {
  const out = publicPackages([
    row(1, 'AA111111111BR', { real_events: [{ d: 'Pedido entregue', at: '2026-12-14T12:00:00Z' }], delivered_at: '2026-12-14T12:00:00Z' }),
    row(2, 'BB222222222BR'),
  ], base)!;
  assertEquals(out.packages.map((p) => [p.label, p.status]), [['1º pacote', 'Entregue'], ['2º pacote', 'Pedido em trânsito']]);
  assertEquals(out.packages[0].events.map((e) => e.title), ['Pedido entregue', 'Pacote enviado']);
  assertEquals(out.packages[1].items, [{ name: 'Produto 2', detail: 'Preto · Tam 36', qty: 1 }]);
  const text = JSON.stringify(out);
  assertEquals(/AA111111111BR|BB222222222BR|correios|j&t/i.test(text), false);
});

Deno.test("um pacote enviado e produto pendente: mostra o 2º pacote aguardando produto", () => {
  const out = publicPackages([row(1, 'AA111111111BR')], { ...base, currentCode: 'AA111111111BR', remaining: [{ name: 'Bota', variant: 'Café', size: '34', qty: 1 }] })!;
  assertEquals(out.packages.length, 1);
  assertEquals(out.remaining_label, '2º pacote — aguardando produto');
  assertEquals(out.remaining, [{ name: 'Bota', detail: 'Café · Tam 34', qty: 1 }]);
});

Deno.test("envio unificado: vendas do mesmo pacote viram uma linha só, com os produtos somados", () => {
  const out = publicPackages([row(1, 'AA111111111BR'), row(2, 'BB222222222BR'), { ...row(2, 'BB222222222BR'), sale_id: 's2', items: [{ name: 'Mule', qty: 2 }] }], base)!;
  assertEquals(out.packages.length, 2);
  assertEquals(out.packages[1].items.map((i) => `${i.qty}x ${i.name}`), ['1x Produto 2', '2x Mule']);
});
