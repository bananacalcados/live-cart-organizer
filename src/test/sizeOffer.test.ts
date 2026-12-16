import { describe, expect, it } from "vitest";
import {
  buildOfferOrderItem, classifyOfferButton, cleanOfferSize, mapOfferCatalogItem, offerTitle, offerVariantId,
  offerVitrineUrl, parseOfferVariantId, variantSize,
} from "../../supabase/functions/_shared/size-offer";

const PID = "0b1e7a52-3c5d-4f6a-8b9c-0d1e2f3a4b5c";
const row = {
  product_id: PID, master_id: "11111111-2222-3333-4444-555555555555", sku: "7895271400733",
  produto: "TENIS FEMININO NEW BALANCE 9060 BEATRIZ - Preto Amendoa 36", cor: "Preto Amendoa", tamanho: "36",
  preco_cheio: 459.99, preco_oferta: 367.99, desconto_pct: 20, regra: "lote_parado", snapshot_date: "2026-12-17",
  pares_restantes: 1, imagem: "https://fotos.servidorbanana.com/x.jpg", manual: false,
};

describe("ofertas por tamanho", () => {
  it("lote de 1 par entra na vitrine com de/por e último par", () => {
    const p = mapOfferCatalogItem(row);
    expect(p.original_price).toBe(459.99);
    expect(p.offer_price).toBe(367.99);
    expect(p.sold_out).toBe(false);
    expect(p.variants).toEqual([{ variant_id: offerVariantId(PID), title: "Preto Amendoa / 36", image: row.imagem, available: true }]);
    expect(p.size_offer).toEqual({ discount_pct: 20, left: 1 });
    expect(p.title).toBe("TENIS FEMININO NEW BALANCE 9060 BEATRIZ");
  });

  it("lote esgotado aparece como indisponível", () => {
    const p = mapOfferCatalogItem({ ...row, pares_restantes: 0 });
    expect(p.sold_out).toBe(true);
    expect(p.variants[0].available).toBe(false);
  });

  it("item do pedido leva o preço da oferta do servidor, a marca da oferta e não gera cashback", () => {
    const item = buildOfferOrderItem(row, 1, "2026-12-17T12:00:00.000Z");
    expect(item.price).toBe(367.99);
    expect(item.basePrice).toBe(459.99);
    expect(item.promo).toBe(true);
    expect(item.sku).toBe("7895271400733");
    expect("catalog_product_id" in item).toBe(false);
    expect(item.size_offer).toMatchObject({ product_id: PID, snapshot_date: "2026-12-17", regra: "lote_parado", desconto_pct: 20, ativa: true });
  });

  it("só aceita variação de oferta com identificador válido", () => {
    expect(parseOfferVariantId(offerVariantId(PID))).toBe(PID);
    expect(parseOfferVariantId("gid://shopify/ProductVariant/1")).toBeNull();
    expect(parseOfferVariantId("oferta:123")).toBeNull();
  });

  it("número da cliente: dois dígitos de calçado", () => {
    expect(cleanOfferSize("36")).toBe("36");
    expect(cleanOfferSize(" 37 ")).toBe("37");
    expect(cleanOfferSize("35/36")).toBeNull();
    expect(cleanOfferSize("P")).toBeNull();
    expect(cleanOfferSize("99")).toBeNull();
    expect(variantSize("Preto / 36")).toBe("36");
    expect(variantSize("Único")).toBeNull();
  });

  it("botão não quero vale como descadastro e botão quero pede o link", () => {
    expect(classifyOfferButton("Não quero receber", null)).toBe("nao_quero");
    expect(classifyOfferButton("Não quero receber", "Não quero receber")).toBe("nao_quero");
    expect(classifyOfferButton("Quero receber", "Quero receber")).toBe("quero");
    expect(classifyOfferButton("qualquer texto", "bco:quero")).toBe("quero");
    expect(classifyOfferButton("qualquer texto", "bco:nao")).toBe("nao_quero");
  });

  it("botões de outros templates e do carrossel não são tratados como oferta", () => {
    expect(classifyOfferButton("Quero Esse", "bcq:abc:0")).toBeNull();
    expect(classifyOfferButton("Sim", null)).toBeNull();
    expect(classifyOfferButton("Quero receber o link do grupo", null)).toBeNull();
  });

  it("link da vitrine leva o número e o código de rastreio", () => {
    expect(offerVitrineUrl("ofertas-36", "36", "abc123")).toBe("https://checkout.bananacalcados.com.br/pedido/ofertas-36/vitrine?n=36&d=abc123&utm_source=disparo");
    expect(offerVitrineUrl("ofertas-36", "36", null)).toBe("https://checkout.bananacalcados.com.br/pedido/ofertas-36/vitrine?n=36");
    expect(offerVitrineUrl("ofertas-36", "36", "CÓDIGO!")).toBe("https://checkout.bananacalcados.com.br/pedido/ofertas-36/vitrine?n=36");
  });

  it("nome do produto sem a cor e o número repetidos", () => {
    expect(offerTitle({ produto: "G824 SANDALIA GUARUJA - Preto 36", cor: "Preto", tamanho: "36" })).toBe("G824 SANDALIA GUARUJA");
    expect(offerTitle({ produto: "Bolsa Tiracolo", cor: null, tamanho: null })).toBe("Bolsa Tiracolo");
  });
});
