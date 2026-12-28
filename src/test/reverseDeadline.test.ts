import { describe, it, expect } from "vitest";
import { firstReverseDeadline, reverseWhatsAppText } from "@/components/pos/POSWhatsAppReverseDialog";
describe("prazo da reversa reemitida", () => {
  const all = [
    { codigo_objeto: "AP1", valid_until: "2026-11-11", created_at: "2026-11-04T18:00:00Z", sale_id: "s1" },
    { codigo_objeto: "AP2", valid_until: "2026-11-13", created_at: "2026-11-06T15:28:00Z", sale_id: "s1" },
  ];
  it("usa o prazo do primeiro código", () => expect(firstReverseDeadline(all, all[1], "2026-11-06")).toBe("2026-11-11"));
  it("primeiro código mantém o próprio prazo", () => expect(firstReverseDeadline([all[1]], all[1], "2026-11-06")).toBe("2026-11-13"));
  it("mensagem reemitida não promete 7 dias a partir de hoje", () => {
    const t = reverseWhatsAppText("AP2", "troca", "11/11/2026", true);
    expect(t).toContain("até 11/11/2026"); expect(t).not.toContain("a partir de hoje");
  });
  // Larissa (26/12): reversa antiga de OUTRO pedido (até 16/11) aparecia como prazo do código novo.
  const larissa = [
    { codigo_objeto: "AP717376554BR", valid_until: "2026-11-16", created_at: "2026-11-09T18:01:27Z", sale_id: "antigo" },
    { codigo_objeto: "AE351282480BR", valid_until: "2027-01-02", created_at: "2026-12-26T19:54:28Z", sale_id: "novo" },
  ];
  it("reversa antiga de outro pedido não define o prazo", () => expect(firstReverseDeadline(larissa, larissa[1], "2026-12-26")).toBe("2027-01-02"));
  it("primeiro prazo já vencido não é mostrado: vale o do código novo", () => expect(firstReverseDeadline(all, all[1], "2026-11-12")).toBe("2026-11-13"));
  it("sem nenhuma data futura, a mensagem sai sem data", () => {
    expect(firstReverseDeadline(all, all[1], "2026-12-01")).toBeNull();
    expect(reverseWhatsAppText("AP2", "troca", undefined, false)).not.toContain("(até");
  });
});
