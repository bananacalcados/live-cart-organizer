import { describe, expect, it } from "vitest";
import { cardExpiryProblem, isCardNumberPlausible, maskCardExpiry } from "@/lib/formatMasks";

const hoje = new Date(2026, 11, 23); // 23/12/2026

describe("validade do cartão no checkout", () => {
  it("ano com 4 dígitos (preenchimento automático) vira MM/AA, não 2020", () => {
    expect(maskCardExpiry("12/2034")).toBe("12/34");
    expect(maskCardExpiry("122034")).toBe("12/34");
    expect(cardExpiryProblem("12/2034", hoje)).toBeNull();
  });
  it("digitação normal MM/AA continua igual", () => {
    expect(maskCardExpiry("0633")).toBe("06/33");
    expect(maskCardExpiry("06339")).toBe("06/33");
    expect(maskCardExpiry("12")).toBe("12");
  });
  it("barra cartão vencido e aceita o mês atual", () => {
    expect(cardExpiryProblem("12/20", hoje)).toBe("expired");
    expect(cardExpiryProblem("11/26", hoje)).toBe("expired");
    expect(cardExpiryProblem("12/26", hoje)).toBeNull();
    expect(cardExpiryProblem("13/30", hoje)).toBe("invalid");
    expect(cardExpiryProblem("12/2", hoje)).toBe("invalid");
  });
});

describe("número do cartão no checkout", () => {
  it("aceita números reais de teste das bandeiras", () => {
    for (const n of ["4111 1111 1111 1111", "5555555555554444", "378282246310005", "6362970000457013"]) {
      expect(isCardNumberPlausible(n)).toBe(true);
    }
  });
  it("recusa um dígito trocado ou número incompleto", () => {
    expect(isCardNumberPlausible("4111 1111 1111 1112")).toBe(false);
    expect(isCardNumberPlausible("4111 1111 1111")).toBe(false);
  });
});
