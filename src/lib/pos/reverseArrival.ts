import { supabase } from "@/integrations/supabase/client";

/**
 * Situação da reversa (cliente → loja) de uma troca/devolução, em palavras simples para a equipe.
 * Só leitura: nada aqui finaliza troca, mexe em estoque, libera reposição ou estorna.
 */
export interface ReverseStateRow {
  td_id: string; pedido_novo_id: string | null; pedido_original_id: string | null; codigo_devolucao: string | null;
  tipo: string; status: string; modo_expedicao: string | null; reverse_code: string | null; tracked: boolean;
  label_at: string | null; tracking_status: string | null; tracking_posted_at: string | null; tracking_delivered_at: string | null; tracking_checked_at: string | null;
}
export type ReverseKind = "sem_codigo" | "nao_postou" | "em_transito" | "entregue" | "sem_consulta";
/** wait = ainda não há o que fazer; action = o par chegou, a equipe precisa agir. */
export type ReverseTone = "wait" | "action";
export interface ReverseSituation { kind: ReverseKind; tone: ReverseTone; days: number | null; short: string; text: string }

const DAY = 86_400_000;
const SP = "America/Sao_Paulo";
const dayKey = (v: string | number | Date) => new Date(v).toLocaleDateString("en-CA", { timeZone: SP });
/** Dias corridos de calendário (São Paulo) entre a data e hoje; nunca negativo. */
export function daysSince(iso: string | null | undefined, now: number = Date.now()): number | null {
  if (!iso) return null;
  const d = Math.round((Date.parse(`${dayKey(now)}T00:00:00Z`) - Date.parse(`${dayKey(iso)}T00:00:00Z`)) / DAY);
  return Number.isFinite(d) ? Math.max(0, d) : null;
}
export const ddmm = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: SP }) : "";
const dias = (n: number) => n === 0 ? "hoje" : n === 1 ? "há 1 dia" : `há ${n} dias`;

type StateInput = Pick<ReverseStateRow, "tipo" | "reverse_code" | "tracked" | "label_at" | "tracking_status" | "tracking_delivered_at">;
export function reverseSituation(row: StateInput, now: number = Date.now()): ReverseSituation {
  const what = row.tipo === "devolucao" ? "A DEVOLUÇÃO" : "A TROCA";
  if (!row.reverse_code) return { kind: "sem_codigo", tone: "wait", days: null, short: "Sem código de reversa", text: "SEM CÓDIGO DE REVERSA — não dá para acompanhar o retorno do par" };
  if (row.tracking_status === "entregue") {
    const days = daysSince(row.tracking_delivered_at, now);
    const when = row.tracking_delivered_at ? ` EM ${ddmm(row.tracking_delivered_at)}` : "";
    return { kind: "entregue", tone: "action", days, short: days == null ? "Entregue na loja" : `Entregue na loja ${dias(days)}`, text: `REVERSA ENTREGUE NA LOJA${when} — CONFERIR O PAR E FINALIZAR ${what}` };
  }
  if (row.tracking_status === "em_transito" || row.tracking_status === "postado")
    return { kind: "em_transito", tone: "wait", days: null, short: "Em trânsito para a loja", text: "PAR DEVOLVIDO EM TRÂNSITO PARA A LOJA — ainda não chegou" };
  if (row.tracking_status === "nao_postado") {
    const days = daysSince(row.label_at, now);
    const since = days == null ? "" : days === 0 ? " (etiqueta gerada hoje)" : ` (etiqueta gerada ${dias(days)})`;
    return { kind: "nao_postou", tone: "wait", days, short: `Cliente ainda não postou${since}`, text: `CLIENTE AINDA NÃO POSTOU O PAR${since.toUpperCase()}` };
  }
  return row.tracked
    ? { kind: "sem_consulta", tone: "wait", days: null, short: "Reversa ainda não consultada", text: "PAR DEVOLVIDO AINDA NÃO RECEBIDO — reversa ainda não consultada nos Correios" }
    : { kind: "sem_consulta", tone: "wait", days: null, short: "Código informado à mão, sem acompanhamento", text: "PAR DEVOLVIDO AINDA NÃO RECEBIDO — código informado à mão, sem acompanhamento automático" };
}

/** Uma leitura para a página inteira (por troca ou pela venda de reposição); nunca por cartão. */
export async function loadReverseStates(input: { tdIds?: string[]; replacementSaleIds?: string[] }): Promise<ReverseStateRow[]> {
  const tdIds = [...new Set(input.tdIds || [])].slice(0, 200);
  const saleIds = [...new Set(input.replacementSaleIds || [])].slice(0, 200);
  if (!tdIds.length && !saleIds.length) return [];
  const { data, error } = await supabase.rpc("exchange_reverse_states", { p_td_ids: tdIds.length ? tdIds : null, p_replacement_sale_ids: saleIds.length ? saleIds : null } as never);
  if (error) throw error;
  return (data || []) as ReverseStateRow[];
}

// ---- Fila "Chegaram e não foram finalizadas" ----
export interface ArrivedItem { nome: string | null; tamanho: string | null; sku: string | null; qtd: number | null }
export type RefundState = "nao_se_aplica" | "falta" | "em_andamento" | "estornado" | "vale";
export interface ArrivedRow {
  td_id: string; codigo_devolucao: string | null; tipo: string; status: string; sale_id: string | null; replacement_sale_id: string | null;
  customer_name: string | null; reverse_code: string | null; delivered_at: string | null; returned: ArrivedItem[]; has_replacement: boolean; refund_state: RefundState; total: number;
}
export const ARRIVED_PAGE = 50;
export async function loadArrivedQueue(offset = 0, limit = ARRIVED_PAGE): Promise<{ rows: ArrivedRow[]; total: number }> {
  const { data, error } = await supabase.rpc("exchange_arrived_queue", { p_limit: limit, p_offset: offset } as never);
  if (error) throw error;
  const rows = ((data || []) as unknown as ArrivedRow[]).map((r) => ({ ...r, returned: Array.isArray(r.returned) ? r.returned : [], total: Number(r.total) || 0 }));
  return { rows, total: rows[0]?.total ?? 0 };
}
/** Só o número, para o contador do menu (uma leitura de uma linha). */
export const loadArrivedCount = async () => (await loadArrivedQueue(0, 1)).total;

/** O que a equipe ainda precisa fazer, em ordem. `alert` = destacar (falta estornar). */
export function arrivedTodo(row: Pick<ArrivedRow, "tipo" | "has_replacement" | "refund_state">): { steps: string[]; alert: string | null } {
  const steps = ["Conferir o par"];
  if (row.tipo === "devolucao") {
    if (row.refund_state === "falta") return { steps: [...steps, "Finalizar a devolução", "Estornar a cliente"], alert: "FALTA ESTORNAR" };
    if (row.refund_state === "em_andamento") return { steps: [...steps, "Finalizar a devolução", "Estorno pedido, aguardando conclusão"], alert: null };
    return { steps: [...steps, "Finalizar a devolução", row.refund_state === "vale" ? "Vale-troca já gerado" : "Estorno já registrado"], alert: null };
  }
  return { steps: [...steps, "Finalizar a troca", row.has_replacement ? "Enviar a reposição" : "Definir a reposição"], alert: null };
}
export const returnedLabel = (items: ArrivedItem[]) => items.length
  ? items.map((i) => `${(i.qtd ?? 1) > 1 ? `${i.qtd}× ` : ""}${i.nome || "Produto"}${i.tamanho ? ` · Tam ${i.tamanho}` : ""}`).join(" + ")
  : "Produto não informado";
export const stoppedLabel = (deliveredAt: string | null, now: number = Date.now()) => {
  const d = daysSince(deliveredAt, now);
  return d == null ? "Chegou (data não informada)" : d === 0 ? "Chegou hoje" : d === 1 ? "Parado há 1 dia" : `Parado há ${d} dias`;
};
