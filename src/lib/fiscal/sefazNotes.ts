// Regras de exibição da sub-aba "Notas da SEFAZ" (sem acesso a dados): o que cada nota permite fazer.
export type SefazNote = {
  id: string; company_id: string; chave_acesso: string; numero: number | null; serie: number | null;
  emitente_nome: string | null; emitente_cnpj: string | null; valor_total: number | null; data_emissao: string | null;
  situacao_nfe: string; estoque_status: string; estoque_lancado_em: string | null; lancado_por: string | null;
  manifestacao_status: string; manifestacao_data: string | null; tem_xml: boolean;
  purchase_invoice_id: string | null; purchase_status: string | null; fornecedor_novo: boolean;
};

export const MANIFEST_LABEL: Record<string, string> = {
  pendente: "Ciência automática",
  ciencia: "Ciência",
  confirmacao: "Operação confirmada",
  desconhecimento: "Desconhecida",
  nao_realizada: "Operação não realizada",
};

/** Situação do estoque mostrada na linha. "conferir" = o Brasil NFe não garantiu que a nota segue autorizada. */
export function stockSituation(n: Pick<SefazNote, "situacao_nfe" | "estoque_status">): "cancelada" | "lancada" | "conferir" | "nao_lancada" {
  if (n.situacao_nfe === "cancelada") return "cancelada";
  if (n.estoque_status === "lancado") return "lancada";
  return n.situacao_nfe === "autorizada" ? "nao_lancada" : "conferir";
}

/** Só nota confirmada como autorizada e ainda não lançada vai para o estoque por aqui; "conferir" pode ser nota cancelada. */
export const canLaunch = (n: Pick<SefazNote, "situacao_nfe" | "estoque_status">) =>
  n.situacao_nfe === "autorizada" && n.estoque_status !== "lancado";

export type ManifestKind = "confirmacao" | "desconhecimento" | "nao_realizada";

/** Manifestações que a tela oferece: nunca a ciência (é automática no Brasil NFe); negativas só para admin. */
export function manifestOptions(n: Pick<SefazNote, "manifestacao_status" | "situacao_nfe">, isAdmin: boolean): ManifestKind[] {
  if (!isAdmin) return [];
  return (["confirmacao", "desconhecimento", "nao_realizada"] as ManifestKind[]).filter((k) => k !== n.manifestacao_status);
}

/** Justificativa: obrigatória (15+ caracteres) só na operação não realizada, como a SEFAZ exige. */
export function manifestReasonError(kind: ManifestKind, reason: string): string | null {
  const len = reason.trim().length;
  if (kind === "nao_realizada" && len < 15) return "Escreva a justificativa com pelo menos 15 caracteres.";
  if (len > 255) return "A justificativa aceita no máximo 255 caracteres.";
  return null;
}

/** "Buscar agora" respeita o intervalo mínimo: devolve quando a próxima busca é permitida, ou null se já pode. */
export function nextSearchAllowedAt(companies: { next_allowed_at: string | null }[], now: Date): Date | null {
  let latest: Date | null = null;
  for (const c of companies) {
    if (!c.next_allowed_at) continue;
    const d = new Date(c.next_allowed_at);
    if (d > now && (!latest || d > latest)) latest = d;
  }
  return latest;
}
