import { supabase } from "@/integrations/supabase/client";

/**
 * Observação do envio (pos_sales.shipping_notes) na Expedição.
 * Texto que começa com "⚠" é aviso de atenção: vira faixa de alerta e pede confirmação antes de qualquer avanço.
 * Pedido concluído guarda o texto como histórico, sem a faixa. A confirmação é só na tela (sem trava no servidor).
 */
export interface ShippingNote { saleId: string; label: string; text: string; alert: boolean; /** O cartão representa mais de um pedido (envio unificado): mostrar de qual pedido é a observação. */ grouped?: boolean }

type NoteOrder = { id: string; total?: number | string | null; shipping_notes?: string | null; expedition_stage?: string | null; expedition_group_id?: string | null; group_order_ids?: string[] };

export const ALERT_MARK = "⚠️";
export const isAlertText = (text?: string | null) => /^\s*⚠/.test(text || "");
/** Coloca a marca de atenção no começo do texto (sem repetir). */
export const withAlertMark = (text: string) => (isAlertText(text) || !text.trim() ? text.trim() : `${ALERT_MARK} ${text.trim()}`);

const money = (v: unknown) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const shippingNoteLabel = (o: NoteOrder) => `Pedido #${o.id.slice(0, 8).toUpperCase()} · ${money(o.total)}`;

const noteOf = (o: NoteOrder): ShippingNote | null => {
  const text = (o.shipping_notes || "").trim();
  return text ? { saleId: o.id, label: shippingNoteLabel(o), text, alert: isAlertText(text) && o.expedition_stage !== "concluido" } : null;
};

/**
 * Devolve uma função que entrega as observações de um cartão já juntando o envio unificado inteiro:
 * cada observação identificada pelo seu pedido. Monta os índices uma vez por lista, nunca por cartão.
 */
export function buildShippingNotes(all: NoteOrder[]) {
  const byId = new Map(all.map((o) => [o.id, o]));
  const byGroup = new Map<string, NoteOrder[]>();
  for (const o of all) if (o.expedition_group_id) byGroup.set(o.expedition_group_id, [...(byGroup.get(o.expedition_group_id) || []), o]);
  return (order: NoteOrder): ShippingNote[] => {
    const members = order.group_order_ids?.length
      ? order.group_order_ids.map((id) => byId.get(id) || (id === order.id ? order : null)).filter((o): o is NoteOrder => !!o)
      : order.expedition_group_id && byGroup.get(order.expedition_group_id)?.length ? byGroup.get(order.expedition_group_id)! : [order];
    const list = members.some((m) => m.id === order.id) || order.group_order_ids?.length ? members : [order, ...members];
    return list.map(noteOf).filter((n): n is ShippingNote => !!n).map((n) => (list.length > 1 ? { ...n, grouped: true } : n));
  };
}

export const alertNotes = (notes: ShippingNote[]) => notes.filter((n) => n.alert);
/** Avisos de vários pedidos, sem repetir o mesmo pedido (ações em lote). */
export function alertsOfOrders(orders: NoteOrder[], notesFor: (o: NoteOrder) => ShippingNote[]) {
  const seen = new Map<string, ShippingNote>();
  for (const o of orders) for (const n of alertNotes(notesFor(o))) seen.set(n.saleId, n);
  return [...seen.values()];
}

export const OPEN_EXPEDITION_STAGES = ["novo", "preparacao", "separacao", "aguardando", "conferencia"] as const;
/** Pedidos em aberto com aviso de atenção, por etapa (contador do filtro "Com aviso"). Uma leitura leve por carga. */
export async function loadAlertCounts(storeId: string | null): Promise<Record<string, number>> {
  let q = supabase.from("pos_sales").select("id, expedition_stage").in("expedition_stage", [...OPEN_EXPEDITION_STAGES])
    .in("sale_type", ["live", "online"]).neq("status", "cancelled").like("shipping_notes", "⚠%").limit(200);
  if (storeId) q = q.eq("store_id", storeId);
  const { data, error } = await q;
  if (error) throw error;
  const out: Record<string, number> = {};
  for (const row of data || []) { const s = row.expedition_stage || ""; out[s] = (out[s] || 0) + 1; }
  return out;
}
export const totalAlerts = (counts: Record<string, number>) => Object.values(counts).reduce((s, n) => s + n, 0);

export interface ShippingNoteEvent { sale_id: string; action: string; before: string | null; by_name: string | null; created_at: string }
const ACTION_LABEL: Record<string, string> = { cleared: "Aviso limpo", written: "Aviso escrito", edited: "Aviso editado" };
export const shippingNoteEventLabel = (e: ShippingNoteEvent) =>
  `${ACTION_LABEL[e.action] || "Aviso alterado"} por ${e.by_name || "administrador"} em ${new Date(e.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}`;

export async function loadShippingNoteEvents(saleIds: string[]): Promise<ShippingNoteEvent[]> {
  if (!saleIds.length) return [];
  const { data, error } = await supabase.from("pos_expedition_events").select("sale_id, details, created_at").in("sale_id", saleIds.slice(0, 50))
    .eq("kind", "shipping_note").order("created_at", { ascending: false }).limit(10);
  if (error) throw error;
  return (data || []).map((row) => { const d = (row.details || {}) as Record<string, string | null>; return { sale_id: row.sale_id, action: d.action || "", before: d.before || null, by_name: d.by_name || null, created_at: row.created_at }; });
}

/** Só administrador: o servidor recusa os demais e registra quem mudou, quando e o texto anterior. */
export async function saveShippingNote(saleId: string, text: string) {
  const { error } = await supabase.rpc("expedition_set_shipping_note", { p_sale_id: saleId, p_note: text });
  if (error) throw error;
}
