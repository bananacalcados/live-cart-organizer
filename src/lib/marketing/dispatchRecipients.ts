import { supabase } from "@/integrations/supabase/client";

/** Destinatário de disparo lido da lista principal + arquivo (sem duplicar). */
export interface DispatchRecipientRow {
  id: string;
  dispatch_id: string;
  phone: string;
  recipient_name: string | null;
  status: string | null;
  message_wamid: string | null;
  created_at: string;
  sent_at: string | null;
  last_error: string | null;
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

const PAGE = 1000;

/**
 * Lê todos os destinatários de um disparo (parte atual + parte arquivada),
 * em páginas por cursor (created_at, id). Só busca o disparo pedido.
 */
export async function fetchAllDispatchRecipients(
  dispatchId: string,
  opts: { statuses?: string[]; max?: number; client?: RpcClient } = {},
): Promise<DispatchRecipientRow[]> {
  const client = opts.client ?? (supabase as unknown as RpcClient);
  const max = opts.max ?? Infinity;
  const out: DispatchRecipientRow[] = [];
  let afterAt: string | null = null;
  let afterId: string | null = null;
  while (out.length < max) {
    const { data, error } = await client.rpc("dispatch_recipients_page", {
      p_dispatch_id: dispatchId,
      p_after_created_at: afterAt,
      p_after_id: afterId,
      p_limit: PAGE,
      p_statuses: opts.statuses ?? null,
    });
    if (error) throw new Error(error.message);
    const rows = (data as DispatchRecipientRow[] | null) ?? [];
    if (rows.length === 0) break;
    out.push(...rows);
    if (rows.length < PAGE) break;
    const last = rows[rows.length - 1];
    afterAt = last.created_at;
    afterId = last.id;
  }
  return out;
}

/** Quantos destinatários o disparo tem, somando a parte arquivada. */
export async function countDispatchRecipients(dispatchId: string, client?: RpcClient): Promise<number> {
  const c = client ?? (supabase as unknown as RpcClient);
  const { data, error } = await c.rpc("dispatch_recipients_count", { p_dispatch_id: dispatchId });
  if (error) throw new Error(error.message);
  return Number(data ?? 0);
}

export interface CustomerDispatchRow { dispatch_id: string; status: string | null; created_at: string }

/** Disparos recebidos por um telefone (últimos 8 dígitos), principal + arquivo. */
export async function fetchDispatchesBySuffix(suffix8: string, client?: RpcClient): Promise<CustomerDispatchRow[]> {
  const c = client ?? (supabase as unknown as RpcClient);
  const out: CustomerDispatchRow[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await c.rpc("dispatch_recipients_by_suffix", { p_suffix8: suffix8, p_limit: PAGE, p_offset: offset });
    if (error) throw new Error(error.message);
    const rows = (data as CustomerDispatchRow[] | null) ?? [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}
