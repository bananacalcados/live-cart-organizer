import { classifyDeliveryEvent } from './delivery-event.ts';
import { customerReceiptFromConversation } from './support-received-date.ts';
import type { ConvMessage } from './support-ai.ts';

export type SupportDeliveryEvidence = { at: string; source: 'carrier' | 'customer_informed'; messageAt: string | null };

/** Somente evidência do pedido selecionado; não escreve no rastreio nem inventa entrega. */
export function supportDeliveryEvidence(sim: any, conv: ConvMessage[], shippedAt: string | null, now: number,
  allowCustomerDeclaration = true, allowItemPossession = false): SupportDeliveryEvidence | null {
  const events: any[] = Array.isArray(sim?.real_events) ? sim.real_events : [];
  const delivered = events.filter((e) => classifyDeliveryEvent(e, sim?.real_carrier) === 'delivered'
    && Number.isFinite(Date.parse(e.at)) && Date.parse(e.at) <= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  if (delivered) return { at: delivered.at, source: 'carrier', messageAt: null };
  if (!allowCustomerDeclaration) return null;
  const receipt = customerReceiptFromConversation(conv, shippedAt, now, { allowItemPossession });
  if (!receipt.date || !receipt.messageAt) return null;
  const dayOfMessage = new Date(Date.parse(receipt.messageAt) - 3 * 3600_000).toISOString().slice(0, 10);
  return { at: receipt.date === dayOfMessage ? receipt.messageAt : `${receipt.date}T00:00:00-03:00`,
    source: 'customer_informed', messageAt: receipt.messageAt };
}