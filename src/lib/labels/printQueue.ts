import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { SheetId } from "./a4Sheet";

export interface QueueItem {
  id: string; seq: number; variant_id: string | null; variant_code: string; product_name: string;
  variant_label: string; price: number | null; qty: number; batch_id: string | null; created_by_name: string | null;
}
export interface QueueJob {
  id: string; total_labels: number; start_pos: number; end_pos: number; next_pos: number;
  created_by_name: string | null; created_at: string;
}
export interface QueueLabel { name: string; code: string; variant: string; price: number | null }

/** Quanto a fila ocupa da folha atual, contando as posições já usadas antes do início. */
export function queueFill(pending: number, startPos: number, perSheet: number) {
  const occupied = Math.max(0, startPos - 1) + pending;
  const fullSheets = Math.floor(occupied / perSheet);
  const rest = occupied % perSheet;
  return { occupied, fullSheets, inSheet: pending > 0 && rest === 0 ? perSheet : rest, complete: pending > 0 && fullSheets > 0 };
}

/** Quantas etiquetas imprimir agora e onde a próxima começa. */
export function planQueuePrint(pending: number, startPos: number, perSheet: number, onlyFull: boolean) {
  const start = Math.min(perSheet, Math.max(1, startPos));
  const offset = start - 1;
  const { fullSheets } = queueFill(pending, start, perSheet);
  const count = onlyFull ? Math.max(0, Math.min(pending, fullSheets * perSheet - offset)) : pending;
  const sheets = count > 0 ? Math.ceil((offset + count) / perSheet) : 0;
  const nextPos = ((offset + count) % perSheet) + 1;
  return { count, sheets, nextPos, remaining: pending - count };
}

/** Distribui `count` etiquetas pelos itens, na ordem da fila (o último pode ser dividido). */
export function allocateQueue(items: Pick<QueueItem, "id" | "qty">[], count: number) {
  const out: { id: string; qty: number }[] = [];
  let left = count;
  for (const it of items) {
    if (left <= 0) break;
    const q = Math.min(it.qty, left);
    out.push({ id: it.id, qty: q });
    left -= q;
  }
  return out;
}

export function expandQueue(items: QueueItem[], allocations: { id: string; qty: number }[]): QueueLabel[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: QueueLabel[] = [];
  for (const a of allocations) {
    const i = byId.get(a.id);
    if (!i) continue;
    for (let n = 0; n < a.qty; n++) out.push({ name: i.product_name, code: i.variant_code, variant: i.variant_label, price: i.price });
  }
  return out;
}

export async function loadQueue(storeId: string, format: SheetId) {
  const [items, job] = await Promise.all([
    supabase.from("stock_label_print_queue")
      .select("id, seq, variant_id, variant_code, product_name, variant_label, price, qty, batch_id, created_by_name")
      .eq("store_id", storeId).eq("sheet_format", format).is("printed_at", null).order("seq").limit(500),
    supabase.from("stock_label_print_jobs").select("next_pos")
      .eq("store_id", storeId).eq("sheet_format", format).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (items.error) throw items.error;
  if (job.error) throw job.error;
  return { items: (items.data || []) as QueueItem[], nextPos: (job.data as any)?.next_pos ?? 1 };
}

export async function loadQueueJobs(storeId: string, format: SheetId) {
  const { data, error } = await supabase.from("stock_label_print_jobs")
    .select("id, total_labels, start_pos, end_pos, next_pos, created_by_name, created_at")
    .eq("store_id", storeId).eq("sheet_format", format).order("created_at", { ascending: false }).limit(20);
  if (error) throw error;
  return (data || []) as QueueJob[];
}

export async function loadJobLabels(jobId: string): Promise<QueueLabel[]> {
  const { data, error } = await supabase.from("stock_label_print_queue")
    .select("id, seq, variant_code, product_name, variant_label, price, qty").eq("print_job_id", jobId).order("seq").limit(500);
  if (error) throw error;
  const rows = (data || []) as QueueItem[];
  return expandQueue(rows, rows.map((r) => ({ id: r.id, qty: r.qty })));
}

export async function addToLabelQueue(args: {
  storeId: string; format: SheetId; batchId: string | null; userName?: string;
  items: { variant_id: string; code: string; name: string; variant: string; price: number | null; qty: number }[];
}) {
  const { data, error } = await supabase.rpc("label_queue_add", {
    p_store_id: args.storeId, p_sheet_format: args.format, p_batch_id: args.batchId as string,
    p_items: args.items as unknown as Json, p_user_name: args.userName,
  });
  if (error) throw error;
  return data as number;
}

export async function removeQueueItem(id: string) {
  const { error } = await supabase.rpc("label_queue_remove", { p_item_id: id });
  if (error) throw error;
}

export async function markQueuePrinted(storeId: string, format: SheetId, startPos: number, allocations: { id: string; qty: number }[], userName?: string) {
  const { data, error } = await supabase.rpc("label_queue_mark_printed", {
    p_store_id: storeId, p_sheet_format: format, p_start_pos: startPos,
    p_allocations: allocations as unknown as Json, p_user_name: userName,
  });
  if (error) throw error;
  return data as { job_id: string; total: number; next_pos: number };
}

/** Status de impressão por lote: "queued", data ISO de impressão, ou ausente (impresso na hora). */
export async function loadBatchQueueStatus(batchIds: string[]) {
  const out: Record<string, string> = {};
  if (!batchIds.length) return out;
  const { data, error } = await supabase.from("stock_label_print_queue")
    .select("batch_id, printed_at").in("batch_id", batchIds).limit(1000);
  if (error) throw error;
  for (const r of (data || []) as { batch_id: string; printed_at: string | null }[]) {
    if (!r.printed_at) out[r.batch_id] = "queued";
    else if (out[r.batch_id] !== "queued" && (!out[r.batch_id] || r.printed_at > out[r.batch_id])) out[r.batch_id] = r.printed_at;
  }
  return out;
}
