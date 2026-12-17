import { describe, expect, it } from "vitest";
import { offerPixDisplayAmount } from "@/lib/checkout/offerPixDisplay";

describe("valor do Pix exibido no checkout para pedido com oferta por tamanho", () => {
  it("pedido normal não recebe valor do servidor e fica na conta de sempre", () => {
    expect(offerPixDisplayAmount(null, 200)).toBeUndefined();
    expect(offerPixDisplayAmount(undefined, 200)).toBeUndefined();
  });
  it("oferta acima de 10%: o Pix exibido é o total, sem desconto extra", () => {
    expect(offerPixDisplayAmount({ total: 200, pix_total: 200 }, 200)).toBe(200);
  });
  it("pedido misto: mostra exatamente o valor que o servidor vai cobrar", () => {
    expect(offerPixDisplayAmount({ total: 200, pix_total: 195 }, 200)).toBe(195);
  });
  it("total da tela diferente do servidor (prêmio/frete): não promete desconto", () => {
    expect(offerPixDisplayAmount({ total: 200, pix_total: 195 }, 180)).toBe(180);
  });
});
