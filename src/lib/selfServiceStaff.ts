/** Must match event_phone_key / selfservicePhoneKey on the server. */
export function selfServiceDraftPhoneKey(phone?: string | null): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

type DraftAccessRow = { order_ids?: unknown; phone_key?: string | null };

/**
 * Which self-service access feeds the staff ficha. With a real order, the access
 * linked to it wins; an access of the same exact phone that is not linked to any
 * order (customer registered before staff put her phone on the order) is the
 * fallback. An access linked to another order never matches.
 */
export function selfServiceDraftMatch(row: DraftAccessRow | null | undefined, orderId: string | null, phoneKey: string | null): "order" | "phone" | null {
  if (!row) return null;
  const ids = Array.isArray(row.order_ids) ? row.order_ids.map(String) : [];
  if (orderId && ids.includes(orderId)) return "order";
  if (!phoneKey || row.phone_key !== phoneKey) return null;
  if (orderId && ids.length > 0) return null;
  return "phone";
}

/** Two small reads at most: by order, then by the exact phone without order. */
export async function loadSelfServiceDraftRow(
  client: { from: (table: string) => any }, eventId: string, orderId: string | null, phoneKey: string | null,
): Promise<{ form_draft?: Record<string, string> | null; entered_phone?: string | null } | null> {
  const base = () => client.from("live_selfservice_accesses").select("form_draft,entered_phone,order_ids,phone_key").eq("event_id", eventId);
  if (orderId) {
    const { data } = await base().contains("order_ids", [orderId]).order("updated_at", { ascending: false }).limit(1).maybeSingle();
    if (data) return data;
  }
  if (!phoneKey) return null;
  const { data: rows } = await base().eq("phone_key", phoneKey).order("updated_at", { ascending: false }).limit(5);
  return ((rows || []) as DraftAccessRow[]).find((row) => selfServiceDraftMatch(row, orderId, phoneKey)) as any || null;
}

export function mergeSelfServiceDraft<T extends Record<string, string>>(
  current: T, draft: Record<string, unknown>, keys: readonly (keyof T)[], touched: ReadonlySet<string>,
): T {
  let next = current;
  for (const key of keys) {
    if (!(key in draft) || touched.has(String(key))) continue;
    const value = String(draft[String(key)] ?? "");
    if (current[key] === value) continue;
    if (next === current) next = { ...current };
    next[key] = value as T[keyof T];
  }
  return next;
}

export function liveStaffCartLink(event: { operation_mode?: string | null; self_service_slug?: string | null } | undefined, orderId: string): string | null {
  if (event?.operation_mode !== "whatsapp_autoatendimento" || !event.self_service_slug) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) return null;
  // ?pgto=cartao: o link da equipe abre direto na tela do cartão de crédito.
  return `https://checkout.bananacalcados.com.br/pedido/${event.self_service_slug}/carrinho/${orderId.replace(/-/g, "")}?pgto=cartao`;
}