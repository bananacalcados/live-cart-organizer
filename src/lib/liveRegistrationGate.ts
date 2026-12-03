import { supabase } from "@/integrations/supabase/client";
import type { DbOrderProduct } from "@/types/database";

const db = supabase as any;

export interface LiveRegistrationPendingOrder {
  order_id: string;
  event_name: string;
  created_at: string;
  stage: string;
  reason: string;
}

export interface LiveRegistrationGate {
  blocked: boolean;
  past_count: number;
  current_incomplete: boolean;
  pending_orders: LiveRegistrationPendingOrder[];
  reusable_registration?: { available: boolean; conflict?: boolean; order_id?: string | null };
}

export class LiveRegistrationGateError extends Error {
  readonly code = "LIVE_REGISTRATION_PENDING";

  constructor(
    readonly gate: LiveRegistrationGate,
    readonly customerId: string,
    readonly orderId: string | null,
  ) {
    super("Cadastro incompleto em pedido anterior");
    this.name = "LiveRegistrationGateError";
  }
}

/** Uma checagem por confirmação. A exceção é gravada no servidor e consumida pela gravação seguinte. */
export async function assertLiveRegistrationGate(
  eventId: string,
  customerId: string,
  orderId: string | null,
  allowOverride = false,
): Promise<void> {
  if (allowOverride) {
    const { error } = await db.rpc("live_registration_gate_override", {
      p_event_id: eventId,
      p_customer_id: customerId,
      p_order_id: orderId,
      p_reason: "Cliente concluindo o cadastro durante a live",
    });
    if (error) throw error;
    return;
  }

  const { data, error } = await db.rpc("live_registration_gate", {
    p_event_id: eventId,
    p_customer_id: customerId,
    p_order_id: orderId,
  });
  if (error) throw error;
  const gate = data as LiveRegistrationGate;
  if (gate?.blocked) {
    const { data: reusable } = await db.rpc("live_registration_reuse_status", {
      p_event_id: eventId, p_customer_id: customerId, p_order_id: orderId,
    });
    throw new LiveRegistrationGateError({ ...gate, reusable_registration: reusable || { available: false } }, customerId, orderId);
  }
}

export async function reuseLiveRegistration(orderId: string): Promise<void> {
  const { data, error } = await db.rpc("live_registration_reuse_for_order", { p_order_id: orderId });
  if (error) throw error;
  if (!data?.ok) throw new Error("Confira com a cliente: não foi possível usar o cadastro.");
}

export const productQuantity = (products: DbOrderProduct[] | null | undefined) =>
  (products || []).reduce((total, product) => {
    const quantity = Number(product?.quantity ?? 1);
    return total + (Number.isFinite(quantity) && quantity >= 0 ? quantity : 1);
  }, 0);

/** Somente acréscimo é bloqueado; remover, trocar dados e concluir cadastro continuam livres. */
export function hasProductQuantityIncrease(
  before: DbOrderProduct[] | null | undefined,
  after: DbOrderProduct[] | null | undefined,
): boolean {
  return productQuantity(after) > productQuantity(before);
}
