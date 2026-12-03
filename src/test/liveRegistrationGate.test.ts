import { describe, expect, it } from "vitest";
import { hasProductQuantityIncrease, productQuantity } from "@/lib/liveRegistrationGate";
import type { DbOrderProduct } from "@/types/database";
import { mergeProducts } from "@/lib/liveCodeOrder";

const item = (quantity: number, id = "produto-1"): DbOrderProduct => ({
  id,
  shopifyId: id,
  title: "Produto",
  variant: "Preto / 38",
  price: 100,
  quantity,
});

describe("trava de cadastro incompleto", () => {
  it("bloqueia somente quando a quantidade total aumenta", () => {
    expect(hasProductQuantityIncrease([item(1)], [item(2)])).toBe(true);
    expect(hasProductQuantityIncrease([], [item(1)])).toBe(true);
    expect(hasProductQuantityIncrease([item(2)], [item(1)])).toBe(false);
    expect(hasProductQuantityIncrease([item(1)], [item(1)])).toBe(false);
  });

  it("permite remover ou trocar um item sem confundir com acréscimo", () => {
    expect(hasProductQuantityIncrease([item(1)], [item(1, "produto-2")])).toBe(false);
    expect(hasProductQuantityIncrease([item(1), item(1, "produto-2")], [item(1)])).toBe(false);
  });

  it("soma quantidades e usa 1 quando a quantidade é inválida", () => {
    expect(productQuantity([item(2), item(3)])).toBe(5);
    expect(productQuantity([{ ...item(1), quantity: Number.NaN }])).toBe(1);
  });

  it("junta todos os itens numa única gravação para a exceção valer pela ação inteira", () => {
    const merged = mergeProducts([item(1)], [item(2), item(1, "produto-2")]);
    expect(merged).toHaveLength(2);
    expect(merged[0].quantity).toBe(3);
    expect(merged[1].quantity).toBe(1);
  });
});
