import { describe, expect, it } from "vitest";
import { parseEditablePrice, withEditablePrice } from "@/lib/pos/editablePrice";

describe("preço editável do checkout", () => {
  it("aceita o valor digitado com vírgula ou ponto", () => {
    expect(parseEditablePrice("159,99")).toBe(159.99);
    expect(parseEditablePrice("129.99")).toBe(129.99);
    expect(parseEditablePrice("1.299,90")).toBe(1299.9);
    expect(parseEditablePrice("")).toBe(0);
  });

  it("muda só a cópia do carrinho, sem alterar o preço original do catálogo", () => {
    const catalogItem = { id: "produto-1", price: 129.99 };
    const edited = withEditablePrice(catalogItem, "159,99");

    expect(edited.price).toBe(159.99);
    expect(edited.priceText).toBe("159,99");
    expect(catalogItem.price).toBe(129.99);
  });
});
