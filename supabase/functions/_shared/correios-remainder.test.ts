import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { remainderPlan, remainderQuoteProblem } from "./correios-remainder.ts";

const sale = (id: string, stage: string, extra: Record<string, unknown> = {}) => ({ id, expedition_stage: stage, status: 'paid', status_cancelamento: 'ativo', expedition_deleted_at: null, ...extra });

Deno.test("sem pacote enviado: etiqueta normal, com todas as vendas do envio", () => {
  const plan = remainderPlan([sale('a', 'conferencia'), sale('b', 'conferencia')], []);
  assertEquals([plan.remainder, plan.seq, plan.sales.map((s) => s.id)], [false, 1, ['a', 'b']]);
  assertEquals(remainderQuoteProblem(plan, null), null);
});

Deno.test("restante: só as vendas que ainda têm produto, como 2º pacote", () => {
  const plan = remainderPlan([sale('a', 'concluido'), sale('b', 'aguardando'), sale('c', 'conferencia', { status: 'cancelled' })],
    [{ sale_id: 'a', seq: 1, shipped_at: '2026-12-18T15:00:00Z' }]);
  assertEquals([plan.remainder, plan.seq, plan.sales.map((s) => s.id)], [true, 2, ['b']]);
});

Deno.test("restante exige cotação feita depois do pacote anterior", () => {
  const plan = remainderPlan([sale('a', 'aguardando')], [{ sale_id: 'a', seq: 1, shipped_at: '2026-12-18T15:00:00Z' }]);
  assertEquals(remainderQuoteProblem(plan, '2026-12-18T14:59:00Z')?.includes('cotação do 2º pacote'), true);
  assertEquals(remainderQuoteProblem(plan, null)?.includes('cotação do 2º pacote'), true);
  assertEquals(remainderQuoteProblem(plan, '2026-12-19T10:00:00Z'), null);
});

Deno.test("terceiro pacote conta a partir do último enviado", () => {
  const plan = remainderPlan([sale('a', 'aguardando')], [{ sale_id: 'a', seq: 1, shipped_at: '2026-12-18T15:00:00Z' }, { sale_id: 'a', seq: 2, shipped_at: '2026-12-19T15:00:00Z' }]);
  assertEquals([plan.seq, plan.lastShippedAt], [3, '2026-12-19T15:00:00Z']);
  assertEquals(remainderQuoteProblem(plan, '2026-12-19T12:00:00Z')?.includes('3º pacote'), true);
});
