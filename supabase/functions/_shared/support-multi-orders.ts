// Vários pedidos: rastreio responde a situação de cada um; troca/devolução pergunta qual produto.
import type { OrderCtx, TrackingInfo } from "./support-ai.ts";

export const MULTI_ORDER_MAX = 4;
const DAY = 864e5;

const foldText = (value: string) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Relato de não recebimento mantém até pedidos cuja transportadora marcou como entregues. */
export function reportsNonReceipt(text: string): boolean {
  const t = foldText(text);
  return /\b(nao chegou|nao recebi|nao foi entregue|nao veio|faltou|nao encontrei)\b/.test(t);
}

/** "Um/segundo não chegou": pedidos diferentes no mesmo pacote precisam de conferência humana. */
export function reportsOneOfManyMissing(text: string): boolean {
  const t = foldText(text);
  return reportsNonReceipt(t) && /\b(um|uma|segundo|segunda|outro|outra|parte)\b/.test(t);
}

/** Pedidos online pagos nos últimos 30 dias, menos os entregues há mais de 7 dias (salvo relato de não recebimento). */
export function recentTrackableOrders(orders: OrderCtx[], now: number, includeReportedMissing = false): OrderCtx[] {
  return orders.filter((o) => o.canal === "online"
    && now - Date.parse(o.data + "T12:00:00Z") <= 30 * DAY
    && (includeReportedMissing || !(o.entregue_em && now - Date.parse(o.entregue_em + "T12:00:00Z") > 7 * DAY)));
}

export function productSummary(o: OrderCtx, max = 45): string {
  const names = o.itens.map((i) => (i.produto || "Produto").replace(/\s+/g, " ").trim());
  let s = names[0] ? names[0].slice(0, max).trim() + (names[0].length > max ? "…" : "") : "Pedido";
  if (names.length > 1) s += ` + ${names.length - 1} ${names.length > 2 ? "itens" : "item"}`;
  return s;
}

const STAGE: Record<TrackingInfo["etapa"], string> = {
  em_separacao: "em separação", sem_envio: "em separação", separado: "separado, aguardando envio",
  enviado: "enviado", entregue: "consta como entregue",
};

/** Agrupa pedidos que saíram no mesmo link de rastreio e monta o texto. */
export function multiTrackingText(nome: string | null, rows: { order: OrderCtx; info: TrackingInfo }[]): string {
  const groups: { url: string | null; etapa: TrackingInfo["etapa"]; orders: OrderCtx[] }[] = [];
  for (const r of rows) {
    const g = r.info.url ? groups.find((x) => x.url === r.info.url) : null;
    if (g) g.orders.push(r.order); else groups.push({ url: r.info.url, etapa: r.info.etapa, orders: [r.order] });
  }
  const lines = groups.map((g) => {
    const prod = g.orders.map((o) => productSummary(o)).join(" e ");
    const together = g.orders.length > 1 ? " (foram juntos)" : "";
    return `• ${prod}${together}: ${STAGE[g.etapa]}.${g.url ? ` Acompanhe: ${g.url}` : " Assim que sair, te atualizo."}`;
  });
  const plural = rows.length > 1 ? "seus pedidos" : "seu pedido";
  return `${nome ? `Oi, ${nome}! ` : ""}Achei ${plural} 😊\n${lines.join("\n")}`.slice(0, 950);
}

export function whichProductQuestion(nome: string | null, tipo: "troca" | "devolucao" | null, orders: OrderCtx[]): string {
  const acao = tipo === "devolucao" ? "devolver" : tipo === "troca" ? "trocar" : "trocar ou devolver";
  const lines = orders.map((o) => `• ${productSummary(o)} (${o.data.split("-").reverse().slice(0, 2).join("/")})`);
  return `${nome ? `${nome}, ` : ""}qual destes produtos você quer ${acao}?\n${lines.join("\n")}`.slice(0, 950);
}

export const WHICH_PRODUCT_MARK = "qual destes produtos você quer";
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const GENERIC = new Set(["com", "para", "the", "produto", "item", "itens", "modelo"]);
const COUNT: Record<string, number> = { dois: 2, duas: 2, "2": 2, tres: 3, "3": 3, quatro: 4, "4": 4 };

/** Resposta da cliente à lista: "todos", "os dois/três/quatro" ou citando produtos. "ambiguous" quando não dá para ter certeza. */
export function parseProductSelection(text: string, listed: OrderCtx[]): OrderCtx[] | "ambiguous" | null {
  const t = fold(text || "");
  if (!t.trim() || !listed.length) return null;
  if (/\b(todos|todas|tudo|ambos|ambas)\b/.test(t)) return listed;
  const n = t.match(/\b(?:os|as|esses|essas|os\s+meus|as\s+minhas)?\s*(dois|duas|tres|quatro|[234])\b(?!\s*\/)/);
  if (n && /\b(os|as|esses|essas|quero|devolver|trocar|pares|produtos|pedidos)\b/.test(t)) {
    return COUNT[n[1]] === listed.length ? listed : "ambiguous";
  }
  const tokens = listed.map((o) => new Set(fold(o.itens.map((i) => i.produto || "").join(" ")).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC.has(w))));
  const distinct = tokens.map((set, i) => [...set].filter((w) => tokens.every((other, j) => j === i || !other.has(w))));
  const hit = listed.filter((_, i) => distinct[i].some((w) => new RegExp(`\\b${w}\\b`).test(t)));
  return hit.length ? hit : null;
}

/** Agrupa os pedidos pelo pacote físico: mesmo grupo de expedição/rastreio = um link só. */
export function groupByShipment(orders: OrderCtx[], key: (ref: string) => string | null): OrderCtx[][] {
  const groups: { k: string | null; o: OrderCtx[] }[] = [];
  for (const o of orders) {
    const k = key(o.ref);
    const g = k ? groups.find((x) => x.k === k) : null;
    if (g) g.o.push(o); else groups.push({ k, o: [o] });
  }
  return groups.map((g) => g.o);
}

export function groupedLinkText(nome: string | null, tipo: "troca" | "devolucao", groups: OrderCtx[][]): string {
  const acao = tipo === "devolucao" ? "devolver" : "trocar";
  const hi = `${nome ? `${nome}, ` : ""}pode sim! 😊`;
  if (groups.length === 1) {
    const g = groups[0];
    const juntos = g.length > 1 ? ` Como os ${g.length} pedidos vieram no mesmo pacote, é um link só:` : "";
    return `${hi}${juntos} marque os itens que vai ${acao} e gere um único código de postagem:\n{{link1}}`;
  }
  const lines = groups.map((g, i) => `• ${g.map((o) => productSummary(o)).join(" e ")}${g.length > 1 ? " (vieram juntos)" : ""}: {{link${i + 1}}}`);
  return `${hi} Como eles vieram em envios diferentes, é um link por envio:\n${lines.join("\n")}`.slice(0, 950);
}

// ---- Pedido com vários itens: pergunta curta de qual item antes do link (uma vez só). ----
export const WHICH_ITEM_MARK = "qual item do pedido você quer";
const ITEM_GENERIC = new Set(["feminino", "feminina", "masculino", "masculina", "calcado", "para", "item", "itens", "produto", "modelo"]);
const itemKey = (i: OrderCtx["itens"][number]) => `${fold(i.produto)}|${fold(i.tamanho ?? "")}`;
/** Itens diferentes do pedido (mesmo produto e tamanho repetidos contam uma vez). */
export function distinctItems(order: OrderCtx): OrderCtx["itens"] {
  const seen = new Map<string, OrderCtx["itens"][number]>();
  for (const i of order.itens ?? []) if (!seen.has(itemKey(i))) seen.set(itemKey(i), i);
  return [...seen.values()];
}
export function whichItemQuestion(nome: string | null, tipo: "troca" | "devolucao", order: OrderCtx): string {
  const lines = distinctItems(order).slice(0, 6).map((i) => `• ${i.produto}${i.tamanho ? ` (${i.tamanho})` : ""}`);
  return `${nome ? `${nome}, ` : ""}${WHICH_ITEM_MARK} ${tipo === "devolucao" ? "devolver" : "trocar"}?\n${lines.join("\n")}`.slice(0, 700);
}
/** A cliente já disse qual item: citou uma palavra própria de algum item, ou disse "todos/os dois/ambos". */
export function itemAlreadySaid(texts: string[], order: OrderCtx): boolean {
  const items = distinctItems(order);
  const t = ` ${fold(texts.join(" ")).replace(/[^a-z0-9]+/g, " ")} `;
  if (/ (todos|todas|tudo|ambos|ambas|os dois|as duas|os tres|as tres) /.test(t)) return true;
  const words = items.map((i) => new Set(fold(i.produto).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !ITEM_GENERIC.has(w))));
  return words.some((set, idx) => [...set].some((w) => t.includes(` ${w} `) && !words.every((other, j) => j === idx || other.has(w))));
}
