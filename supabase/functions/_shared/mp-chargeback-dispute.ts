// Envio da documentação de contestação ao Mercado Pago (POST /v1/chargebacks/{id}/documentation).
// Regras da API: multipart com o campo "file" repetido, só JPG/PNG/PDF, no máximo 10 arquivos e
// 10 MB no total, e a documentação só pode ser enviada UMA vez por caso.
// O envio real recebe o fetch por parâmetro, então os testes usam simulação e nunca tocam a API.
export const MP_DOC_MAX_FILES = 10;
export const MP_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const MP_DOC_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type MpDocType = typeof MP_DOC_TYPES[number];

export interface DisputeFile { name: string; type: string; bytes: Uint8Array }
export interface DisputeFileInfo { name: string; type: string; size: number }

/** Tipo real pelo começo do arquivo (não confia na extensão nem no tipo declarado). */
export function sniffDocType(bytes: Uint8Array): MpDocType | null {
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "application/pdf";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return null;
}

/** Confere quantidade, tamanho total, tipo e arquivo vazio. Devolve o motivo em português. */
export function checkDisputeFiles(files: DisputeFileInfo[]): { ok: true; total: number } | { ok: false; error: string; total: number } {
  const total = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
  if (files.length === 0) return { ok: false, error: "Adicione pelo menos um arquivo.", total };
  if (files.length > MP_DOC_MAX_FILES) return { ok: false, error: `O Mercado Pago aceita no máximo ${MP_DOC_MAX_FILES} arquivos (há ${files.length}, contando a carta).`, total };
  const bad = files.find((f) => !(MP_DOC_TYPES as readonly string[]).includes(f.type));
  if (bad) return { ok: false, error: `"${bad.name}" não é JPG, PNG nem PDF.`, total };
  const empty = files.find((f) => !f.size);
  if (empty) return { ok: false, error: `"${empty.name}" está vazio.`, total };
  if (total > MP_DOC_MAX_BYTES) return { ok: false, error: `Os arquivos somam ${(total / 1048576).toFixed(1)} MB; o limite do Mercado Pago é 10 MB no total.`, total };
  return { ok: true, total };
}

/** Chave de idempotência estável por caso e tentativa (só muda depois de uma recusa definitiva). */
export const disputeIdempotencyKey = (chargebackId: string, attempt: number) => `cb-doc-${chargebackId}-${attempt}`;

export function buildDisputeForm(files: DisputeFile[]): FormData {
  const form = new FormData();
  for (const f of files) form.append("file", new Blob([f.bytes as BlobPart], { type: f.type }), f.name);
  return form;
}

export type DisputeOutcome =
  | { kind: "sent"; status: number; body: unknown }
  /** Recusa definitiva: nada foi recebido (ou o caso já tinha documentação). */
  | { kind: "rejected"; status: number; body: unknown; code: string | null; already_submitted: boolean }
  /** Não dá para saber se o Mercado Pago recebeu: nunca reenviar sozinho. */
  | { kind: "uncertain"; status: number | null; body: unknown };

export async function postDisputeDocumentation(args: {
  caseId: string; accessToken: string; sellerId: string; idempotencyKey: string; files: DisputeFile[];
  fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<DisputeOutcome> {
  if (!/^\d{1,30}$/.test(args.caseId)) throw new Error("Número do caso inválido");
  if (!args.sellerId) throw new Error("Conta do Mercado Pago sem identificação do vendedor");
  const doFetch = args.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`https://api.mercadopago.com/v1/chargebacks/${args.caseId}/documentation`, {
      method: "POST",
      // Sem Content-Type: o próprio fetch monta o multipart com o boundary.
      headers: { Authorization: `Bearer ${args.accessToken}`, "X-Caller-Id": args.sellerId, "X-Idempotency-Key": args.idempotencyKey },
      body: buildDisputeForm(args.files),
      signal: AbortSignal.timeout(args.timeoutMs ?? 60_000),
    });
  } catch (e) {
    return { kind: "uncertain", status: null, body: { error: e instanceof Error ? e.name : "erro" } };
  }
  const raw = await res.text().catch(() => "");
  let body: unknown = raw.slice(0, 4000);
  try { body = JSON.parse(raw); } catch { /* mantém texto */ }
  if (res.ok) return { kind: "sent", status: res.status, body };
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
    const code = String((body as any)?.error ?? (body as any)?.code ?? (body as any)?.message ?? "").toLowerCase();
    return { kind: "rejected", status: res.status, body, code: code || null, already_submitted: /documentation_already_submitted/.test(raw.toLowerCase()) };
  }
  return { kind: "uncertain", status: res.status, body };
}
