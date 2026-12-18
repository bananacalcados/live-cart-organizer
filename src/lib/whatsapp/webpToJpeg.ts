// Cópia JPG de uma foto que só existe em WebP (fotos geradas por IA no serviço de fotos).
// A API oficial do WhatsApp não aceita WebP como imagem. A cópia é feita uma única vez por foto
// (caminho fixo pelo id da foto) e reaproveitada nos envios seguintes.
import { supabase } from "@/integrations/supabase/client";

const BUCKET = "whatsapp-media";
const MAX_SIDE = 1600;

function copyPath(url: string): string | null {
  const id = url.match(/\/([0-9a-f]{32})_[a-z]+\.webp(?:\?|$)/i)?.[1];
  return id ? `catalog-jpg/${id.toLowerCase()}.jpg` : null;
}

async function opensAsJpeg(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok && (r.headers.get("content-type") || "").startsWith("image/jpeg");
  } catch { return false; }
}

async function toJpegBlob(webpUrl: string): Promise<Blob | null> {
  const r = await fetch(webpUrl);
  if (!r.ok) return null;
  const bitmap = await createImageBitmap(await r.blob());
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff"; // JPG não tem transparência
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9));
}

/** Devolve o link público da cópia JPG (cria na primeira vez). Null quando não deu para converter. */
export async function jpegCopyOfWebp(webpUrl: string): Promise<string | null> {
  try {
    const path = copyPath(webpUrl);
    if (!path) return null;
    const publicUrl = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    if (await opensAsJpeg(publicUrl)) return publicUrl;
    // Prefere o arquivo grande; se não abrir, usa o que a tela já mostra.
    const full = webpUrl.replace(/_[a-z]+\.webp/i, "_g.webp");
    const blob = (full !== webpUrl ? await toJpegBlob(full).catch(() => null) : null) || (await toJpegBlob(webpUrl));
    if (!blob) return null;
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
    // Outra pessoa pode ter criado a mesma cópia ao mesmo tempo: confere de novo antes de desistir.
    if (error && !(await opensAsJpeg(publicUrl))) return null;
    return publicUrl;
  } catch (e) {
    console.error("jpegCopyOfWebp", e);
    return null;
  }
}
