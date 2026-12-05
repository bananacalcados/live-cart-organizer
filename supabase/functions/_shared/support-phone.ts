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

/** Só aceita uma resposta com nome e sobrenome, ligada a uma única das pessoas encontradas. */
export function supportSalesMatchingName<T extends { customer_name?: string | null }>(rows: T[], answer: string | null | undefined): T[] {
  const a = fold(answer);
  if (a.split(" ").length < 2) return [];
  const matched = rows.filter((r) => {
    const name = fold(r.customer_name);
    return name === a || (name.length >= 6 && a.includes(name)) || (a.length >= 6 && name.includes(a));
  });
  return distinctSupportCustomerNames(matched).length === 1 ? matched : [];
}
