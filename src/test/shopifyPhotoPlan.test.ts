import { describe, expect, it } from "vitest";
import { buildPhotoPlan, mediaInputs, type PhotoRow } from "../../supabase/functions/_shared/shopify-photo-plan";

const photo = (id: string, color_key: string, position: number, sent: string | null = null): PhotoRow => ({
  id, color_key, url_full: `https://fotos.exemplo/${id}_g.webp`, url_medium: null, position, created_at: "2026-11-26", shopify_sent_product_id: sent,
});
const variants = [
  { color: "Nude", shopify_variant_id: "1" }, { color: "Nude", shopify_variant_id: "2" },
  { color: "Preto", shopify_variant_id: "3" },
];
const codes = [{ color: "Nude", color_key: "nude" }, { color: "Preto", color_key: "preto" }];
const gid = (n: string) => `gid://shopify/ProductVariant/${n}`;
const run = (photos: PhotoRow[], shopVariants = ["1", "2", "3"].map((n) => ({ id: gid(n), hasMedia: false })), existingMedia = 0) =>
  buildPhotoPlan({ photos, variants, codes, productId: "999", productName: "Tamanco", shopVariants, existingMedia });

describe("fotos por cor para a Shopify", () => {
  it("envia só as fotos que ainda não foram para este anúncio, na ordem das cores", () => {
    const plan = run([photo("p2", "preto", 0), photo("n2", "nude", 1), photo("n1", "nude", 0), photo("velha", "nude", 2, "999"), photo("outro", "preto", 1, "111")]);
    expect(plan.batch.map((p) => p.id)).toEqual(["n1", "n2", "p2", "outro"]);
    expect(plan.byColor).toEqual({ Nude: 2, Preto: 2 });
  });

  it("liga a primeira foto da cor só às variações sem imagem", () => {
    const plan = run([photo("n1", "nude", 0), photo("p1", "preto", 0)],
      [{ id: gid("1"), hasMedia: true }, { id: gid("2"), hasMedia: false }, { id: gid("3"), hasMedia: false }]);
    expect(plan.variantTargets).toEqual([
      { id: gid("2"), mediaSrc: ["https://fotos.exemplo/n1_g.webp"], photoId: "n1" },
      { id: gid("3"), mediaSrc: ["https://fotos.exemplo/p1_g.webp"], photoId: "p1" },
    ]);
  });

  it("não liga variação quando a primeira foto da cor já foi enviada antes", () => {
    const plan = run([photo("n1", "nude", 0, "999"), photo("n2", "nude", 1)]);
    expect(plan.batch.map((p) => p.id)).toEqual(["n2"]);
    expect(plan.variantTargets).toEqual([]);
  });

  it("respeita o limite de 250 fotos do anúncio", () => {
    expect(run([photo("n1", "nude", 0), photo("n2", "nude", 1)], undefined, 249).batch).toHaveLength(1);
    const full = run([photo("n1", "nude", 0)], undefined, 250);
    expect(full.batch).toHaveLength(0);
    expect(full.full).toBe(true);
  });

  it("monta a foto com o nome do produto e da cor, sem repetir endereço", () => {
    const plan = run([photo("n1", "nude", 0), photo("g1", "geral", 0)]);
    const media = mediaInputs([...plan.batch, plan.batch[0]], "Tamanco", plan.labels);
    expect(media).toEqual([
      { originalSource: "https://fotos.exemplo/g1_g.webp", mediaContentType: "IMAGE", alt: "Tamanco" },
      { originalSource: "https://fotos.exemplo/n1_g.webp", mediaContentType: "IMAGE", alt: "Tamanco - Nude" },
    ]);
  });

  it("não reenvia foto que veio do próprio anúncio; só as novas do cadastro", () => {
    const fromShop = (id: string, key: string): PhotoRow => ({ ...photo(id, key, 0), source: "shopify" });
    const photos = [fromShop("s1", "geral"), fromShop("s2", "nude"), { ...photo("n9", "nude", 1), source: "upload" }, { ...photo("ia1", "preto", 0), source: "ia" }];
    expect(run(photos, undefined, 2).batch.map((p) => p.id)).toEqual(["n9", "ia1"]);
    // Anúncio recriado, sem nenhuma foto: as importadas voltam a subir
    expect(run(photos, undefined, 0).batch.map((p) => p.id)).toEqual(["s1", "s2", "n9", "ia1"]);
  });
});
