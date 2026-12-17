// Notas de entrada pelo Brasil NFe (contrato conferido na documentação oficial e em chamada real):
//   POST /services/fiscal/ObterNotasFiscais   { TipoDocumentoFiscal: 0 (entradas), DtInicio, DtFim, TipoAmbiente }
//   POST /services/fiscal/ObterArquivoNotaFiscal { ChaveNF, FileType: 1 XML | 2 PDF, TipoDocumentoFiscal: 0 }
//   POST /services/fiscal/ManifestarNotaFiscal { TipoAmbiente, TipoManifestacao, Chave, Justificativa? }
// Autenticação: header `Token` (não é Bearer). Quem conversa com a SEFAZ por NSU é o Brasil NFe
// (serviço "Sincronizar Docs" da conta), então aqui não há NSU nem a janela de 1 hora da SEFAZ.
// Falar direto com a SEFAZ não é possível em edge function: o servidor pede o certificado por
// renegociação TLS 1.2, que o runtime (rustls) não suporta — a conexão é derrubada.

export const BRASILNFE_FISCAL = "https://api.brasilnfe.com.br/services/fiscal";
export const MIN_INTERVAL_MS = 10 * 60 * 1000; // evita clique repetido no botão
export const WINDOW_DAYS = 90;
export const MAX_XML_PER_RUN = 20;

export const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

/** 1 Confirmação, 2 Ciência, 3 Desconhecimento, 4 Operação não realizada (enum do Brasil NFe). */
export const MANIFEST: Record<string, { tipo: number; code: string; label: string; adminOnly: boolean; needsReason: boolean }> = {
  ciencia:         { tipo: 2, code: "210210", label: "Ciência da Operação",         adminOnly: false, needsReason: false },
  confirmacao:     { tipo: 1, code: "210200", label: "Confirmação da Operação",     adminOnly: true,  needsReason: false },
  desconhecimento: { tipo: 3, code: "210220", label: "Desconhecimento da Operação", adminOnly: true,  needsReason: false },
  nao_realizada:   { tipo: 4, code: "210240", label: "Operação não Realizada",      adminOnly: true,  needsReason: true  },
};

export function manifestPayload(kind: string, chave: string, producao: boolean, justificativa?: string | null) {
  const m = MANIFEST[kind];
  if (!m) throw new Error(`tipo inválido: ${kind}`);
  if (!/^\d{44}$/.test(chave)) throw new Error("Chave de acesso inválida");
  const just = (justificativa || "").trim();
  if (m.needsReason && just.length < 15) throw new Error("Justificativa obrigatória (mínimo de 15 caracteres) para Operação não Realizada");
  const body: Record<string, unknown> = { TipoAmbiente: producao ? 1 : 2, TipoManifestacao: m.tipo, Chave: chave };
  if (m.needsReason) body.Justificativa = just.slice(0, 255);
  return body;
}

/** Resposta síncrona: Status 1 = registrada na SEFAZ; 3 = erro. Só 1 conta como enviada. */
export function manifestOutcome(httpOk: boolean, resp: any): { ok: boolean; protocolo: string | null; motivo: string | null } {
  const ok = httpOk && Number(resp?.Status) === 1;
  return { ok, protocolo: ok ? (resp?.NuProtocolo ? String(resp.NuProtocolo) : null) : null, motivo: String(resp?.Error || resp?.DsMotivo || "") || null };
}

/** Sempre os últimos 90 dias: é uma chamada leve e, se a sincronização for ativada depois, as notas antigas entram sem perder nenhuma. */
export function searchWindow(now: Date) {
  return { DtInicio: new Date(now.getTime() - WINDOW_DAYS * 86400000).toISOString(), DtFim: now.toISOString() };
}

export type ReceivedRow = {
  chave_acesso: string; numero: number | null; serie: number | null; modelo: number;
  emitente_cnpj: string; emitente_nome: string | null; emitente_ie: string | null;
  destinatario_cnpj: string; valor_total: number | null; data_emissao: string | null;
  situacao_nfe: string; papel: string;
};

/** Só NF-e de mercadoria (modelo 55) de terceiros; notas de serviço e as emitidas pela própria empresa ficam de fora. */
export function mapNotas(notas: any[], companyCnpj: string): { rows: ReceivedRow[]; ignoradas: number } {
  const own = digits(companyCnpj);
  const rows: ReceivedRow[] = [];
  let ignoradas = 0;
  for (const n of Array.isArray(notas) ? notas : []) {
    const chave = digits(n?.Chave);
    const emit = digits(n?.CnpjEmissor);
    if (Number(n?.ModeloDocumento) !== 55 || chave.length !== 44 || !emit || emit === own) { ignoradas++; continue; }
    const serie = Number(n?.Serie);
    const valor = Number(n?.Valor);
    rows.push({
      chave_acesso: chave,
      numero: Number.isFinite(Number(n?.Numero)) ? Number(n.Numero) : null,
      serie: Number.isFinite(serie) ? serie : Number(chave.slice(22, 25)),
      modelo: 55, emitente_cnpj: emit, emitente_nome: n?.NomeEmissor || null, emitente_ie: n?.IeEmissor || null,
      destinatario_cnpj: digits(n?.CnpjDestinatario) || own,
      valor_total: Number.isFinite(valor) ? valor : null,
      data_emissao: n?.DtEmissao ? brDate(n.DtEmissao) : null,
      // A documentação só garante Status 1 = autorizada; qualquer outro valor fica para conferência, sem adivinhar.
      situacao_nfe: Number(n?.Status) === 1 ? "autorizada" : "conferir",
      papel: Number(n?.TipoParticipacao) === 1 || (digits(n?.CnpjDestinatario) && digits(n?.CnpjDestinatario) !== own) ? "outro" : "destinatario",
    });
  }
  return { rows, ignoradas };
}

/** O Brasil NFe devolve data sem fuso (horário de Brasília). */
function brDate(v: string) { return /[zZ]|[+-]\d\d:\d\d$/.test(v) ? v : `${v}-03:00`; }

/** ObterArquivoNotaFiscal devolve uma string base64 (vazia quando o arquivo não existe). */
export function decodeArquivo(body: string): Uint8Array | null {
  let b64 = body.trim();
  try { const j = JSON.parse(b64); if (typeof j === "string") b64 = j; else return null; } catch { /* já é base64 puro */ }
  if (b64.length < 40) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}
export const looksLikeNfeXml = (b: Uint8Array) => /<(nfeProc|NFe)[\s>]/.test(new TextDecoder().decode(b.subarray(0, 600)));
