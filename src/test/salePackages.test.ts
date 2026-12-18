import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
import { groupPackages, nextPackageLabel, packageWithCode, partialBadgeText, remainingFromPackages, remainingItems, withPackagesNote, type PackageRow } from "@/lib/pos/salePackages";

const row = (sale: string, seq: number, code: string | null, items: unknown[] = [{ id: `${sale}-${seq}`, name: "Bota", variant: "Café", size: "34", sku: "8840", qty: 1 }]): PackageRow => ({
  anchor_sale_id: "a", sale_id: sale, seq, tracking_code: code, carrier: "Correios PAC", tracking_carrier: "Correios", tracking_url: null, items,
  shipped_at: `2026-12-1${5 + seq}T17:20:00Z`, shipped_by_name: "Rafaela",
});

describe("envio em mais de um pacote (tela)", () => {
  it("vendas do mesmo envio no mesmo pacote viram uma linha, com os produtos somados", () => {
    const packages = groupPackages([row("s1", 1, "AA111111111BR"), row("s1", 2, "BB222222222BR"), row("s2", 2, "BB222222222BR")]);
    expect(packages.map((p) => [p.label, p.code, p.items.length])).toEqual([["1º pacote", "AA111111111BR", 1], ["2º pacote", "BB222222222BR", 2]]);
    expect(packages[0].shippedBy).toBe("Rafaela");
  });
  it("selo da lista só aparece quando já saiu pacote e ainda falta par", () => {
    expect(partialBadgeText(1, 1)).toBe("Envio parcial — falta 1 par");
    expect(partialBadgeText(1, 2)).toBe("Envio parcial — faltam 2 pares");
    expect(partialBadgeText(0, 2)).toBeNull();
    expect(partialBadgeText(2, 0)).toBeNull();
    expect(nextPackageLabel(1)).toBe("2º pacote — restante");
  });
  it("restante a enviar: o que foi vendido menos o que já saiu", () => {
    const items = [
      { id: "i1", product_name: "Sandália", variant_name: "Preto", size: "36", sku: "S1", quantity: 1, expedition_completed_qty: 1 },
      { id: "i2", product_name: "Bota", variant_name: "Café", size: "34", sku: "S2", quantity: 0, expedition_total_qty: 2, expedition_completed_qty: 1 },
    ];
    expect(remainingItems(items).map((i) => [i.name, i.qty])).toEqual([["Bota", 1]]);
    const packages = groupPackages([row("s1", 1, "AA111111111BR", [{ id: "i1", name: "Sandália", qty: 1 }])]);
    expect(remainingFromPackages([{ id: "i1", product_name: "Sandália", quantity: 1 }, { id: "i2", product_name: "Bota", quantity: 1 }], packages).map((i) => i.name)).toEqual(["Bota"]);
  });
  it("código de pacote que já saiu é reconhecido, ignorando maiúsculas e espaços", () => {
    const packages = groupPackages([row("s1", 1, "AA111111111BR")]);
    expect(packageWithCode(packages, " aa111111111br ")?.label).toBe("1º pacote");
    expect(packageWithCode(packages, "BB222222222BR")).toBeNull();
    expect(packageWithCode(packages, "")).toBeNull();
  });
  it("mensagem de rastreio leva os códigos de todos os pacotes, nunca só o último", () => {
    const one = groupPackages([row("s1", 1, "AA111111111BR")]);
    expect(withPackagesNote("Seu pedido saiu!", [], "AA111111111BR")).toBe("Seu pedido saiu!");
    expect(withPackagesNote("Seu pedido saiu!", one, "AA111111111BR")).toBe("Seu pedido saiu!");
    const sent = withPackagesNote("Seu pedido saiu!", one, "BB222222222BR");
    expect(sent).toContain("1º pacote (enviado em 16/12): AA111111111BR");
    expect(sent).toContain("2º pacote: BB222222222BR");
    const both = groupPackages([row("s1", 1, "AA111111111BR"), row("s1", 2, "BB222222222BR")]);
    expect(withPackagesNote("Oi", both, "BB222222222BR")).toContain("2º pacote: BB222222222BR");
  });
});
