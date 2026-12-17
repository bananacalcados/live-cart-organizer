// Arquivos da contestação: bucket privado "chargeback-evidence", uma pasta por chargeback.
// A lista vem sempre do próprio bucket (nome, tamanho e tipo reais), nunca do navegador.
export const CB_BUCKET = "chargeback-evidence";
export const LETTER_NAME = "00-carta-de-contestacao.pdf";

export interface StoredFile { name: string; path: string; size: number; type: string; kind: "auto" | "manual" | "letter"; label: string; created_at: string | null }

const AUTO_LABELS: Record<string, string> = {
  "auto-pedido.pdf": "Pedido do cliente",
  "auto-nota-fiscal.pdf": "Nota fiscal (DANFE)",
  "auto-rastreio.pdf": "Rastreio da entrega",
};
export const autoLabel = (name: string) => AUTO_LABELS[name] || (name.startsWith("auto-comprovante-recebimento") ? "Comprovante de recebimento (Correios)" : null);

/** Nome seguro para o caminho (sem acentos, espaços ou barras). */
export function safeFileName(name: string): string {
  const clean = String(name || "arquivo").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^[-.]+/, "");
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 ? clean.slice(dot).toLowerCase().slice(0, 6) : "";
  const base = (dot > 0 ? clean.slice(0, dot) : clean).slice(0, 60) || "arquivo";
  return `${base}${ext}`;
}

export async function listDisputeFiles(db: any, chargebackId: string, includeLetter = false): Promise<StoredFile[]> {
  const { data, error } = await db.storage.from(CB_BUCKET).list(chargebackId, { limit: 100, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error(error.message);
  const out: StoredFile[] = [];
  for (const f of data || []) {
    if (!f?.name || !f.metadata) continue;
    const kind = f.name === LETTER_NAME ? "letter" : f.name.startsWith("auto-") ? "auto" : "manual";
    if (kind === "letter" && !includeLetter) continue;
    out.push({
      name: f.name, path: `${chargebackId}/${f.name}`, size: Number(f.metadata.size) || 0, type: String(f.metadata.mimetype || ""),
      kind, label: kind === "letter" ? "Carta de contestação" : autoLabel(f.name) || f.name.replace(/^m\d+-/, ""), created_at: f.created_at || null,
    });
  }
  // Ordem de envio: automáticos (pedido, nota, rastreio, comprovante) e depois os manuais.
  const rank = (f: StoredFile) => (f.kind === "letter" ? 0 : f.kind === "auto" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
