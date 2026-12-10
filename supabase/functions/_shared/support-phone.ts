// Identidade do suporte por WhatsApp: DDD + 8 dígitos, sem depender do 55 nem do nono dígito.
export function supportPhoneDddKey(value: string | null | undefined): string | null {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length >= 12 && digits.startsWith("55")) digits = digits.slice(2);
  if (digits.length < 10) return null;
  const suffix = digits.slice(-8);
  const ddd = digits.slice(0, -8).slice(0, 2);
  return /^\d{2}$/.test(ddd) && /^\d{8}$/.test(suffix) ? ddd + suffix : null;
}

const fold = (value: string | null | undefined) => String(value || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function distinctSupportCustomerNames(rows: { customer_name?: string | null }[]): string[] {
  return [...new Set(rows.map((r) => fold(r.customer_name)).filter((n) => n.length >= 3))];
}

export const SUPPORT_NAME_QUESTION_MARK = "qual é o nome completo de quem fez a compra";
export const SUPPORT_IDENTIFICATION_QUESTION = "Pra localizar o pedido certo, qual é o nome completo de quem fez a compra ou o número do pedido?";

const NAME_STOPWORDS = new Set(["de", "da", "do", "dos", "das", "e"]);
const NAME_PREFIX = /^(?:oi+|ola|bom dia|boa tarde|boa noite|sim|claro|ok|certo|e|eh|meu nome e|meu nome eh|me chamo|eu me chamo|sou a|sou o|sou|aqui e|aqui eh|nome completo|nome|esta no nome de|ta no nome de|comprei no nome de|pedido no nome de|em nome de)\b[\s,:;-]*/i;

function cleanNameTokens(raw: string | null | undefined): string[] {
  let s = fold(raw).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(NAME_PREFIX, "").trim();
    if (next === s) break;
    s = next;
  }
  return s.split(" ").filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !NAME_STOPWORDS.has(w));
}

/** Só aceita uma resposta com nome e sobrenome, ligada a uma única das pessoas encontradas. */
export function supportSalesMatchingName<T extends { customer_name?: string | null }>(rows: T[], answer: string | null | undefined): T[] {
  const a = fold(answer);
  const answerTokens = cleanNameTokens(answer);
  if (a.split(" ").length < 2 || answerTokens.length < 2) return [];
  const matched = rows.filter((r) => {
    const name = fold(r.customer_name);
    if (!name) return false;
    if (name === a || (name.length >= 6 && a.includes(name)) || (a.length >= 6 && name.includes(a))) return true;
    const nameTokens = cleanNameTokens(r.customer_name);
    if (nameTokens.length < 2) return false;
    const nameSet = new Set(nameTokens);
    const ansSet = new Set(answerTokens);
    return answerTokens.every((t) => nameSet.has(t)) || nameTokens.every((t) => ansSet.has(t));
  });
  return distinctSupportCustomerNames(matched).length === 1 ? matched : [];
}

export type SupportIdentifiableSale = {
  id?: string | null;
  customer_name?: string | null;
  external_order_id?: string | null;
  tiny_order_number?: string | null;
  order_reference?: string | null;
};

/** Cruza número de pedido (#12345, pedido 12345, código BC/hex) com as vendas do telefone. */
export function supportSalesMatchingOrderNumber<T extends SupportIdentifiableSale>(rows: T[], answer: string | null | undefined): T[] {
  const raw = String(answer || "").trim();
  if (!raw) return [];
  const codes = new Set<string>();
  for (const m of raw.matchAll(/(?:#|\bpedido\s*(?:n[º°o.]?\s*)?|\bnumero\s*(?:do\s*pedido\s*)?|\bref\.?\s*)([a-z0-9-]{4,20})\b/gi)) {
    codes.add(m[1].replace(/^#/, "").toLowerCase());
  }
  for (const m of raw.matchAll(/\b(\d{4,10})\b/g)) {
    const d = m[1];
    if (d.length >= 4 && d.length <= 10) codes.add(d);
  }
  if (!codes.size) return [];
  const matched = rows.filter((r) => {
    const refs = [r.external_order_id, r.tiny_order_number, r.order_reference, r.id ? String(r.id).slice(0, 8) : null]
      .map((v) => String(v || "").replace(/^#/, "").trim().toLowerCase())
      .filter(Boolean);
    return refs.some((ref) => codes.has(ref));
  });
  return matched.length === 1 ? matched : [];
}

/** Tenta cruzar respostas da cliente por número do pedido (1 venda exata) ou nome completo (1 pessoa). */
export function supportSalesMatchingAnswers<T extends SupportIdentifiableSale>(rows: T[], answers: (string | null | undefined)[]): T[] {
  for (let i = answers.length - 1; i >= 0; i--) {
    const byOrder = supportSalesMatchingOrderNumber(rows, answers[i]);
    if (byOrder.length === 1) return byOrder;
  }
  for (let i = answers.length - 1; i >= 0; i--) {
    const byName = supportSalesMatchingName(rows, answers[i]);
    if (byName.length) return byName;
  }
  const combined = answers.filter(Boolean).join(" ");
  if (combined) {
    const byOrder = supportSalesMatchingOrderNumber(rows, combined);
    if (byOrder.length === 1) return byOrder;
    const byName = supportSalesMatchingName(rows, combined);
    if (byName.length) return byName;
  }
  return [];
}
