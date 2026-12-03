import { supabase } from '@/integrations/supabase/client';
import { normalizeBRPhone } from '@/lib/phoneUtils';
import { MobileSendGate } from '@/lib/chat/mobileSendAttempt';

/**
 * Regra única da "Nova conversa" (computador e celular). Endpoints de envio intocados:
 * aqui só decidimos QUAL instância pode abrir conversa, se o número oficial exige template
 * (janela de 24h da Meta) e como interpretar a resposta do servidor sem nunca reenviar sozinho.
 */
export interface NewConvInstance { id: string; label: string; provider?: string | null; is_active?: boolean | null; is_online?: boolean | null }

/** Instâncias só de disparo: nunca abrem atendimento. Adicione aqui o id de outra que vire só disparo. */
export const DISPATCH_ONLY_INSTANCE_IDS = new Set<string>(['fb7dd381-6460-4f28-8d01-f15943edb879']); // Whats Carol
export const isDispatchOnlyInstance = (n: NewConvInstance) =>
  DISPATCH_ONLY_INSTANCE_IDS.has(n.id) || /\bcarol\b|disparo/i.test(n.label || '');

/** Ativa, de WhatsApp, não-disparo e online (Meta não informa conexão: sempre disponível). */
export function selectableNewConversationInstances<T extends NewConvInstance>(list: T[]): T[] {
  return list.filter(n => n.is_active !== false
    && !['instagram', 'messenger'].includes(n.provider || '')
    && !isDispatchOnlyInstance(n)
    && (n.provider === 'meta' || n.is_online === true));
}

export const OFFICIAL_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Número oficial: texto livre só se a cliente escreveu nas últimas 24h; senão, template aprovado. */
export function firstMessageMode(provider: string | null | undefined, lastIncomingAt: string | null | undefined, now = Date.now()): 'free' | 'template' {
  if (provider !== 'meta') return 'free';
  if (!lastIncomingAt) return 'template';
  const t = new Date(lastIncomingAt).getTime();
  return Number.isFinite(t) && now - t < OFFICIAL_WINDOW_MS ? 'free' : 'template';
}
export const isOutsideWindowError = (msg: string) => /24\s*h|janela|window|131047|re-?engagement|template/i.test(msg || '');

export type SendOutcome = { state: 'confirmed'; messageId: string | null } | { state: 'rejected'; message: string } | { state: 'uncertain' };

/** Interpreta a resposta: só "confirmed" grava como enviada. 5xx/rede/tempo = incerto (não reenviar). */
export async function interpretInvoke(result: { data: unknown; error: unknown } | null): Promise<SendOutcome> {
  if (!result) return { state: 'uncertain' };
  const { data, error } = result as { data: Record<string, any> | null; error: any };
  if (error) {
    if (error?.name !== 'FunctionsHttpError') return { state: 'uncertain' }; // rede/relay: pode ter saído
    const status: number = error?.context?.status || 0;
    let body: Record<string, any> | null = null;
    try { body = await error.context.clone().json(); } catch { body = null; }
    // Erro inesperado do servidor (pode ter enviado antes de quebrar) = incerto.
    if (!body || (status >= 500 && /internal server error/i.test(String(body.error || '')))) return { state: 'uncertain' };
    const m = body.message || body.error || body.erro || `Recusado (${status})`;
    return { state: 'rejected', message: typeof m === 'string' ? m : 'O provedor recusou o envio.' };
  }
  if (data?.error || data?.erro || data?.success === false) {
    const m = data.error ?? data.erro ?? data.message;
    return { state: 'rejected', message: typeof m === 'string' ? m : (m?.message || 'O provedor recusou o envio.') };
  }
  const messageId = data?.messageId || data?.data?.messageId || data?.data?.zaapId || data?.data?.id || data?.id || null;
  return { state: 'confirmed', messageId };
}

export async function invokeConfirmed(fn: string, body: Record<string, unknown>, timeoutMs = 30000): Promise<SendOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      supabase.functions.invoke(fn, { body }),
      new Promise<null>(res => { timer = setTimeout(() => res(null), timeoutMs); }),
    ]);
    return await interpretInvoke(r as { data: unknown; error: unknown } | null);
  } catch { return { state: 'uncertain' }; } finally { if (timer) clearTimeout(timer); }
}

/** Trava síncrona por telefone+instância (mesma da Opção A). */
export const newConversationGate = new MobileSendGate();
export const newConversationKey = (phone: string, numberId: string | null) => `${normalizeBRPhone(phone)}__${numberId || 'none'}`;

/** Tentativas incertas ficam guardadas (sessão) e bloqueiam novo envio igual até reenvio manual explícito. */
const UNCERTAIN = 'new-conv-uncertain';
export interface UncertainAttempt { key: string; summary: string; at: string }
export function readUncertain(): UncertainAttempt[] { try { return JSON.parse(sessionStorage.getItem(UNCERTAIN) || '[]'); } catch { return []; } }
function writeUncertain(list: UncertainAttempt[]) { try { sessionStorage.setItem(UNCERTAIN, JSON.stringify(list.slice(-30))); } catch { /* storage denial never blocks */ } }
export function recordUncertain(key: string, summary: string) { writeUncertain([...readUncertain().filter(a => a.key !== key), { key, summary, at: new Date().toISOString() }]); }
export function clearUncertain(key: string) { writeUncertain(readUncertain().filter(a => a.key !== key)); }
export const uncertainFor = (key: string) => readUncertain().find(a => a.key === key) || null;

export interface ContactState { whatsapp_number_id: string; phone: string; last_message_at: string | null; last_incoming_at: string | null }
export async function fetchContactState(phone: string): Promise<ContactState[]> {
  const { data, error } = await supabase.rpc('new_conversation_contact_state', { p_phone: phone });
  if (error) throw error; return (data || []) as ContactState[];
}
export const existingConversation = (states: ContactState[], numberId: string | null) => states.find(s => s.whatsapp_number_id === numberId && s.last_message_at) || null;

export interface CustomerHit { id: string; name: string | null; phone: string | null; city: string | null; state: string | null; email: string | null; cpf: string | null }
export const CUSTOMER_PAGE = 20;
/** Nome (começo, ≥3 letras) ou telefone (≥8 dígitos), paginado no servidor. */
export async function searchCustomers(term: string, offset = 0): Promise<CustomerHit[]> {
  const t = term.trim(); const digits = t.replace(/\D/g, '');
  if (digits.length < 8 && t.replace(/[^\p{L}]/gu, '').length < 3) return [];
  const { data, error } = await supabase.rpc('new_conversation_search_customers', { p_term: t, p_limit: CUSTOMER_PAGE, p_offset: offset });
  if (error) throw error; return (data || []) as CustomerHit[];
}
export const validNewConversationPhone = (raw: string) => { const n = normalizeBRPhone(raw); return n.length >= 12 ? n : null; };
