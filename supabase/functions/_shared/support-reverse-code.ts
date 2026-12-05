export const REVERSE_CODE_WARNING = "⚠️ Você tem 7 dias corridos para postar. Depois desse prazo não é possível gerar um novo código, independente do motivo.";

export type SupportReverseCodeContext = {
  latestOrderAt: string | null;
  latestRequestAt: string | null;
  latestOrderHasOpenRequest: boolean;
  code: string | null;
  validUntil: string | null;
  status: string | null;
  postedAt: string | null;
};

export function asksForReverseCode(text: string): boolean {
  const t = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!/\b(codigo|link|etiqueta|postagem|reversa)\b/.test(t)) return false;
  return /\b(novo|nova|outro|outra|reenvi\w*|mand\w*|envi\w*|perdi\w*|venc\w*|validade|prazo|gerar|gera|segundo)\b/.test(t);
}

export function strongReverseCodeInsistence(text: string): boolean {
  const t = String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(insist|ja pedi|já pedi|mais uma vez|pela ultima vez|preciso muito|facam excecao|faca excecao)\b/.test(t);
}

export function reverseCodePosted(input: Pick<SupportReverseCodeContext, "status" | "postedAt">): boolean {
  return !!input.postedAt || ["postada", "postado", "em_transito", "recebido", "entregue", "concluida", "concluido"].includes(String(input.status || ""));
}

export function supportTodaySaoPaulo(now: number): string {
  return new Date(now - 3 * 3600_000).toISOString().slice(0, 10);
}

export function reverseDateBR(value: string): string {
  return value.slice(0, 10).split("-").reverse().join("/");
}

export function reverseCodeDecision(input: SupportReverseCodeContext | null, now: number): "newer_order" | "valid" | "expired" | "unknown" | "none" {
  if (!input) return "none";
  if (input.latestOrderAt && !input.latestOrderHasOpenRequest && (!input.latestRequestAt || input.latestOrderAt > input.latestRequestAt)) return "newer_order";
  if (!input.code || reverseCodePosted(input)) return "none";
  if (!input.validUntil) return "unknown";
  if (input.validUntil.slice(0, 10) >= supportTodaySaoPaulo(now)) return "valid";
  return "expired";
}

export function validReverseCodeText(nome: string | null, code: string, validUntil: string | null): string {
  const validity = validUntil ? ` Validade: *${reverseDateBR(validUntil)}*.` : "";
  return `${nome ? `${nome}, ` : ""}seu código de postagem continua o mesmo: *${code}* 😃${validity}\n\n${REVERSE_CODE_WARNING}`;
}

export function expiredReverseCodeText(nome: string | null, validUntil: string | null): string {
  const date = validUntil ? ` em ${reverseDateBR(validUntil)}` : "";
  return `${nome ? `${nome}, ` : ""}seu código de postagem venceu${date} 😕 Pela política da loja, depois dos 7 dias corridos não é possível gerar um novo código, independente do motivo.`;
}
