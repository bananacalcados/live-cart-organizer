// Leitura de destinatários de disparo: lista principal + arquivo de disparos antigos,
// sem duplicar, pela RPC dispatch_recipients_page (cursor created_at/id, 1000 por página).
// Só consulta o disparo pedido; nenhuma varredura do arquivo.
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

const PAGE = 1000;

// deno-lint-ignore no-explicit-any
export async function fetchDispatchRecipients(supabase: any, dispatchId: string, opts: { statuses?: string[]; max?: number } = {}): Promise<DispatchRecipientRow[]> {
  const max = opts.max ?? Infinity;
  const out: DispatchRecipientRow[] = [];
  let afterAt: string | null = null;
  let afterId: string | null = null;
  while (out.length < max) {
    const { data, error } = await supabase.rpc("dispatch_recipients_page", {
      p_dispatch_id: dispatchId, p_after_created_at: afterAt, p_after_id: afterId, p_limit: PAGE, p_statuses: opts.statuses ?? null,
    });
    if (error) throw new Error(`dispatch_recipients_page: ${error.message}`);
    const rows = (data ?? []) as DispatchRecipientRow[];
    if (rows.length === 0) break;
    out.push(...rows);
    if (rows.length < PAGE) break;
    afterAt = rows[rows.length - 1].created_at;
    afterId = rows[rows.length - 1].id;
  }
  return out;
}
