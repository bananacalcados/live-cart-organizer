// Cartão de contato recebido no WhatsApp (Meta, uazapi e WaSender).
// Todos gravam o MESMO texto, que as conversas reconhecem para mostrar o
// botão "Conversar" (src/lib/chat/contactCard.ts). Não mude o formato sem
// mudar o leitor.

interface CardInput { name: string; phones: string[] }

function phoneDigits(raw: unknown): string {
  let digits = String(raw || "").replace(/\D/g, "");
  // Número brasileiro salvo sem o código do país (DDD + número).
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return digits.length >= 10 && digits.length <= 15 ? digits : "";
}

function render(cards: CardInput[], empty: string): string {
  const blocks = cards.slice(0, 10).map((c) => {
    const name = String(c.name || "").replace(/\s+/g, " ").trim().slice(0, 80) || "Sem nome";
    const phones = Array.from(new Set(c.phones.filter(Boolean))).slice(0, 5);
    return [`👤 Contato: ${name}`, ...phones.map((p) => `📞 ${p}`)].join("\n");
  });
  return blocks.length ? blocks.join("\n\n") : empty;
}

/** Meta Cloud API: msg.contacts. */
export function formatContactsMessage(contacts: unknown): string {
  const list = Array.isArray(contacts) ? contacts : [];
  return render(
    (list as any[]).map((c) => ({
      name: c?.name?.formatted_name || c?.name?.first_name || "",
      phones: (Array.isArray(c?.phones) ? c.phones : []).map((p: any) => phoneDigits(p?.wa_id || p?.phone)),
    })),
    "[contato]",
  );
}

/** Telefones de um vCard: prefere o waid (número do WhatsApp) ao texto digitado. */
export function vcardPhones(vcard: unknown): string[] {
  const out: string[] = [];
  for (const line of String(vcard || "").split(/\r?\n/)) {
    if (!/^(item\d+\.)?TEL/i.test(line.trim())) continue;
    const waid = line.match(/waid=(\d+)/i)?.[1];
    const digits = phoneDigits(waid || line.slice(line.indexOf(":") + 1));
    if (digits) out.push(digits);
  }
  return out;
}

/**
 * uazapi / WaSender: { displayName, vcard } ou { contacts: [{ displayName, vcard }] }.
 * Devolve "" quando não há cartão, para o chamador manter o texto que já tinha.
 */
export function formatVcardContactMessage(content: unknown): string {
  const c = (content && typeof content === "object" ? content : {}) as any;
  const items: any[] = Array.isArray(c.contacts) && c.contacts.length ? c.contacts : (c.vcard || c.displayName ? [c] : []);
  const cards = items.map((it) => ({
    name: String(it?.displayName || String(it?.vcard || "").match(/^FN:(.+)$/m)?.[1] || ""),
    phones: vcardPhones(it?.vcard),
  }));
  return render(cards, "");
}
