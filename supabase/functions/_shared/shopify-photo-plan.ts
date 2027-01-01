// Plano puro do envio das fotos por cor para a Shopify: só ACRESCENTA fotos que
// ainda não foram para aquele anúncio e só marca a foto em variações sem imagem.
export type PhotoRow = {
  id: string; color_key: string; url_full: string | null; url_medium: string | null;
  position: number | null; created_at: string | null; shopify_sent_product_id: string | null;
  /** 'shopify' = foto que veio do próprio anúncio na importação. */
  source?: string | null;
};
export type LocalVariant = { color: string | null; shopify_variant_id: string | null };
export type ColorCode = { color: string | null; color_key: string | null };
export type ShopVariant = { id: string; hasMedia: boolean };

export const MAX_PHOTOS_PER_RUN = 100;
export const MAX_PRODUCT_MEDIA = 250;

const strip = (value: unknown) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const norm = (value: unknown) => strip(value).replace(/\s+/g, " ").trim().toLowerCase();

/** Mesma regra de src/lib/productPhotos.ts (colorSlug). */
export function photoColorSlug(colorKey?: string | null, label?: string | null): string {
  const src = (colorKey && colorKey.trim()) || (label && label.trim()) || "";
  const slug = strip(src).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-")
    .replace(/^[-_]+/, "").slice(0, 60).replace(/-+$/, "");
  return slug || "sem-cor";
}

const photoUrl = (photo: PhotoRow) => photo.url_full || photo.url_medium || "";

export function buildPhotoPlan(input: {
  photos: PhotoRow[]; variants: LocalVariant[]; codes: ColorCode[];
  productId: string; productName: string; shopVariants: ShopVariant[]; existingMedia: number;
}) {
  const keyOf = (color: string | null) => {
    const code = input.codes.find((row) => norm(row.color) === norm(color));
    return photoColorSlug(code?.color_key, color);
  };
  const order = ["geral"];
  const labels = new Map<string, string>();
  for (const variant of input.variants) {
    if (!variant.color) continue;
    const key = keyOf(variant.color);
    if (!order.includes(key)) order.push(key);
    if (!labels.has(key)) labels.set(key, variant.color.replace(/\s+/g, " ").trim());
  }
  const rank = (key: string) => { const index = order.indexOf(key); return index < 0 ? order.length : index; };
  const sorted = input.photos.filter((photo) => photoUrl(photo)).sort((a, b) =>
    rank(a.color_key) - rank(b.color_key) || a.color_key.localeCompare(b.color_key) ||
    (a.position ?? 0) - (b.position ?? 0) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));

  // Foto importada da Shopify já está no anúncio: reenviar duplicaria a galeria.
  // Só volta a subir quando o anúncio está sem nenhuma foto (anúncio recriado).
  const alreadyOnListing = (photo: PhotoRow) => photo.source === "shopify" && input.existingMedia > 0;
  const pending = sorted.filter((photo) => photo.shopify_sent_product_id !== input.productId && !alreadyOnListing(photo));
  const room = Math.max(0, MAX_PRODUCT_MEDIA - input.existingMedia);
  const batch = pending.slice(0, Math.min(MAX_PHOTOS_PER_RUN, room));
  const batchIds = new Set(batch.map((photo) => photo.id));

  const firstByKey = new Map<string, PhotoRow>();
  for (const photo of sorted) if (!firstByKey.has(photo.color_key)) firstByKey.set(photo.color_key, photo);
  const shop = new Map(input.shopVariants.map((variant) => [variant.id, variant]));
  const variantTargets: { id: string; mediaSrc: string[]; photoId: string }[] = [];
  for (const variant of input.variants) {
    if (!variant.shopify_variant_id || !variant.color) continue;
    const gid = `gid://shopify/ProductVariant/${variant.shopify_variant_id}`;
    const remote = shop.get(gid);
    if (!remote || remote.hasMedia) continue;
    const first = firstByKey.get(keyOf(variant.color));
    if (!first || !batchIds.has(first.id)) continue;
    if (variantTargets.some((target) => target.id === gid)) continue;
    variantTargets.push({ id: gid, mediaSrc: [photoUrl(first)], photoId: first.id });
  }

  const byColor: Record<string, number> = {};
  for (const photo of batch) {
    const label = labels.get(photo.color_key) || (photo.color_key === "geral" ? "Geral" : photo.color_key);
    byColor[label] = (byColor[label] || 0) + 1;
  }
  return { batch, variantTargets, byColor, remaining: pending.length - batch.length, full: room === 0 && pending.length > 0, labels };
}

/** Entrada de mídia da Shopify para as fotos escolhidas (uma por endereço). */
export function mediaInputs(photos: PhotoRow[], productName: string, labels: Map<string, string>) {
  const seen = new Set<string>();
  const media: { originalSource: string; mediaContentType: "IMAGE"; alt: string }[] = [];
  for (const photo of photos) {
    const url = photoUrl(photo);
    if (seen.has(url)) continue;
    seen.add(url);
    const label = labels.get(photo.color_key);
    media.push({ originalSource: url, mediaContentType: "IMAGE", alt: label ? `${productName} - ${label}` : productName });
  }
  return media;
}
