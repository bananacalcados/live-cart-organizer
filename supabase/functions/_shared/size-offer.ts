// Ofertas por tamanho — regras puras usadas pela vitrine pública (live-catalog-public),
// pelo carrinho e pelos botões do template. O preço sempre vem do servidor (oferta do dia),
// nunca do navegador; o item gravado no pedido leva a marca `size_offer`.

export const OFFER_VARIANT_PREFIX = "oferta:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE = "https://checkout.bananacalcados.com.br";

export interface OfferRow {
  product_id: string;
  master_id?: string | null;
  sku?: string | null;
  produto: string;
  cor?: string | null;
  tamanho?: string | null;
  preco_cheio: number;
  preco_oferta: number;
  desconto_pct?: number | null;
  regra?: string | null;
  snapshot_date?: string | null;
  pares_restantes: number;
  imagem?: string | null;
  manual?: boolean | null;
}

/** Numeração de calçado com dois dígitos (17 a 49); qualquer outra coisa é ignorada. */
export function cleanOfferSize(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!/^\d{2}$/.test(s)) return null;
  const n = Number(s);
  return n >= 17 && n <= 49 ? s : null;
}

export const offerVariantId = (productId: string) => `${OFFER_VARIANT_PREFIX}${productId}`;

export function parseOfferVariantId(vid: unknown): string | null {
  const s = String(vid ?? "");
  if (!s.startsWith(OFFER_VARIANT_PREFIX)) return null;
  const id = s.slice(OFFER_VARIANT_PREFIX.length);
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}

/** Numeração dentro do título de uma variação do catálogo do evento ("Preto / 36"). */
export function variantSize(title: unknown): string | null {
  const parts = String(title ?? "").split("/").map((x) => x.trim()).filter(Boolean);
  return parts.find((x) => /^\d{2}$/.test(x)) || null;
}

/** Nome sem o "- Cor 36" que o cadastro do estoque repete no fim. */
export function offerTitle(r: Pick<OfferRow, "produto" | "cor" | "tamanho">): string {
  let t = String(r.produto || "").trim();
  const tail = [r.cor, r.tamanho].map((x) => String(x || "").trim()).filter(Boolean).join(" ");
  if (tail && t.toLowerCase().endsWith(` - ${tail}`.toLowerCase())) t = t.slice(0, t.length - tail.length - 3).trim();
  return t || "Produto";
}

export const offerVariantTitle = (r: Pick<OfferRow, "cor" | "tamanho">) =>
  [r.cor, r.tamanho].map((x) => String(x || "").trim()).filter(Boolean).join(" / ") || "Único";

/** Item da oferta no formato que a página da vitrine já entende. */
export function mapOfferCatalogItem(r: OfferRow) {
  const left = Math.max(0, Math.floor(Number(r.pares_restantes || 0)));
  const image = r.imagem || null;
  return {
    id: r.product_id,
    shopify_product_id: offerVariantId(r.product_id),
    erp_master_id: r.master_id || null,
    title: offerTitle(r),
    image_url: image,
    images: image ? [image] : [],
    original_price: Number(r.preco_cheio),
    offer_price: Number(r.preco_oferta),
    allow_cashback: false,
    variants: [{ variant_id: offerVariantId(r.product_id), title: offerVariantTitle(r), image, available: left > 0 }],
    sold_out: left <= 0,
    size_offer: { discount_pct: Number(r.desconto_pct || 0), left },
  };
}

/** Item gravado no pedido: preço da oferta decidido no servidor + marca da oferta. Nunca gera cashback (promo). */
export function buildOfferOrderItem(r: OfferRow, quantity: number, nowIso: string) {
  return {
    id: `oferta-${r.product_id}`,
    shopifyId: "",
    sku: r.sku || null,
    ...(r.master_id ? { erp_master_id: r.master_id } : {}),
    pos_product_id: r.product_id,
    title: offerTitle(r),
    variant: offerVariantTitle(r),
    price: Number(r.preco_oferta),
    basePrice: Number(r.preco_cheio),
    quantity: Math.max(1, Math.floor(quantity)),
    image: r.imagem || null,
    promo: true,
    size_offer: {
      product_id: r.product_id,
      ativa: true,
      preco_oferta: Number(r.preco_oferta),
      preco_cheio: Number(r.preco_cheio),
      desconto_pct: Number(r.desconto_pct || 0),
      regra: r.regra || null,
      snapshot_date: r.snapshot_date || null,
      manual: !!r.manual,
      em: nowIso,
    },
  };
}

const norm = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^a-z0-9: ]+/g, " ").replace(/\s+/g, " ").trim();

const QUERO = new Set(["quero receber", "quero receber ofertas", "quero ver as ofertas", "quero ver", "sim quero receber", "sim quero"]);
const NAO_QUERO = new Set(["nao quero receber", "nao quero", "nao quero mais receber", "nao quero ofertas", "parar de receber"]);

/**
 * Botão de resposta rápida do template de ofertas. Aceita o payload próprio (bco:quero / bco:nao)
 * ou, sem payload definido (a Meta devolve o texto do botão), o texto exato do botão.
 */
export function classifyOfferButton(text: unknown, payload: unknown): "quero" | "nao_quero" | null {
  const p = norm(payload);
  if (p.startsWith("bco:quero")) return "quero";
  if (p.startsWith("bco:nao")) return "nao_quero";
  for (const v of [p, norm(text)]) {
    if (QUERO.has(v)) return "quero";
    if (NAO_QUERO.has(v)) return "nao_quero";
  }
  return null;
}

/** Link da vitrine do número da cliente, com o código de rastreio do disparo quando houver. */
export function offerVitrineUrl(slug: string, size: string | null, code?: string | null): string {
  const q = new URLSearchParams();
  if (size) q.set("n", size);
  if (code && /^[a-z0-9]{6,8}$/.test(code)) { q.set("d", code); q.set("utm_source", "disparo"); }
  const s = q.toString();
  return `${SITE}/pedido/${slug}/vitrine${s ? `?${s}` : ""}`;
}

/**
 * Cashback usado em pedido com item de oferta: `base` é o valor dos itens com direito (normais + ofertas de até 10%)
 * e `teto` o máximo que pode ser abatido sem deixar item de oferta abaixo do custo. Compra mínima vale sobre a base.
 */
export function offerCashbackAmount(coupon: { cashback_amount: number; min_purchase?: number | null } | null, base: number, teto: number): number {
  const value = Number(coupon?.cashback_amount) || 0;
  if (value <= 0 || !(base > 0) || base < Number(coupon?.min_purchase || 0)) return 0;
  return Math.max(0, Math.round(Math.min(value, base, teto) * 100) / 100);
}
