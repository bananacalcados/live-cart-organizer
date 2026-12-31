import { describe, expect, it, vi } from "vitest";
import { resolveCheckoutItemPhoto } from "@/lib/pos/checkoutItemPhoto";

const photo = { thumb: "thumb", medium: "medium", full: "full" };

describe("foto do produto no checkout do WhatsApp", () => {
  it("busca a foto da cor pelo código do item", () => {
    const getPhoto = vi.fn(() => photo);
    expect(resolveCheckoutItemPhoto({ sku: "7891422944958", imageUrl: null }, true, getPhoto)).toBe(photo);
    expect(getPhoto).toHaveBeenCalledWith("7891422944958");
  });

  it("mantém a imagem antiga quando não existe foto por cor", () => {
    const result = resolveCheckoutItemPhoto({ sku: "SKU-1", imageUrl: "https://img/legacy.jpg" }, true, () => null);
    expect(result).toEqual({ thumb: "https://img/legacy.jpg", medium: "https://img/legacy.jpg", full: "https://img/legacy.jpg" });
  });

  it("não consulta fotos quando o recurso está desligado", () => {
    const getPhoto = vi.fn(() => photo);
    expect(resolveCheckoutItemPhoto({ sku: "SKU-1", imageUrl: null }, false, getPhoto)).toBeNull();
    expect(getPhoto).not.toHaveBeenCalled();
  });
});
