import { describe, expect, it } from "vitest";
import { formatContactPhone, parseContactCards } from "@/lib/chat/contactCard";

describe("cartão de contato recebido", () => {
  it("lê nome e telefones do cartão", () => {
    expect(parseContactCards("👤 Contato: Maria Irmã\n📞 5511987909212")).toEqual([
      { name: "Maria Irmã", phones: ["5511987909212"] },
    ]);
    expect(parseContactCards("👤 Contato: A\n📞 5511987909212\n\n👤 Contato: B")).toEqual([
      { name: "A", phones: ["5511987909212"] },
      { name: "B", phones: [] },
    ]);
  });

  it("não confunde mensagem comum com cartão", () => {
    expect(parseContactCards("[contacts]")).toBeNull();
    expect(parseContactCards("Oi, tudo bem?")).toBeNull();
    expect(parseContactCards("👤 Contato: Ana\nme liga depois")).toBeNull();
  });

  it("mostra o telefone brasileiro formatado", () => {
    expect(formatContactPhone("5511987909212")).toBe("(11) 98790-9212");
    expect(formatContactPhone("351912345678")).toBe("+351912345678");
  });
});
