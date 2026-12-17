// Aba Chargeback (PDV > Expedição): leitura paginada no servidor e chamadas ao servidor da aba.
import { supabase } from "@/integrations/supabase/client";

export type CbSituation = "acao" | "enviada" | "ganho" | "perdido" | "manual";
export type CbFilter = CbSituation | "todos";
export type CbLinkFilter = "todos" | "com" | "sem";

export const CB_PAGE = 50;
export const CB_LIST_COLS =
  "id, customer_name, customer_phone, customer_cpf, amount, chargeback_date, situation, mp_status, documentation_status, documentation_deadline, coverage_applied, blocked, pos_sale_id, order_id, source_order_name, mp_case_id, mp_payment_id, match_status, source, dispute_status, dispute_sent_at";

export interface CbListRow {
  id: string; customer_name: string; customer_phone: string | null; customer_cpf: string | null; amount: number | null;
  chargeback_date: string | null; situation: CbSituation | null; mp_status: string | null; documentation_status: string | null;
  documentation_deadline: string | null; coverage_applied: boolean | null; blocked: boolean; pos_sale_id: string | null;
  order_id: string | null; source_order_name: string | null; mp_case_id: string | null; mp_payment_id: string | null;
  match_status: string | null; source: string; dispute_status: string | null; dispute_sent_at: string | null;
}

export const SITUATION_LABEL: Record<CbSituation, string> = {
  acao: "Aguardando documentos", enviada: "Em análise", ganho: "Ganhamos", perdido: "Perdemos", manual: "Lançado à mão",
};
export const FILTER_LABEL: Record<CbFilter, string> = {
  acao: "Precisa de ação", enviada: "Contestação enviada", ganho: "Ganhos", perdido: "Perdidos", manual: "Lançados à mão", todos: "Todos",
};

export const brl = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const dateBr = (iso: string | null | undefined, withTime = false) => {
  if (!iso) return "—";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00-03:00` : iso);
  return d.toLocaleString("pt-BR", withTime
    ? { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }
    : { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
};

/** Situação no Mercado Pago em português simples. */
export function situationText(r: Pick<CbListRow, "situation" | "documentation_status" | "mp_case_id" | "mp_status" | "amount" | "dispute_status">): string {
  switch (r.situation) {
    case "ganho": return `Ganhamos — ${brl(r.amount)} devolvido`;
    case "perdido": return "Perdemos — valor descontado";
    case "enviada": return r.documentation_status === "valid" ? "Documentos aceitos — aguardando decisão" : "Em análise no Mercado Pago";
    case "acao":
      if (r.dispute_status === "sending") return "Envio em andamento — conferir";
      if (r.documentation_status === "pending") return "Aguardando documentos";
      return r.mp_case_id ? "Em andamento no Mercado Pago" : "Em andamento — falta informar o nº do caso";
    default: return "Lançado à mão (sem dados do Mercado Pago)";
  }
}

export type DeadlineTone = "late" | "urgent" | "soon" | "ok";
/** Prazo da documentação: destaca quando faltam 3 dias ou menos. */
export function deadlineInfo(deadline: string | null | undefined, now = Date.now()): { label: string; tone: DeadlineTone } | null {
  if (!deadline) return null;
  const end = new Date(deadline).getTime();
  if (!Number.isFinite(end)) return null;
  const hours = (end - now) / 3_600_000;
  const when = dateBr(deadline, true);
  if (hours < 0) return { label: `Prazo vencido em ${when}`, tone: "late" };
  if (hours < 24) return { label: `Vence em ${Math.max(1, Math.floor(hours))}h (${when})`, tone: "urgent" };
  const days = Math.floor(hours / 24);
  return { label: `Faltam ${days} dia${days === 1 ? "" : "s"} (${when})`, tone: days <= 3 ? "soon" : "ok" };
}

/** Filtro de busca (nome, telefone, CPF, pedido, nº do caso ou do pagamento) no formato da API. */
export function cbSearchFilter(input: string): string | null {
  const q = input.replace(/[,()%*\\"']/g, " ").replace(/\s+/g, " ").trim();
  if (q.length < 2) return null;
  const digits = q.replace(/\D/g, "");
  const parts = [`customer_name.ilike.%${q}%`, `source_order_name.ilike.%${q}%`];
  if (digits.length >= 3) {
    parts.push(`customer_phone.ilike.%${digits}%`, `cpf_digits.ilike.%${digits}%`);
    if (digits.length >= 6) parts.push(`mp_case_id.eq.${digits}`, `mp_payment_id.eq.${digits}`);
  }
  return parts.join(",");
}

export async function listChargebacks(p: { filter: CbFilter; link: CbLinkFilter; search: string; page: number }) {
  let q = supabase.from("chargebacks").select(CB_LIST_COLS, { count: "exact" });
  if (p.filter !== "todos") q = q.eq("situation", p.filter);
  if (p.link === "com") q = q.or("pos_sale_id.not.is.null,order_id.not.is.null");
  if (p.link === "sem") q = q.is("pos_sale_id", null).is("order_id", null);
  const search = cbSearchFilter(p.search);
  if (search) q = q.or(search);
  const from = p.page * CB_PAGE;
  const { data, error, count } = await q
    .order("chargeback_date", { ascending: false, nullsFirst: false }).order("id")
    .range(from, from + CB_PAGE - 1);
  if (error) throw new Error(error.message);
  const rows = (data || []) as unknown as CbListRow[];
  return { rows, total: count ?? rows.length, hasMore: from + rows.length < (count ?? 0) };
}

/** Contador da aba: casos que precisam de ação (uma consulta leve, sem trazer linhas). */
export async function countChargebacksNeedingAction(): Promise<number> {
  const { count } = await supabase.from("chargebacks").select("id", { count: "exact", head: true }).eq("situation", "acao");
  return count || 0;
}

export async function callFn<T = any>(fn: "mp-chargeback-panel" | "mp-chargeback-dispute", body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let payload: any = data;
    const response = (error as any).context;
    if (!payload && response && typeof response.json === "function") {
      try { payload = await response.json(); } catch { /* mantém mensagem padrão */ }
    }
    const err = new Error(payload?.error || "Não foi possível falar com o servidor. Tente de novo.");
    (err as any).payload = payload;
    throw err;
  }
  if ((data as any)?.ok === false) {
    const err = new Error((data as any).error || "Não foi possível concluir.");
    (err as any).payload = data;
    throw err;
  }
  return data as T;
}

export interface CbDetail {
  is_admin: boolean;
  chargeback: CbListRow & {
    customer_email: string | null; reason: string | null; contact_notes: string | null; mp_reason: string | null;
    coverage_eligible: boolean | null; mp_last_synced_at: string | null; blocked_at: string | null; gateway: string | null;
  };
  order: {
    number: string | null; date: string | null; origin: string | null; seller: string | null; store: string | null;
    items: { name: string; variant: string; sku: string; quantity: number; unit_price: number; total: number }[];
    subtotal: number | null; discount: number | null; shipping: number | null; total: number | null;
    payment: { method: string | null; installments: number | null; date_approved: string | null; card_last4: string | null };
    customer: { name?: string; cpf?: string; phone?: string; email?: string };
    address_line: string; has_sale: boolean; sale_id: string | null;
  };
  invoices: { modelo: number; numero: string | null; serie: string | null; chave: string | null; data: string | null }[];
  shipment: null | {
    carrier: string | null; code: string | null; service: string | null; shipped_at: string | null; delivered_at: string | null;
    delivered_location: string | null; pickup: boolean; correios_native: boolean;
    receiver: { nome?: string; documento?: string } | null;
    events: { at: string; description: string; location: string; delivered?: boolean }[];
  };
  account: { name: string | null; cnpj: string | null } | null;
  ban: null | { reason_category: string; reason: string | null; active: boolean; banned_at: string | null; banned_by_name: string | null; origin: string | null };
  events: { id: string; action: string; from_value: string | null; to_value: string | null; note: string | null; actor_name: string | null; created_at: string }[];
  dispute: CbDisputeState;
}
export interface CbStoredFile { name: string; path: string; size: number; type: string; kind: "auto" | "manual" | "letter"; label: string }
export interface CbDisputeCustomer { name: string; cpf: string; phone: string; email: string; address: string; confirmed_at?: string | null }
export interface CbDisputeState {
  status: "draft" | "sending" | "sent" | "failed" | null; text: string | null; customer: CbDisputeCustomer | null;
  sent_at: string | null; sent_by_name: string | null;
  sent_files: { name: string; label: string; stored: string; size: number; type: string }[] | null;
  files: CbStoredFile[]; default_text: string; default_customer: CbDisputeCustomer;
  limits: { max_files: number; max_bytes: number };
}
export interface CbSaleHit {
  id: string; customer_name: string | null; customer_phone: string | null; total: number | null; created_at: string;
  sale_type: string | null; payment_method: string | null; tiny_order_number: string | null; tracking_code: string | null; status: string | null;
}
export type CbDocKind = "order" | "danfe" | "tracking" | "proof";
export interface CbDocFile { filename: string; content_type: string; base64: string; note?: string | null }

export const cbPanelApi = {
  detail: (id: string) => callFn<CbDetail>("mp-chargeback-panel", { action: "detail", id }),
  document: (id: string, kind: CbDocKind) => callFn<CbDocFile>("mp-chargeback-panel", { action: "document", id, kind }),
  searchSales: (q: string) => callFn<{ rows: CbSaleHit[] }>("mp-chargeback-panel", { action: "search_sales", q }),
  linkSale: (id: string, saleId: string) => callFn<{ id: string; merged: boolean; banned: boolean; ban_error?: string | null }>("mp-chargeback-panel", { action: "link_sale", id, sale_id: saleId }),
  setCase: (id: string, caseId: string) => callFn<{ ok: boolean }>("mp-chargeback-panel", { action: "set_case", id, case_id: caseId }),
  refresh: (id: string) => callFn<{ ok: boolean; changed: boolean }>("mp-chargeback-panel", { action: "refresh", id }),
};

export function base64ToBlob(base64: string, type: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
export const fileSize = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export const CB_EVENT_LABEL: Record<string, string> = {
  created: "Chargeback registrado", status_changed: "Situação mudou", blocked: "Cliente bloqueada", unblocked: "Cliente desbloqueada",
  deleted: "Registro removido", merged: "Registros unidos", linked: "Venda vinculada", case_set: "Nº do caso informado",
  dispute_sent: "Contestação enviada", dispute_failed: "Envio da contestação não concluído", dispute_uncertain: "Envio sem resposta",
};
