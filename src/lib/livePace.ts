// Ritmo da apresentação da live: relógio por MODELO (não por cor), sinal de pedido e avisos para a apresentadora.
// Lógica pura: a tela usa um relógio local e o que o painel já recebe; nada aqui consulta o banco.

export interface PaceConfig {
  /** Desligar de emergência (admin). Ligado por padrão em toda live, sem ninguém precisar ligar. */
  enabled: boolean;
  no_order_yellow: number;
  no_order_red: number;
  stalled_yellow: number;
  stalled_red: number;
  /** Menos números com par que isto na cor marcada = "poucos números". */
  min_sizes: number;
  sound: boolean;
}

export const DEFAULT_PACE_CONFIG: PaceConfig = {
  enabled: true, no_order_yellow: 4, no_order_red: 6, stalled_yellow: 6, stalled_red: 10, min_sizes: 4, sound: false,
};

const num = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

/** Configuração geral do admin sobre os padrões; valor inválido cai no padrão e o vermelho nunca vem antes do amarelo. */
export function normalizePaceConfig(raw: unknown): PaceConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_PACE_CONFIG;
  const noY = num(r.no_order_yellow, d.no_order_yellow, 1, 120);
  const stY = num(r.stalled_yellow, d.stalled_yellow, 1, 120);
  return {
    enabled: r.enabled !== false,
    no_order_yellow: noY,
    no_order_red: Math.max(num(r.no_order_red, d.no_order_red, 1, 120), noY),
    stalled_yellow: stY,
    stalled_red: Math.max(num(r.stalled_red, d.stalled_red, 1, 120), stY),
    min_sizes: num(r.min_sizes, d.min_sizes, 0, 12),
    sound: r.sound === true,
  };
}

export interface PaceModelColor { code: string; color: string | null; sizes: { size: string; stock: number }[] }
export interface PaceModel { master_id: string; name: string | null; shopify_product_id: string | null; codes: PaceModelColor[] }

/** Nome do modelo sem a referência interna da frente ("C30796.0001 Tênis Sandy" → "Tênis Sandy"). */
export function paceModelName(name: string | null | undefined): string {
  const clean = String(name || "").trim().replace(/^[A-Za-z]{0,4}\d[\w.\-/]*\s+/, "");
  return clean || String(name || "").trim() || "produto";
}

/**
 * Comentário que vale como pedido do modelo: CÓDIGO de qualquer cor do modelo + NÚMERO.
 * Mesma leitura do servidor (letra + 3 dígitos, com espaço ou hífen opcional; número de 33 a 44). Comentário comum não conta.
 */
export function commentOrdersModel(text: unknown, codes: readonly string[]): boolean {
  if (!codes.length) return false;
  const wanted = new Set(codes.map((c) => c.toUpperCase()));
  let t = String(text ?? "").toUpperCase();
  let hit = false;
  t = t.replace(/(?<![A-Z0-9])([A-HJKMNP-Z])[ -]?([0-9]{3})(?![0-9])/g, (_m, letter: string, digits: string) => {
    if (wanted.has(`${letter}${digits}`)) hit = true;
    return " ";
  });
  if (!hit) return false;
  return /(?<![0-9])(3[3-9]|4[0-4])(?![0-9])/.test(t);
}

/** Pedido com item do modelo: pelo cadastro do ERP ou pelo produto da Shopify gravado no item. */
export function orderHasModel(products: unknown, model: Pick<PaceModel, "master_id" | "shopify_product_id"> | null): boolean {
  if (!model || !Array.isArray(products)) return false;
  const prefix = model.shopify_product_id ? `gid://shopify/Product/${model.shopify_product_id}-` : null;
  return products.some((item: any) => item && (item.erp_master_id === model.master_id || (prefix && String(item.id || "").startsWith(prefix))));
}

export type PaceLevel = "none" | "amarelo" | "vermelho";
export type PaceKind = "sem_pedido" | "parou";
export interface PaceStatus {
  level: PaceLevel;
  kind: PaceKind;
  /** Minutos no modelo (sem pedido) ou desde o último pedido (parou). */
  minutes: number;
  /** Minutos desde a primeira cor do modelo. */
  onModelMinutes: number;
  orders: number;
  message: string | null;
  /** Identifica o aviso para registrar uma vez só (muda a cada pedido novo). */
  ref: string;
}

/** Estado do aviso agora. `signals` = horários (ms) dos pedidos do modelo desde a primeira cor. */
export function paceStatus(input: { startedAt: number; signals: readonly number[]; now: number; config: PaceConfig; modelName: string }): PaceStatus {
  const { startedAt, now, config } = input;
  const signals = input.signals.filter((t) => t >= startedAt && t <= now + 60_000).sort((a, b) => a - b);
  const onModelMinutes = Math.max(0, (now - startedAt) / 60_000);
  const last = signals.length ? signals[signals.length - 1] : null;
  const kind: PaceKind = last == null ? "sem_pedido" : "parou";
  const minutes = last == null ? onModelMinutes : Math.max(0, (now - last) / 60_000);
  const yellow = last == null ? config.no_order_yellow : config.stalled_yellow;
  const red = last == null ? config.no_order_red : config.stalled_red;
  const level: PaceLevel = !config.enabled ? "none" : minutes >= red ? "vermelho" : minutes >= yellow ? "amarelo" : "none";
  const whole = Math.floor(minutes);
  const action = level === "vermelho" ? "Troque de produto." : "Prepare a troca.";
  const message = level === "none" ? null
    : kind === "sem_pedido" ? `Há ${whole} min no ${input.modelName} sem pedido. ${action}`
      : `Último pedido do ${input.modelName} foi há ${whole} min. ${action}`;
  return { level, kind, minutes, onModelMinutes, orders: signals.length, message, ref: last == null ? "" : new Date(last).toISOString() };
}

const sortSizes = (a: string, b: string) => {
  const na = /^\d+$/.test(a) ? Number(a) : 999, nb = /^\d+$/.test(b) ? Number(b) : 999;
  return na - nb || a.localeCompare(b);
};

/** Números com par da cor marcada. */
export function colorSizesWithPair(color: PaceModelColor | null | undefined): string[] {
  return (color?.sizes || []).filter((s) => Number(s.stock) > 0).map((s) => s.size).sort(sortSizes);
}

const listPt = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;

/** Aviso de grade furada ao marcar a cor; `null` quando a grade está boa. Nunca bloqueia marcar. */
export function fewSizesWarning(color: PaceModelColor | null | undefined, minSizes: number): string | null {
  if (!color || !color.sizes.length || minSizes <= 0) return null;
  const sizes = colorSizesWithPair(color);
  if (sizes.length >= minSizes) return null;
  return sizes.length ? `Poucos números: só ${listPt(sizes)}. Mostre só se pedirem.` : "Sem par em nenhum número. Mostre só se pedirem.";
}

/** Todos os números da grade do modelo, em ordem. */
export function modelSizes(model: PaceModel | null | undefined): string[] {
  return [...new Set((model?.codes || []).flatMap((c) => c.sizes.map((s) => s.size)))].sort(sortSizes);
}

/** "Qual seu número?" → só as cores que têm par naquele número, com o código de cada uma. */
export function colorsForSize(model: PaceModel | null | undefined, size: string): { code: string; color: string | null; stock: number }[] {
  return (model?.codes || [])
    .map((c) => ({ code: c.code, color: c.color, stock: Number(c.sizes.find((s) => s.size === size)?.stock || 0) }))
    .filter((c) => c.stock > 0)
    .sort((a, b) => a.code.localeCompare(b.code));
}
