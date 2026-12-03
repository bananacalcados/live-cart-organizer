import { supabase } from '@/integrations/supabase/client';
import { normalizeBRPhone } from '@/lib/phoneUtils';

/** Vínculo @ ↔ WhatsApp: uma só fonte (instagram_customer_links + regra automática do computador, espelhado em customers_unified). */
export interface IgLinkInfo { linked: { id: string | null; name: string | null; phone: string; handle: string | null; source: 'vinculo' | 'automatico' | 'cadastro'; confirmed: boolean } | null; suggestions: { name: string | null; phone: string; source: string }[] }
export type LinkSetResult = { status: 'linked'; phone: string } | { status: 'conflict'; phone: string; other_handle: string | null } | { status: 'invalid_phone' };

/** Mesma regra do resto do sistema: DDD obrigatório, 9º dígito injetado, só BR celular/fixo com DDD. */
export function parseLinkPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  const n = normalizeBRPhone(digits);
  return /^55\d{11}$/.test(n) ? n : null;
}
export const formatLinkPhone = (p: string) => { const d = p.replace(/\D/g, '').replace(/^55/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : p; };
export const cleanHandle = (h?: string | null) => { const v = (h || '').trim().replace(/^@+/, ''); return /^[A-Za-z0-9._]{1,30}$/.test(v) ? v : null; };

export async function getIgLink(igUserId: string, handle?: string | null): Promise<IgLinkInfo> {
  const { data, error } = await supabase.rpc('chat_ig_whatsapp_link', { p_ig_user_id: igUserId, p_handle: cleanHandle(handle) || undefined });
  if (error) throw error; return (data || { linked: null, suggestions: [] }) as unknown as IgLinkInfo;
}
export async function setIgLink(igUserId: string, phone: string, handle: string | null, confirm = false): Promise<LinkSetResult> {
  const { data, error } = await supabase.rpc('chat_ig_whatsapp_link_set', { p_ig_user_id: igUserId, p_phone: phone, p_handle: cleanHandle(handle) || undefined, p_confirm: confirm });
  if (error) throw error; return data as unknown as LinkSetResult;
}
export async function clearIgLink(igUserId: string, phone?: string | null) { const { error } = await supabase.rpc('chat_ig_whatsapp_link_clear', { p_ig_user_id: igUserId, p_phone: phone || undefined }); if (error) throw error; }
export async function getWhatsappIgLink(phone: string) {
  const { data, error } = await supabase.rpc('chat_whatsapp_ig_link', { p_phone: phone });
  if (error) throw error; return (data || null) as unknown as { ig_user_id: string; handle: string | null; number_id: string | null } | null;
}

export const igLinkQueryKey = (igUserId: string) => ['ig-wa-link', igUserId] as const;
