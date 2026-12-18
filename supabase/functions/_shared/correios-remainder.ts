// Envio em mais de um pacote: decide o que entra na etiqueta do restante.
// O pacote que já saiu nunca é cancelado nem reaproveitado; o restante pede cotação (peso e medidas) feita depois dele.

export interface RemainderSale { id: string; expedition_stage?: string | null; status?: string | null; status_cancelamento?: string | null; expedition_deleted_at?: string | null }
export interface RemainderPackage { sale_id: string; seq: number; shipped_at: string }
export interface RemainderPlan<S extends RemainderSale> {
  /** true quando já saiu algum pacote deste envio. */
  remainder: boolean;
  /** Vendas que entram na etiqueta: no restante, só as que ainda têm produto para enviar. */
  sales: S[];
  /** Número do pacote que esta etiqueta representa. */
  seq: number;
  lastShippedAt: string | null;
}

const stillOpen = (s: RemainderSale) => s.expedition_stage !== 'concluido' && s.expedition_stage !== 'cancelado'
  && s.status !== 'cancelled' && s.status_cancelamento !== 'cancelado' && !s.expedition_deleted_at;

export function remainderPlan<S extends RemainderSale>(sales: S[], packages: RemainderPackage[]): RemainderPlan<S> {
  if (!packages.length) return { remainder: false, sales, seq: 1, lastShippedAt: null };
  const seq = Math.max(...packages.map((p) => Number(p.seq) || 0)) + 1;
  const lastShippedAt = packages.map((p) => p.shipped_at).sort().pop() || null;
  return { remainder: true, sales: sales.filter(stillOpen), seq, lastShippedAt };
}

export const packageOrdinal = (seq: number) => `${seq}º pacote`;

/** Cotação do restante precisa ser nova: a do pacote anterior tinha outro peso e outras medidas. */
export function remainderQuoteProblem(plan: { remainder: boolean; seq: number; lastShippedAt: string | null }, quotedAt: string | null | undefined): string | null {
  if (!plan.remainder) return null;
  const stale = !quotedAt || (plan.lastShippedAt != null && new Date(quotedAt).getTime() <= new Date(plan.lastShippedAt).getTime());
  return stale ? `Faça a cotação do ${packageOrdinal(plan.seq)} (peso e medidas do que falta enviar) e escolha os Correios antes de gerar a etiqueta` : null;
}
