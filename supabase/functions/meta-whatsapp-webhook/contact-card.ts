// Cartão de contato recebido pela Meta (msg.type === "contacts").
// O texto gravado segue um formato fixo, que a conversa do PDV reconhece para
// mostrar o botão "Conversar" (src/lib/chat/contactCard.ts).

function contactPhoneDigits(p: any): string {
  let digits = String(p?.wa_id || p?.phone || "").replace(/\D/g, "");
  // Número brasileiro salvo sem o código do país (DDD + número).
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return digits.length >= 10 && digits.length <= 15 ? digits : "";
}

export function formatContactsMessage(contacts: unknown): string {
  const list = Array.isArray(contacts) ? contacts.slice(0, 10) : [];
  const blocks: string[] = [];
  for (const c of list as any[]) {
    const name = String(c?.name?.formatted_name || c?.name?.first_name || "").replace(/\s+/g, " ").trim().slice(0, 80) || "Sem nome";
    const phones = Array.from(new Set(
      (Array.isArray(c?.phones) ? c.phones : []).map(contactPhoneDigits).filter(Boolean),
    )).slice(0, 5) as string[];
    blocks.push([`👤 Contato: ${name}`, ...phones.map((p) => `📞 ${p}`)].join("\n"));
  }
  return blocks.length ? blocks.join("\n\n") : "[contato]";
}
