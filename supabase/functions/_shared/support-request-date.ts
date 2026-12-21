// Prazo pela data do PRIMEIRO pedido da cliente (regra do dono, 21/12/2026): quem pediu troca/devolução dentro do prazo
// continua dentro do prazo mesmo que a resposta saia depois. A conta do prazo fica no banco (support_request_eligibility);
// aqui só se descobre QUAL foi a primeira mensagem de pedido depois da entrega.
import { isSizeComplaint } from "./support-return-flow.ts";

const fold = (s: string) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Mensagem da cliente que pede troca/devolução ou relata que o produto não serviu. */
export function isReturnRequestText(text: string): boolean {
  const s = fold(text);
  if (!s.trim()) return false;
  if (/\b(troca|trocar|trocaria|trocando|trocam|troco|devolv\w*|devoluc\w*|reembols\w*|estorn\w*)\b/.test(s)) return true;
  if (/\b(apertad\w*|folgad\w*)\b/.test(s) || /\bnao\s+(me\s+)?(serviu|serviram|coube|couberam|entrou|entraram)\b/.test(s)) return true;
  if (/\b(numero|numeracao|tamanho)\s+(maior|menor|errad\w*)\b/.test(s)) return true;
  return isSizeComplaint(text);
}

export type DatedText = { text: string; at: string; from?: string };

/** Primeira mensagem de pedido depois da entrega (ISO), ou null. `until` evita olhar mensagens futuras em simulação. */
export function firstReturnRequestAt(messages: DatedText[], deliveredAt: string, until = Date.now()): string | null {
  const start = Date.parse(deliveredAt);
  if (!Number.isFinite(start)) return null;
  let best: number | null = null;
  for (const m of messages) {
    const t = Date.parse(m.at);
    if ((m.from && m.from !== "cliente") || !Number.isFinite(t) || t < start || t > until || !isReturnRequestText(m.text)) continue;
    if (best === null || t < best) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

type Raw = { eligible?: string; reason?: string; delivered_at?: string | null; requested_at?: string | null } & Record<string, unknown>;

/** Resultado fora do prazo normal que uma data de pedido anterior pode mudar. */
export function isLateResult(e: Raw | null | undefined): boolean {
  if (!e || !e.delivered_at || e.requested_at) return false;
  return e.eligible === "paid_shipping" || e.reason === "fora_do_prazo" || e.reason === "fora_do_prazo_14d" || e.reason === "defeito_aguardando_aprovacao";
}

/**
 * Se o resultado deu fora do prazo, procura o primeiro pedido da cliente depois da entrega e confere de novo por essa data.
 * Qualquer falha devolve o resultado original: nunca libera sem a conferência do banco.
 */
export async function withRequestDate<T extends Raw>(first: T, io: {
  loadMessages: (deliveredAt: string) => Promise<DatedText[]>;
  recheck: (requestAt: string) => Promise<T | null>;
  until?: number;
}): Promise<T> {
  if (!isLateResult(first)) return first;
  try {
    const at = firstReturnRequestAt(await io.loadMessages(String(first.delivered_at)), String(first.delivered_at), io.until);
    if (!at) return first;
    const again = await io.recheck(at);
    return again && again.requested_at ? again : first;
  } catch { return first; }
}
