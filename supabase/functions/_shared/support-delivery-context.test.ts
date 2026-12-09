import { assertEquals } from 'jsr:@std/assert';
import { buildSupportContext } from './support-context.ts';
import { runAgent } from './support-ai.ts';

const sale = '00000000-0000-4000-8000-000000000001';
const at = new Date(Date.now() - 3600_000).toISOString();
function mockContext(text = 'Acabei de receber o tênis, ficou pequeno, quero trocar') {
  const calls: { name: string; params: any }[] = [];
  const rows: Record<string, any[]> = {
    pos_sales: [{ id: sale, customer_name: 'Ana', customer_phone: '5533999991111', created_at: at,
      status: 'completed', sales_channel: 'site', shipped_at: new Date(Date.now() - 20 * 864e5).toISOString() }],
    pos_sale_items: [{ sale_id: sale, product_name: 'Tênis', size: '36', quantity: 1 }],
    whatsapp_conversations: [{ sender_name: 'Ana' }],
  };
  const sb = {
    from(table: string) {
      const chain: any = { then: (resolve: any) => Promise.resolve({ data: rows[table] ?? [] }).then(resolve) };
      for (const method of ['select', 'eq', 'ilike', 'gte', 'lte', 'in', 'order', 'limit', 'not']) chain[method] = () => chain;
      return chain;
    },
    async rpc(name: string, params: any) {
      calls.push({ name, params });
      if (name === 'support_unified_messages') return { data: [{ from: 'cliente', text, at }] };
      if (name === 'support_delivery_eligibility') return { data: { eligible: 'eligible', reason: 'data_informada_pelo_cliente',
        delivered_at: params.p_at, delivered_source: params.p_source, deadline_at: new Date(Date.now() + 6 * 864e5).toISOString() } };
      return { data: { eligible: 'needs_human', reason: 'sem_data_de_entrega' } };
    },
  };
  return { sb, calls, rows };
}
Deno.test('fluxo real resolve relato, registra a regra e prepara troca sem chamar IA ou enviar', async () => {
  const { sb, calls } = mockContext();
  const ctx = await buildSupportContext(sb, { id: 'sugestao-ficticia', mode_at_creation: 'auto', phone: '5533999991111', whatsapp_number_id: 'A', channel: 'whatsapp' }, { shareLastEvent: false, allowReceiptSend: true });
  const out = await runAgent({ apiKey: 'ficticia', baseURL: 'http://127.0.0.1:1', timeoutMs: 10 }, 'ficticio', '', 'Ana',
    { categoria: 'troca', confianca: 1, justificativa: 'tamanho', motivo_tamanho: true, facts: {} }, ctx.conv,
    { ...ctx.deps, offersAlreadyMade: 0, maxOffers: 1 }, () => {}, () => { throw new Error('não deveria chamar IA'); });
  assertEquals(out.link?.tipo, 'troca');
  assertEquals((out.actions.find((a) => a.acao === 'checar_elegibilidade')?.resultado as any)?.regra_entrega, 'entrega_informada_pela_cliente');
  assertEquals(calls.find((c) => c.name === 'support_delivery_eligibility')?.params.p_persist, true);
});
Deno.test('sombra e simulação não persistem o recebimento informado', async () => {
  for (const [mode, allowed] of [['shadow', true], ['auto', false]] as const) {
    const { sb, calls } = mockContext();
    const ctx = await buildSupportContext(sb, { mode_at_creation: mode, phone: '5533999991111', whatsapp_number_id: 'A', channel: 'whatsapp' }, { shareLastEvent: false, allowReceiptSend: allowed });
    const result = await ctx.deps.checkEligibility('P1', 'troca');
    assertEquals(result.elegivel, 'eligible');
    assertEquals(calls.find((c) => c.name === 'support_delivery_eligibility')?.params.p_persist, false);
  }
});
Deno.test('pedido enviado sem confirmação de recebimento permanece sem evidência', async () => {
  const { sb, calls } = mockContext('Ainda não recebi');
  const ctx = await buildSupportContext(sb, { phone: '5533999991111', whatsapp_number_id: 'A', channel: 'whatsapp' }, { shareLastEvent: false });
  assertEquals((await ctx.deps.checkEligibility('P1', 'troca')).motivo, 'sem_data_de_entrega');
  assertEquals(calls.filter((c) => c.name === 'support_delivery_eligibility').length, 0);
});
Deno.test('relato genérico não libera pedidos de pacotes diferentes pelo fallback antigo', async () => {
  const { sb, calls, rows } = mockContext();
  rows.pos_sales.push({ ...rows.pos_sales[0], id: '00000000-0000-4000-8000-000000000002' });
  const ctx = await buildSupportContext(sb, { phone: '5533999991111', whatsapp_number_id: 'A', channel: 'whatsapp' }, { shareLastEvent: false });
  const out = await runAgent({ apiKey: 'ficticia', baseURL: 'http://127.0.0.1:1', timeoutMs: 10 }, 'ficticio', '', 'Ana',
    { categoria: 'troca', confianca: 1, justificativa: 'tamanho', motivo_tamanho: true, facts: {} }, ctx.conv,
    { ...ctx.deps, orders: ctx.deps.orders.slice(0, 1), offersAlreadyMade: 0, maxOffers: 1 }, () => {});
  assertEquals(out.link, null);
  assertEquals(out.handoff?.motivo, 'sem_data_de_entrega');
  assertEquals(calls.filter((c) => c.name === 'support_delivery_eligibility').length, 0);
});
