import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatContactsMessage } from "./contact-card.ts";

Deno.test("cartão de contato da Meta vira nome e telefone", () => {
  assertEquals(
    formatContactsMessage([{ name: { formatted_name: "Maria  Irmã" }, phones: [{ phone: "+55 11 98790-9212", wa_id: "5511987909212" }] }]),
    "👤 Contato: Maria Irmã\n📞 5511987909212",
  );
  // sem wa_id e sem código do país: completa com 55
  assertEquals(
    formatContactsMessage([{ name: { first_name: "Ana" }, phones: [{ phone: "(33) 99999-1234" }] }]),
    "👤 Contato: Ana\n📞 5533999991234",
  );
  assertEquals(formatContactsMessage([{ name: {}, phones: [] }]), "👤 Contato: Sem nome");
  assertEquals(formatContactsMessage(undefined), "[contato]");
});
