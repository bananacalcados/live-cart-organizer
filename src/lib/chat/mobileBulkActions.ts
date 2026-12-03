import { supabase } from '@/integrations/supabase/client';
import { setFinishedLocalMany } from '@/lib/finishedConversationsCache';

export interface BulkTarget { phone: string; whatsapp_number_id: string | null }
export interface BulkResult { phone: string; number_id: string | null; ok: boolean }
export const bulkKey = (t: { phone: string; whatsapp_number_id?: string | null; number_id?: string | null }) => `${t.phone}|${(t.whatsapp_number_id ?? t.number_id) || ''}`;
export const MAX_BULK = 100;

/** Seleção por (telefone + instância), sem duplicar e com teto do lote. */
export function toggleSelection(prev: BulkTarget[], t: BulkTarget): BulkTarget[] {
  const k = bulkKey(t);
  if (prev.some(p => bulkKey(p) === k)) return prev.filter(p => bulkKey(p) !== k);
  return prev.length >= MAX_BULK ? prev : [...prev, { phone: t.phone, whatsapp_number_id: t.whatsapp_number_id }];
}
export function summarize(results: BulkResult[]) { const ok = results.filter(r => r.ok).length; return { ok, failed: results.length - ok }; }

/** Uma chamada: marca como lidas e devolve o resultado de cada conversa. */
export async function markConversationsRead(items: BulkTarget[]): Promise<BulkResult[]> {
  const { data, error } = await supabase.rpc('mobile_conversations_mark_read', { p_items: items.slice(0, MAX_BULK).map(i => ({ phone: i.phone, number_id: i.whatsapp_number_id })) });
  if (error) throw error; return (data || []) as unknown as BulkResult[];
}

/**
 * Mesma gravação do "Finalizar selecionadas" do computador: uma linha por telefone+instância,
 * upsert em chat_finished_conversations (onConflict phone,instance_key). Volta sozinha só com
 * nova mensagem da cliente (gatilho do banco) ou quando a equipe envia/move de linha.
 * Não envia mensagens (sem convite VIP / link de avaliação).
 */
export async function finishConversations(items: BulkTarget[], reason: string, sellerId: string | null): Promise<BulkResult[]> {
  const seen = new Set<string>(); const targets = items.filter(i => i.phone && !seen.has(bulkKey(i)) && seen.add(bulkKey(i))).slice(0, MAX_BULK);
  if (!targets.length) return [];
  const finishedAt = new Date().toISOString();
  const { data, error } = await supabase.from('chat_finished_conversations').upsert(targets.map(t => ({
    phone: t.phone, whatsapp_number_id: t.whatsapp_number_id, finished_at: finishedAt, finish_reason: reason || null, seller_id: sellerId || null, sale_currency: 'BRL',
  })) as never, { onConflict: 'phone,instance_key' }).select('phone,whatsapp_number_id');
  if (error) throw error;
  const done = new Set((data || []).map((r: { phone: string; whatsapp_number_id: string | null }) => bulkKey(r)));
  const results = targets.map(t => ({ phone: t.phone, number_id: t.whatsapp_number_id, ok: done.has(bulkKey(t)) }));
  setFinishedLocalMany(results.filter(r => r.ok).map(r => ({ phone: r.phone, instanceId: r.number_id })), finishedAt);
  return results;
}

export interface ContactInstance { id: string; label: string; provider: string | null; phone: string | null; last_message_at: string | null }
export async function fetchContactInstances(storeId: string, phone: string): Promise<ContactInstance[]> {
  const { data, error } = await supabase.rpc('mobile_contact_instances', { p_store_id: storeId, p_phone: phone });
  if (error) throw error; return (data || []) as unknown as ContactInstance[];
}
