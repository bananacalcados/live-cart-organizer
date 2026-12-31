import { expeditionPriorityRank } from "@/lib/expeditionPriority";
import { expeditionExchangeRank, type ExchangeLock } from "@/lib/pos/exchangeReplacementLock";

type PriorityOrder = { payment_details?: { expedition_priority?: string } | null };

export const hasMaximumExpeditionPriority = (order: PriorityOrder): boolean =>
  order.payment_details?.expedition_priority === "maximum";

/**
 * A categoria vem antes do frete: pedidos novos, trocas recebidas e trocas aguardando.
 * Dentro de cada categoria, a prioridade máxima e o frete continuam valendo.
 */
export const expeditionQueueRank = (order: PriorityOrder, lock?: Pick<ExchangeLock, "arrived"> | null): number =>
  expeditionExchangeRank(lock) * 10 + (hasMaximumExpeditionPriority(order) ? -1 : expeditionPriorityRank(order));
