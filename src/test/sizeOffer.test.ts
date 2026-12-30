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

import { classifyOfferText, offerCaptionTitle, offerPhotoCaption, offerProductUrl, offerWindowOpen } from "../../supabase/functions/_shared/size-offer";

describe("ofertas por tamanho — fotos no WhatsApp", () => {
  it("resposta escrita: só sim/quero/pode mandar/👍 sozinhos contam", () => {
    for (const t of ["sim", "Sim!", "QUERO", "quero sim 😍", "Pode mandar", "pode mandar sim", "manda", "👍", "👍🏽"]) expect(classifyOfferText(t)).toBe("quero");
    for (const t of ["", "não", "nao quero", "sim, mas não agora", "quero saber do meu pedido", "ok", "oi", "quanto custa?", "pode", "😍", "sim ".repeat(20)]) expect(classifyOfferText(t)).toBeNull();
  });

  it("EU QUERO na foto é pedido para a equipe, nunca novo aceite da campanha", () => {
    for (const t of ["EU QUERO", "eu quero", "Eu quero!", "eu quero 😍", "Eu quero sim", "sim eu quero"]) expect(classifyOfferText(t)).toBeNull();
  });

  it("nome da legenda: sem código, sem cor/número no fim e sem caixa alta", () => {
    const t = (produto: string, cor: string | null, tamanho: string | null) => offerCaptionTitle({ produto, cor, tamanho });
    expect(t("7373.122 SAPATO FEMININO MODARE ESTER - 34 - Preto", "Preto", "34")).toBe("Sapato Feminino Modare Ester");
    expect(t("43759258 -TENIS OLYMPIKUS CITRUS - 34 - Arenito", "Arenito", "34")).toBe("Tenis Olympikus Citrus");
    expect(t("MI603 BOTA MISSISSIPI ALANA - 34", null, "34")).toBe("Bota Mississipi Alana");
    expect(t("7211.104 TAMANCO FEMININO MODARE MARINA - Caramelo 34", "Caramelo", "34")).toBe("Tamanco Feminino Modare Marina");
    expect(t("7211.104 TAMANCO FEMININO MODARE MARINA - Caramelo 34", null, "34")).toBe("Tamanco Feminino Modare Marina");
    expect(t("626053 SANDALIA DE SALTO FEMININO ULTRACONFORTO THALIA - Off White - 36", "Off White", "36")).toBe("Sandalia de Salto Feminino Ultraconforto Thalia");
    expect(t("BOTA FEMININA ULTRACONFORTO COURO NAPA GALBANI - 35 / Marfim", "Marfim", "35")).toBe("Bota Feminina Ultraconforto Couro Napa Galbani");
    expect(t("TÊNIS IMPORTADO NB 1000 BIANCA", "Preto", "34")).toBe("Tênis Importado NB 1000 Bianca");
    expect(t("7401.104 TENIS ULTRACONFORTO MODARE VITORIA 2 - Avelã 38", "Avela", "38")).toBe("Tenis Ultraconforto Modare Vitoria 2");
    expect(t("Tênis Importado Slip On Super Star Adidas - Marrom 34", "Marrom", "34")).toBe("Tênis Importado Slip On Super Star Adidas");
    expect(t("SANDÁLIA FEMININA GIZELE GEOMÉTRICO 5469.138", null, null)).toBe("Sandália Feminina Gizele Geométrico");
    expect(t("", null, null)).toBe("Produto");
    // o nome do pedido/vitrine não muda
    expect(offerTitle({ produto: "7373.122 SAPATO FEMININO MODARE ESTER - Preto 34", cor: "Preto", tamanho: "34" })).toBe("7373.122 SAPATO FEMININO MODARE ESTER");
  });

  it("legenda curta, sem link: nome limpo, cor · número, de/por e EU QUERO", () => {
    const c = offerPhotoCaption({ produto: "7373.122 SAPATO MODARE ESTER - 34 - Preto", cor: "Preto", tamanho: "34", preco_cheio: 199.99, preco_oferta: 100 });
    expect(c).toBe("*Sapato Modare Ester*\nPreto · nº 34\nDe ~R$ 199,99~ por *R$ 100,00* 🔥\n\nGostou? Responde *EU QUERO* nessa foto 💛");
    expect(c).not.toMatch(/https?:|Comprar/);
  });

  it("sem desconto real não inventa preço riscado; teste leva o código do teste", () => {
    const c = offerPhotoCaption({ produto: "TENIS X", cor: null, tamanho: "34", preco_cheio: 100, preco_oferta: 100 });
    expect(c).toBe("*Tenis X*\nnº 34\nPor *R$ 100,00*\n\nGostou? Responde *EU QUERO* nessa foto 💛");
    expect(c).not.toContain("~");
    expect(offerProductUrl("s", "34", PID, null, "tok")).toBe(`https://checkout.bananacalcados.com.br/pedido/s/vitrine?n=34&p=${PID}&t=tok`);
  });

  it("só envia dentro da conversa aberta pela resposta dela", () => {
    const now = Date.parse("2026-12-17T18:00:00Z");
    expect(offerWindowOpen("2026-12-17T17:59:00Z", now)).toBe(true);
    expect(offerWindowOpen("2026-12-16T18:30:00Z", now)).toBe(false);
    expect(offerWindowOpen(null, now)).toBe(false);
  });
});

import { isExplicitOfferOptOut } from "../../supabase/functions/_shared/size-offer";

describe("botão negativo da campanha", () => {
  it("só pedido explícito de sair descadastra; 'não, obrigado' é só não querer desta vez", () => {
    expect(isExplicitOfferOptOut("PARAR")).toBe(true);
    expect(isExplicitOfferOptOut("Não quero mais receber")).toBe(true);
    expect(isExplicitOfferOptOut("Parar de receber")).toBe(true);
    expect(isExplicitOfferOptOut("Nao, obrigado")).toBe(false);
    expect(isExplicitOfferOptOut("Não quero receber")).toBe(false);
    expect(isExplicitOfferOptOut("")).toBe(false);
  });
});
