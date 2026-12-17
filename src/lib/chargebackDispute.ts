// Contestação de chargeback: chamadas ao servidor e preparo dos arquivos no navegador.
// O envio ao Mercado Pago acontece só no servidor; aqui nada conhece token ou credencial.
import { supabase } from "@/integrations/supabase/client";
import { callFn, type CbDisputeCustomer, type CbDocFile, type CbStoredFile } from "@/lib/chargebacks";

export const CB_BUCKET = "chargeback-evidence";
export const CB_ACCEPTED = ["application/pdf", "image/jpeg", "image/png"] as const;
/** A carta de contestação ocupa uma das 10 vagas e um pouco dos 10 MB. */
export const CB_LETTER_RESERVE = 300 * 1024;

const fn = "mp-chargeback-dispute" as const;
export const cbDisputeApi = {
  save: (id: string, p: { text?: string; customer?: Omit<CbDisputeCustomer, "confirmed_at">; confirm?: boolean }) =>
    callFn<{ ok: boolean; customer?: CbDisputeCustomer }>(fn, { action: "save", id, ...p }),
  addAuto: (id: string) => callFn<{ files: CbStoredFile[]; skipped: string[] }>(fn, { action: "add_auto", id }),
  uploadUrl: (id: string, name: string, type: string, size: number) =>
    callFn<{ name: string; path: string; token: string }>(fn, { action: "upload_url", id, name, type, size }),
  registerFile: (id: string, name: string) => callFn<{ files: CbStoredFile[] }>(fn, { action: "register_file", id, name }),
  removeFile: (id: string, name: string) => callFn<{ files: CbStoredFile[] }>(fn, { action: "remove_file", id, name }),
  fileUrl: (id: string, name: string) => callFn<{ url: string }>(fn, { action: "file_url", id, name }),
  letterPreview: (id: string) => callFn<CbDocFile & { size: number }>(fn, { action: "letter_preview", id }),
  send: (id: string) => callFn<{ sent: boolean }>(fn, { action: "send", id, confirm: true }),
};

export interface DisputeRoom { files: number; bytes: number }
/** Quanto ainda cabe, já descontando a carta. */
export function disputeRoom(files: { size: number }[], limits: { max_files: number; max_bytes: number }): DisputeRoom {
  const used = files.reduce((s, f) => s + f.size, 0);
  return { files: Math.max(0, limits.max_files - 1 - files.length), bytes: Math.max(0, limits.max_bytes - CB_LETTER_RESERVE - used) };
}

export type UploadPlan =
  | { kind: "ok" }
  | { kind: "convert"; reason: string }
  | { kind: "compress"; reason: string }
  | { kind: "reject"; reason: string };

/** Decide o que fazer com um arquivo escolhido: aceitar, converter, oferecer redução ou recusar. */
export function planUpload(file: { name: string; type: string; size: number }, room: DisputeRoom): UploadPlan {
  if (room.files <= 0) return { kind: "reject", reason: "Limite de 10 arquivos atingido (a carta ocupa uma vaga)." };
  const isImage = file.type.startsWith("image/");
  const accepted = (CB_ACCEPTED as readonly string[]).includes(file.type);
  if (!accepted && !isImage) return { kind: "reject", reason: `"${file.name}" não é aceito: o Mercado Pago só recebe JPG, PNG ou PDF.` };
  if (file.size > room.bytes) {
    if (isImage) return { kind: "compress", reason: `"${file.name}" passa do limite de 10 MB no total.` };
    return { kind: "reject", reason: `"${file.name}" não cabe: os arquivos passariam de 10 MB no total. Remova algum arquivo ou use um PDF menor.` };
  }
  if (!accepted) return { kind: "convert", reason: `"${file.name}" foi convertida para JPG (o Mercado Pago não aceita esse formato de imagem).` };
  return { kind: "ok" };
}

/** Converte/reduz uma imagem para JPG no navegador. Tenta tamanhos menores até caber em maxBytes. */
export async function imageToJpeg(file: Blob, maxBytes?: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("Não foi possível abrir essa imagem. Salve como JPG ou PNG e tente de novo.");
  const steps: Array<[number, number]> = maxBytes ? [[2000, 0.8], [1600, 0.72], [1280, 0.62], [1000, 0.5]] : [[2400, 0.88]];
  let last: Blob | null = null;
  for (const [maxDim, quality] of steps) {
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Este navegador não consegue reduzir imagens.");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    last = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (last && (!maxBytes || last.size <= maxBytes)) break;
  }
  bitmap.close?.();
  if (!last) throw new Error("Não foi possível converter essa imagem.");
  if (maxBytes && last.size > maxBytes) throw new Error("Mesmo reduzida, a imagem não cabe no limite de 10 MB. Remova algum arquivo.");
  return last;
}

/** Envia um arquivo já aceito: pede o endereço ao servidor, sobe direto e pede a conferência. */
export async function uploadDisputeFile(id: string, blob: Blob, name: string): Promise<CbStoredFile[]> {
  const type = blob.type || "application/octet-stream";
  const slot = await cbDisputeApi.uploadUrl(id, name, type, blob.size);
  const { error } = await supabase.storage.from(CB_BUCKET).uploadToSignedUrl(slot.path, slot.token, blob, { contentType: type });
  if (error) throw new Error("O arquivo não chegou ao servidor. Tente de novo.");
  return (await cbDisputeApi.registerFile(id, slot.name)).files;
}
