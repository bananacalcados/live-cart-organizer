import { expeditionPriorityRank } from "@/lib/expeditionPriority";

type PriorityOrder = { payment_details?: { expedition_priority?: string } | null };

export const hasMaximumExpeditionPriority = (order: PriorityOrder): boolean =>
  order.payment_details?.expedition_priority === "maximum";

/** Only the expedition queue gains this override; live priorities remain unchanged. */
export const expeditionQueueRank = (order: PriorityOrder): number =>
  hasMaximumExpeditionPriority(order) ? -1 : expeditionPriorityRank(order);