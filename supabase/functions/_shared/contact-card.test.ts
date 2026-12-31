import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { formatContactsMessage, formatVcardContactMessage } from "./contact-card.ts";

Deno.test("cartão de contato da Meta vira nome e telefone", () => {
  assertEquals(
    formatContactsMessage([{ name: { formatted_name: "Maria  Irmã" }, phones: [{ phone: "+55 11 98790-9212", wa_id: "5511987909212" }] }]),
    "👤 Contato: Maria Irmã\n📞 5511987909212",
  );
  assertEquals(
    formatContactsMessage([{ name: { first_name: "Ana" }, phones: [{ phone: "(33) 99999-1234" }] }]),
    "👤 Contato: Ana\n📞 5533999991234",
  );
  assertEquals(formatContactsMessage([{ name: {}, phones: [] }]), "👤 Contato: Sem nome");
  assertEquals(formatContactsMessage(undefined), "[contato]");
});

Deno.test("vCard da uazapi/WaSender usa o número do WhatsApp (waid)", () => {
  const vcard = "BEGIN:VCARD\nVERSION:3.0\nN:Antônio;Geladeira;;;\nFN:Geladeira Antônio\nTEL;waid=553399737515:+55 33 99973-7515\nEND:VCARD";
  assertEquals(formatVcardContactMessage({ displayName: "Geladeira Antônio", vcard }), "👤 Contato: Geladeira Antônio\n📞 553399737515");
  // vários contatos e telefone sem waid
  assertEquals(
    formatVcardContactMessage({ contacts: [{ displayName: "A", vcard }, { vcard: "BEGIN:VCARD\nFN:Bia\nTEL;type=CELL:+351 935 089 534\nEND:VCARD" }] }),
    "👤 Contato: A\n📞 553399737515\n\n👤 Contato: Bia\n📞 351935089534",
  );
  assertEquals(formatVcardContactMessage({ caption: "foto" }), "");
  assertEquals(formatVcardContactMessage(null), "");
});
