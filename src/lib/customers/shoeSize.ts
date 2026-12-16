/** Número que calça: faixa dos calçados que a loja vende (estoque atual vai de 17 a 45). */
export const SHOE_SIZE_MIN = 17;
export const SHOE_SIZE_MAX = 46;

export type ShoeSizeSource = "cliente" | "equipe" | "inferido";

/** Devolve o número inteiro dentro da faixa ou null (vazio, texto, fora da faixa). */
export function parseShoeSize(value: unknown): number | null {
  const s = String(value ?? "").trim();
  if (!/^\d{2}$/.test(s)) return null;
  const n = Number(s);
  return n >= SHOE_SIZE_MIN && n <= SHOE_SIZE_MAX ? n : null;
}

const SOURCE_LABEL: Record<ShoeSizeSource, string> = {
  cliente: "Informado pela cliente",
  equipe: "Informado pela equipe",
  inferido: "Estimado pelas compras",
};

/** Texto curto da origem para a ficha; vazio quando não há origem registrada. */
export function shoeSizeSourceLabel(source: string | null | undefined, updatedAt?: string | null): string {
  const label = SOURCE_LABEL[source as ShoeSizeSource];
  if (!label) return "";
  const d = updatedAt ? new Date(updatedAt) : null;
  return d && !isNaN(d.getTime()) ? `${label} em ${d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : label;
}

/**
 * Campos de origem a gravar quando a equipe salva a ficha. Só muda quando o número mudou:
 * salvar outros dados não troca a origem "informado pela cliente".
 */
export function shoeSizeAuditOnStaffSave(previous: string | null | undefined, next: string | null | undefined, nowIso: string) {
  const a = (previous ?? "").trim(); const b = (next ?? "").trim();
  if (a === b) return {};
  return { shoe_size_source: b ? ("equipe" as const) : null, shoe_size_updated_at: b ? nowIso : null };
}
