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

/** Item gravado no pedido: preço da oferta decidido no servidor + marca da oferta. `promo` = não aceita USO de cashback (ganhar, pode). */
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

/** Pedido explícito de sair da lista: descadastra mesmo quando o botão negativo da campanha é só "pular esta vez". */
export function isExplicitOfferOptOut(text: unknown): boolean {
  const v = norm(text);
  return v === "parar" || v === "parar de receber" || v === "nao quero mais receber" || v === "sair" || v === "descadastrar";
}

/** Link da vitrine do número da cliente, com o código de rastreio do disparo quando houver. */
export function offerVitrineUrl(slug: string, size: string | null, code?: string | null): string {
  const q = new URLSearchParams();
  if (size) q.set("n", size);
  if (code && /^[a-z0-9]{6,8}$/.test(code)) { q.set("d", code); q.set("utm_source", "disparo"); }
  const s = q.toString();
  return `${SITE}/pedido/${slug}/vitrine${s ? `?${s}` : ""}`;
}

// ---- Fotos no WhatsApp (opção da campanha por tamanho) ---------------------------------------

/** Lista curta e conservadora: a mensagem inteira precisa ser uma destas. Na dúvida não é aceite e fica para a equipe. */
const TEXTO_QUERO = new Set([
  "sim", "sim quero", "quero", "quero sim", "quero ver", "quero receber", "quero as fotos", "quero ver as fotos",
  "pode mandar", "pode mandar sim", "sim pode mandar", "pode enviar", "pode sim", "manda", "manda sim", "mande", "sim por favor",
]);
const SO_JOINHA = /^(?:\u{1F44D}[\u{1F3FB}-\u{1F3FF}]?\s*)+$/u;

/** Resposta positiva escrita (não é botão). Só "sim/quero/pode mandar/👍" sozinhos; frase maior ou com "não" nunca conta. */
export function classifyOfferText(text: unknown): "quero" | null {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 40) return null;
  if (SO_JOINHA.test(raw)) return "quero";
  const n = norm(raw);
  // "EU QUERO" é a resposta pedida na legenda de cada foto: é pedido de produto para a equipe, nunca novo aceite da campanha.
  if (!n || /\bnao\b/.test(n) || /\beu quero\b/.test(n)) return null;
  return TEXTO_QUERO.has(n) ? "quero" : null;
}

export const offerBrl = (v: unknown) => {
  const [int, dec] = Number(v || 0).toFixed(2).split(".");
  return `R$ ${int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
};

/** Link que abre a vitrine do número dela já com AQUELE produto aberto para comprar (parâmetro que a vitrine já entende). */
export function offerProductUrl(slug: string, size: string | null, productId: string, code?: string | null, testToken?: string | null): string {
  const base = offerVitrineUrl(slug, size, code);
  let url = `${base}${base.includes("?") ? "&" : "?"}p=${encodeURIComponent(productId)}`;
  if (testToken) url += `&t=${encodeURIComponent(testToken)}`;
  return url;
}

const CAP_MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e", "em", "com", "para", "pra", "no", "na", "por", "sem"]);
/** Código de referência no fim do nome: "7373.122", "GO-277", número comprido ou letras+números ("MI603"). Número curto de modelo ("NB 1000", "Vitoria 2") fica. */
const COD_FIM = /^(?=.*\d)(?:[A-Za-z0-9]+[.\-][A-Za-z0-9.\-]+|\d{5,}|[A-Za-z]{1,3}\d{3,})$/;

/**
 * Nome só para a legenda da foto (NÃO usar no pedido nem na vitrine — lá vale offerTitle):
 * sem código de referência no começo/fim, sem o "- 34 - Preto" do fim e sem CAIXA ALTA.
 */
export function offerCaptionTitle(r: Pick<OfferRow, "produto" | "cor" | "tamanho">): string {
  const cor = norm(r.cor), tam = norm(r.tamanho);
  const parts = String(r.produto || "").trim().split(/\s+-\s+/);
  // Tira do fim os pedaços que são só cor e/ou número ("- 34 - Preto", "- Caramelo 34", "- 35 / Marfim").
  while (parts.length > 1) {
    const seg = norm(parts[parts.length - 1]);
    const tokens = seg.split(" ").filter(Boolean);
    let rest = ` ${seg} `;
    if (cor) rest = rest.replace(` ${cor} `, " ");
    if (tam) rest = rest.replace(` ${tam} `, " ");
    const soVariante = !rest.trim() || /^\d{2}$/.test(seg) || (!!tam && tokens.includes(tam) && tokens.length <= 4);
    if (!soVariante) break;
    parts.pop();
  }
  let words = parts.join(" - ").replace(/^[\s\-]+|[\s\-]+$/g, "").split(/\s+/).filter(Boolean);
  // Código no começo: a primeira palavra com número ("7373.122", "43759258", "MI603", "GO-277"), se sobrar nome depois.
  if (words.length > 1 && /\d/.test(words[0])) words = words.slice(1);
  if (words.length > 1 && COD_FIM.test(words[words.length - 1])) words = words.slice(0, -1);
  words = words.map((w) => w.replace(/^-+|-+$/g, "")).filter(Boolean);
  const out = words.map((w, i) => {
    const low = w.toLocaleLowerCase("pt-BR"), up = w.toLocaleUpperCase("pt-BR");
    if (i > 0 && CAP_MINUSCULAS.has(low)) return low;
    if (w !== up) return w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1); // já está em formato normal
    if (w.replace(/[^\p{L}]/gu, "").length <= 2) return up; // sigla curta: NB, B, M
    return up.charAt(0) + low.slice(1);
  });
  return out.join(" ") || "Produto";
}

/** Legenda da foto, curta e sem link: nome limpo, cor e número, "de/por" e a chamada para responder na foto. Sem desconto real, só o preço. */
export function offerPhotoCaption(r: Pick<OfferRow, "produto" | "cor" | "tamanho" | "preco_cheio" | "preco_oferta">): string {
  const cheio = Number(r.preco_cheio), oferta = Number(r.preco_oferta);
  const detalhe = [String(r.cor || "").trim(), r.tamanho ? `nº ${String(r.tamanho).trim()}` : ""].filter(Boolean).join(" · ");
  const preco = cheio > oferta ? `De ~${offerBrl(cheio)}~ por *${offerBrl(oferta)}* 🔥` : `Por *${offerBrl(oferta)}*`;
  return [`*${offerCaptionTitle(r)}*`, detalhe, preco].filter(Boolean).join("\n") + "\n\nGostou? Responde *EU QUERO* nessa foto 💛";
}

/** Só segue com o envio enquanto a conversa aberta pela resposta dela está dentro das 24h (margem de 1h). */
export const offerWindowOpen = (incomingAtIso: unknown, nowMs: number) => {
  const t = Date.parse(String(incomingAtIso || ""));
  return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t < 23 * 3600 * 1000;
};

/** Mensagem que fecha o envio das fotos, com o link "ver todos" (a prévia da tela usa o mesmo texto). */
export const offerPhotosClosing = (size: string | null, allUrl: string) =>
  `Esses são alguns pares do seu número (${size}) com desconto 😍 O preço vale enquanto durar o lote.\n\nVer todos: ${allUrl}`;

/** Mensagem só com o link (sem fotos); a prévia da tela usa o mesmo texto. */
export const offerLinkMessage = (size: string | null, allUrl: string) =>
  `Oba! 😍 Separei as ofertas do seu número (${size}):\n${allUrl}\n\nSe você calça outro número, é só trocar lá na página.`;

// ---- Lançamentos (campanha por tamanho, assunto "lançamento") ------------------------------------

/** Mensagem que fecha as fotos de lançamento. Preço cheio, sem vitrine de oferta; o link "ver todos" só aparece se a campanha tiver um. */
export const launchPhotosClosing = (size: string | null, allUrl?: string | null) =>
  `Esses são os lançamentos que chegaram no seu número (${size}) 😍\n\nGostou de algum? Responde *EU QUERO* na foto que a gente te atende.`
  + (allUrl && /^https:\/\/\S+$/.test(allUrl) ? `\n\nVer todos: ${allUrl}` : "");

/** O texto fixo cita um número de calçado (33 a 44)? Preço ("39,90") e link não contam. Mesma regra do servidor ao salvar. */
export function mentionsShoeSize(text: unknown): boolean {
  const s = String(text ?? "");
  if (/https?:\/\//i.test(s) || s === "{{link_vitrine}}") return false;
  return /(^|[^0-9])(3[3-9]|4[0-4])([^0-9]|$)/.test(s.replace(/[0-9]+[.,][0-9]+/g, " "));
}
