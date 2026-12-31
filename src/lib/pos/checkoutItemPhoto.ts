import { itemPhotoKey, type ItemPhoto } from "./itemPhotoCache";

export interface CheckoutPhotoItem {
  sku?: string | null;
  imageUrl?: string | null;
}

/** Foto por cor/código do PDV; o image_url antigo só entra como reserva. */
export function resolveCheckoutItemPhoto(
  item: CheckoutPhotoItem,
  enabled: boolean,
  getPhoto: (key: string) => ItemPhoto | null,
): ItemPhoto | null {
  const key = itemPhotoKey({ sku: item.sku });
  const colorPhoto = enabled && key ? getPhoto(key) : null;
  if (colorPhoto) return colorPhoto;
  const legacyUrl = (item.imageUrl || "").trim();
  return legacyUrl ? { thumb: legacyUrl, medium: legacyUrl, full: legacyUrl } : null;
}
