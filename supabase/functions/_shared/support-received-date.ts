import type { ConvMessage } from './support-ai.ts';

export type CustomerReceipt = { date: string | null; claimed: boolean; messageAt?: string };

function validDate(year: number, month: number, day: number) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
    ? `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}` : null;
}

function spDay(at: string | number) {
  return new Date(new Date(at).getTime() - 3 * 3600_000).toISOString().slice(0, 10);
}

function shiftDay(iso: string, days: number) {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}

/** Extração determinística: só mensagens da cliente que afirmam recebimento, depois do envio. */
export function customerReceiptFromConversation(
  conv: ConvMessage[],
  shippedAt: string | null,
  now = Date.now(),
  opts: { allowItemPossession?: boolean } = {},
): CustomerReceipt {
  if (!shippedAt) return { date: null, claimed: false };
  const shippedMs = Date.parse(shippedAt);
  if (!Number.isFinite(shippedMs)) return { date: null, claimed: false };
  let found: CustomerReceipt = { date: null, claimed: false };
  for (const m of conv) {
    const at = Date.parse(m.at);
    if (m.from !== 'cliente' || !Number.isFinite(at) || at < shippedMs || at > now) continue;
    const text = (m.text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    // Afirmação, não pergunta/futuro, recebimento de Pix/código ou negativa.
    if (!/\b(recebi|recebemos|chegou|acab(?:ei|ou) de receber|foi entregue)\b/.test(text)
      || /\b(nao|nunca|ainda nao)\b.{0,25}\b(recebi|recebemos|chegou|receber|entregue)\b/.test(text)
      || /\b(quando|sera que|se|assim que|caso)\b.{0,30}\b(recebi|chegou|receber|entregue)\b/.test(text)
      || /\b(recebi|chegou)\b.{0,20}\b(pix|codigo|link|mensagem|email|e-mail|confirmacao|reembolso|estorno)\b/.test(text)
      || /\b(chegou|entregue)\b.{0,35}\b(loja|voces|vcs|voce|vc|ai)\b|\b(devolucao|enviei|mandei)\b.{0,60}\bchegou\b/.test(text)) continue;
    found = { date: null, claimed: true, messageAt: m.at };
    const matches = [...text.matchAll(/\b([0-3]?\d)\s*[\/\\.\-]\s*([01]?\d)\s*[\/\\.\-]\s*(\d{2}|\d{4})\b/g)];
    for (const match of matches) {
      const day = Number(match[1]); const month = Number(match[2]);
      const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
      const date = validDate(year, month, day);
      if (date) found = { date, claimed: true, messageAt: m.at };
    }
    if (!found.date && /\bontem\b/i.test(text)) found = { date: shiftDay(spDay(m.at), -1), claimed: true, messageAt: m.at };
    if (!found.date && /\bhoje\b/i.test(text)) found = { date: spDay(m.at), claimed: true, messageAt: m.at };
    // Sem data explícita: vale o dia da mensagem, nunca o dia de execução do agente.
    if (!found.date && !matches.length) found = { date: spDay(m.at), claimed: true, messageAt: m.at };
    if (found.date && (found.date < spDay(shippedAt) || found.date > spDay(now))) found = { date: null, claimed: true, messageAt: m.at };
    // A primeira declaração válida é imutável: repetir "recebi" não renova o prazo.
    if (found.date) return found;
  }
  if (!found.date && opts.allowItemPossession) {
    // Pedido pago/expedido sem data de entrega no rastreio: se a cliente indica estar com o produto
    // ou escolheu/pediu troca de um item específico (sem dizer que não chegou), usa a data da mensagem.
    const NON_RECEIPT = /\b(nao|ainda nao|nunca)\b.{0,25}\b(recebi|recebemos|chegou|entregue)\b|\b(antes de enviar|antes do envio|ainda nao foi enviado)\b/;
    const POSSESSION = /\b(ficou (pequen|grand|apertad|larg|just|folgad)|nao (me )?serviu|nao deu no pe|numeracao errada|tamanho errado|veio (errad|trocad|com defeito)|nao gostei|quero (trocar|devolver)|gostaria de (trocar|devolver)|preciso (trocar|devolver)|posso (trocar|devolver)|trocar (o|a|esse|essa|um|uma)|devolver (o|a|esse|essa|um|uma))\b/;
    let askedProductAt: number | null = null;
    for (const m of conv) {
      const at = Date.parse(m.at);
      if (!Number.isFinite(at) || at > now) continue;
      if (m.from !== 'cliente' && m.text.includes('qual destes produtos você quer')) {
        askedProductAt = at;
        continue;
      }
      if (m.from !== 'cliente' || at < shippedMs) continue;
      const text = (m.text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (NON_RECEIPT.test(text)) continue;
      const repliedProductChoice = askedProductAt !== null && at > askedProductAt && /[a-z0-9]{2,}/i.test(text);
      if (POSSESSION.test(text) || repliedProductChoice) {
        const date = spDay(m.at);
        if (date >= spDay(shippedAt) && date <= spDay(now)) {
          return { date, claimed: true, messageAt: m.at };
        }
      }
    }
  }
  return found;
}
