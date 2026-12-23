import { supabase } from "@/integrations/supabase/client";
import { normalizeBRPhone } from "@/lib/phoneUtils";

/** Outros números guardados no @ da live (customers.other_phones). */
export interface LiveOtherPhone { phone: string; source?: string | null; at?: string | null }

const digits = (value?: string | null) => String(value || "").replace(/\D/g, "");

export function liveOtherPhones(raw: unknown): LiveOtherPhone[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => ({ phone: digits((item as any)?.phone), source: (item as any)?.source ?? null, at: (item as any)?.at ?? null }))
    .filter((item) => item.phone.length >= 10);
}

export function liveOtherPhoneLabel(source?: string | null): string {
  if (source === "cadastro") return "digitado no cadastro";
  if (source === "anterior") return "número anterior da conversa";
  if (source === "ficha") return "está na ficha do pedido";
  return "outro número";
}

/**
 * Lista exibida na ficha: os números guardados e, quando diferente, o que está
 * na ficha do pedido — nunca repetindo o número da conversa.
 */
export function liveOtherPhoneList(principal: string | null | undefined, saved: LiveOtherPhone[], fichaPhone?: string | null): LiveOtherPhone[] {
  const key = (value?: string | null) => { const d = digits(value); return d.length >= 10 ? normalizeBRPhone(d) : ""; };
  const seen = new Set<string>([key(principal)]);
  const out: LiveOtherPhone[] = [];
  for (const item of saved) {
    const k = key(item.phone);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  const ficha = digits(fichaPhone);
  if (ficha.length >= 10 && !seen.has(key(ficha))) out.push({ phone: normalizeBRPhone(ficha), source: "ficha" });
  return out;
}

export interface LivePhoneSetResult { phone: string; previous: string | null; other_phones: LiveOtherPhone[]; shared_with: string[] }

/** Troca o número da conversa do @; o anterior fica guardado. Regra no servidor (live_customer_phone_set). */
export async function setLiveCustomerPhone(customerId: string, phone: string, orderId?: string | null): Promise<LivePhoneSetResult> {
  const normalized = normalizeBRPhone(phone);
  const { data, error } = await (supabase as any).rpc("live_customer_phone_set", { p_customer_id: customerId, p_phone: normalized, p_order_id: orderId || null });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(data?.reason === "telefone_invalido" ? "Número incompleto — informe DDD + número." : "Não foi possível trocar o número.");
  return { phone: String(data.phone), previous: data.previous || null, other_phones: liveOtherPhones(data.other_phones), shared_with: Array.isArray(data.shared_with) ? data.shared_with.map(String) : [] };
}

export async function removeLiveCustomerPhone(customerId: string, phone: string): Promise<LiveOtherPhone[]> {
  const { data, error } = await (supabase as any).rpc("live_customer_phone_remove", { p_customer_id: customerId, p_phone: phone });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error("Não foi possível excluir o número.");
  return liveOtherPhones(data.other_phones);
}

/** (11) 94246-4979 */
export function formatLivePhone(value?: string | null): string {
  let d = digits(value);
  if (d.startsWith("55") && d.length > 11) d = d.slice(2);
  if (d.length < 10) return d;
  const rest = d.slice(2, 11);
  const split = rest.length > 8 ? 5 : 4;
  return `(${d.slice(0, 2)}) ${rest.slice(0, split)}-${rest.slice(split)}`;
}
