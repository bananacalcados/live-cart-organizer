import { executeReceiptSend, planReceiptSend } from "./refund-receipt-send.ts";
import type { UnifiedMessage } from "./support-policy.ts";

export type SupportRefundConsult = {
  status: "concluido" | "pendente" | "falhou" | "sem_estorno" | "erro";
  amount?: number;
  completedAt?: string | null;
  receiptSent?: boolean;
  error?: string;
};

export function refundConsultNeedsHuman(result: SupportRefundConsult): boolean {
  return result.status !== "concluido" || result.receiptSent === false;
}

export function completedRefundText(name: string | null, result: SupportRefundConsult): string {
  const first = name ? `${name}, ` : "";
  const amount = Number(result.amount || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const date = result.completedAt ? new Date(result.completedAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "data não informada";
  return result.receiptSent
    ? `${first}seu estorno de ${amount} foi realizado em ${date}. Reenviei o comprovante aqui 😊`
    : `${first}seu estorno de ${amount} foi realizado em ${date}. O comprovante está disponível no atendimento.`;
}

export type RefundPaymentOrder = { payment_method?: string | null };
const foldRefund = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Dúvida sobre como/quando o estorno funciona; status ou comprovante de um estorno em andamento não entra aqui. */
export function isRefundPolicyQuestion(conv: UnifiedMessage[]): boolean {
  const last = [...conv].reverse().find((m) => m.from === "cliente");
  const s = foldRefund(last?.text || "");
  if (!s || /procon|reclame|advogad|chargeback|contestac|defeit|avaria|falsific|replica|quero (o )?(estorno|reembolso)|quero meu dinheiro|quero cancelar/.test(s)) return false;
  const refundWord = /\b(estorn\w*|reembols\w*)\b/.test(s);
  const moneyBack = /\b(dinheiro|valor)\b/.test(s) && /\b(recebo|receber|volta|voltar|devolv\w*)\b/.test(s);
  if (!refundWord && !moneyBack) return false;
  if (/\b(cade|status|comprovante|foi feito|ja foi|em andamento|ainda nao|nao recebi|nao caiu|nao apareceu|vai cair|foi estornad\w*|ja estorn\w*|ja reembols\w*)\b/.test(s)) return false;
  if (refundWord && /\bquando (vai|vou)\b/.test(s)) return false;
  return /\?/.test(s) || /\b(quando|como|qual|quais|quanto|prazo|demora|depois|forma|onde|faz|fazem|funciona|recebo|receber|volta|credito|creditado|queria saber|gostaria de saber)\b/.test(s);
}

function refundPaymentKind(value: string | null | undefined): "pix" | "credito" | "outro" | null {
  const s = foldRefund(value || "");
  if (!s) return null;
  if (/\bpix\b/.test(s)) return "pix";
  if (/\b(cartao|card|credito|credit_card)\b/.test(s) && !/\bdebito|debit\b/.test(s)) return "credito";
  return "outro";
}

/** Texto fixo aprovado pelo dono, com os prazos somente das formas realmente usadas nos pedidos. */
export function refundPolicyAnswer(name: string | null, orders: RefundPaymentOrder[]): string {
  const kinds = new Set(orders.map((o) => refundPaymentKind(o.payment_method)).filter(Boolean));
  const first = name ? `${name}, ` : "";
  const base = `${first}o estorno é feito na mesma forma de pagamento da compra, depois que a devolução chega na loja.`;
  const pix = kinds.has("pix");
  const credit = kinds.has("credito");
  if (pix && credit) return `${base} Nos pedidos pagos no Pix, o prazo é de até 48h após a chegada. Nos pagos no cartão de crédito, nós estornamos e a operadora tem por lei até 2 faturas para mostrar o crédito na fatura, mas geralmente acontece antes. 😊`;
  if (pix) return `${base} Como seu pedido foi pago no Pix, o prazo é de até 48h após a chegada. 😊`;
  if (credit) return `${base} Como seu pedido foi pago no cartão de crédito, nós estornamos e a operadora tem por lei até 2 faturas para mostrar o crédito na fatura, mas geralmente acontece antes. 😊`;
  return `${base} Vou confirmar com a equipe o prazo para a forma usada no seu pedido, tá bom?`;
}

/** Consulta fatos no banco; o envio só é permitido no atendimento real, nunca no treino. */
export async function consultSupportRefund(supabase: any, saleId: string, allowSend: boolean): Promise<SupportRefundConsult> {
  const { data, error } = await supabase.from("gateway_refunds")
    .select("id,amount,status,completed_at,created_at,receipt_path,receipt_sent_at")
    .eq("source", "pos_sale").eq("source_id", saleId)
    .order("created_at", { ascending: false }).limit(5);
  if (error) return { status: "erro", error: "consulta_indisponivel" };
  const row = data?.[0];
  if (!row) return { status: "sem_estorno" };
  if (row.status === "falhou" || row.status === "verificar") return { status: "falhou", amount: Number(row.amount), completedAt: row.completed_at };
  if (row.status !== "concluido") return { status: "pendente", amount: Number(row.amount), completedAt: row.completed_at };
  if (!allowSend) return { status: "concluido", amount: Number(row.amount), completedAt: row.completed_at, receiptSent: false };
  const plan = await planReceiptSend(supabase, row.id);
  if (!plan.ok || plan.blocked || !plan.instance || !plan.message) {
    return { status: "erro", amount: Number(row.amount), completedAt: row.completed_at, error: plan.error || plan.blocked || "comprovante_indisponivel" };
  }
  // A pergunta da cliente autoriza o reenvio; o claim continua impedindo chamadas paralelas.
  const sent = await executeReceiptSend(supabase, plan, plan.message, null, "Atendimento automático", { allowResend: true });
  if (!sent.ok) return { status: "erro", amount: Number(row.amount), completedAt: row.completed_at, error: sent.error };
  return { status: "concluido", amount: Number(row.amount), completedAt: row.completed_at, receiptSent: true };
}
