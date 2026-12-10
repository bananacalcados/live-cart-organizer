/** Extrai o nome de um grupo como texto limpo; nunca devolve "[object Object]". */
export function extractGroupNameText(...candidates: unknown[]): string | null {
  for (const v of candidates) {
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed && !trimmed.includes("[object Object]")) return trimmed;
    } else if (v && typeof v === "object") {
      const obj = v as Record<string, unknown>;
      const nested = extractGroupNameText(obj.Name, obj.name, obj.subject, obj.Subject, obj.title, obj.text);
      if (nested) return nested;
    }
  }
  return null;
}