export interface ContactCard {
  name: string;
  phones: string[];
}

const NAME_LINE = /^👤 Contato: (.+)$/;
const PHONE_LINE = /^📞 (\d{10,15})$/;

/** Lê o cartão de contato recebido (texto gravado pelo número oficial). */
export function parseContactCards(message: string | null | undefined): ContactCard[] | null {
  const text = String(message || "").trim();
  if (!text.startsWith("👤 Contato: ")) return null;
  const cards: ContactCard[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const name = trimmed.match(NAME_LINE)?.[1];
    if (name) { cards.push({ name, phones: [] }); continue; }
    const phone = trimmed.match(PHONE_LINE)?.[1];
    if (phone && cards.length) { cards[cards.length - 1].phones.push(phone); continue; }
    return null; // texto comum que só começa parecido
  }
  return cards.length ? cards : null;
}

export function formatContactPhone(digits: string): string {
  const m = digits.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : `+${digits}`;
}
