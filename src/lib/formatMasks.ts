// Máscaras visuais para facilitar a leitura dos dados do cliente.
export const digitsOnly = (v?: string | null) => String(v ?? "").replace(/\D/g, "");

/** Número do cartão agrupado para leitura, sem alterar os dígitos enviados. */
export function maskCardNumber(value: string): string {
  return digitsOnly(value).slice(0, 19).replace(/(\d{4})(?=\d)/g, "$1 ");
}

/**
 * Validade do cartão: mês/ano (MM/AA), não dia/mês.
 * Aceita o ano com 4 dígitos (12/2030, comum no preenchimento automático do celular)
 * e converte para MM/AA — antes o campo cortava em "12/20" e o cartão ia como vencido em 2020.
 */
export function maskCardExpiry(value: string): string {
  let digits = digitsOnly(value).slice(0, 6);
  if (digits.length > 4 && digits.slice(2, 4) !== "20") digits = digits.slice(0, 4);
  if (digits.length === 6) digits = digits.slice(0, 2) + digits.slice(4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

/** Problema da validade digitada: formato errado, cartão vencido ou nada (null). */
export function cardExpiryProblem(value: string, now: Date = new Date()): "invalid" | "expired" | null {
  const d = digitsOnly(maskCardExpiry(value));
  if (d.length !== 4) return "invalid";
  const mm = Number(d.slice(0, 2));
  const year = 2000 + Number(d.slice(2));
  if (mm < 1 || mm > 12) return "invalid";
  if (year < now.getFullYear() || (year === now.getFullYear() && mm < now.getMonth() + 1)) return "expired";
  return null;
}

/** Dígito verificador do cartão (Luhn): pega número digitado errado antes de enviar ao banco. */
export function isCardNumberPlausible(value: string): boolean {
  const d = digitsOnly(value);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

/** 150.231.397-94 */
export function maskCpf(value?: string | null): string {
  const d = digitsOnly(value).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** 35.051-520 */
export function maskCep(value?: string | null): string {
  const d = digitsOnly(value).slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}-${d.slice(5)}`;
}

/**
 * (33) 9.9195-5003 — aceita número com ou sem DDI 55.
 * Mantém o DDI visível quando for número internacional.
 */
export function maskPhoneBR(value?: string | null): string {
  let d = digitsOnly(value);
  let prefix = "";
  if (d.startsWith("55") && d.length > 11) {
    prefix = "+55 ";
    d = d.slice(2);
  }
  d = d.slice(0, 11);
  if (d.length <= 2) return prefix + d;
  const ddd = d.slice(0, 2);
  const rest = d.slice(2);
  if (rest.length <= 4) return `${prefix}(${ddd}) ${rest}`;
  if (rest.length <= 8) return `${prefix}(${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
  return `${prefix}(${ddd}) ${rest.slice(0, 1)}.${rest.slice(1, 5)}-${rest.slice(5)}`;
}
