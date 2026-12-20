// Regras de público do disparo por audiência (sem dependência de Deno: também é
// usado pelos testes). Fonte única de "quem entra" para o dry-run e o disparo.

export const MAX_PURCHASE_DAYS = 365;
/** Situações de venda que contam como compra (mesma lista do filtro de última compra dos Públicos). */
export const PURCHASE_STATUSES = ['paid', 'completed', 'finalized', 'invoiced', 'pending_pickup', 'pending_sync'];

export interface AudienceRules {
  segments: string[];
  rfmAll: boolean;
  regions: string[];
  states: string[];
  cities: string[];
  genders: string[];
  ddds: string[];
  /** Só quem comprou nos últimos N dias (0 = desligado). */
  boughtWithinDays: number;
  /** Tira quem comprou nos últimos N dias (0 = desligado). */
  notBoughtDays: number;
}

const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : []);
const days = (v: unknown): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_PURCHASE_DAYS) : 0;
};

/** Aceita "33, 31" ou ["33","031"]; devolve só DDDs de 2 dígitos, sem repetir. */
export function normalizeDdds(v: unknown): string[] {
  const parts = Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[^0-9]+/);
  const out: string[] = [];
  for (const p of parts) {
    const d = p.replace(/\D/g, '').replace(/^0+/, '');
    if (d.length === 2 && !out.includes(d)) out.push(d);
  }
  return out;
}

export function parseAudienceRules(cfg: Record<string, unknown>): AudienceRules {
  return {
    segments: arr(cfg.audience_rfm_segments),
    rfmAll: cfg.audience_rfm_all === true,
    regions: arr(cfg.audience_regions),
    states: arr(cfg.audience_states),
    cities: arr(cfg.audience_cities),
    genders: arr(cfg.audience_genders),
    ddds: normalizeDdds(cfg.audience_ddds),
    boughtWithinDays: days(cfg.audience_bought_within_days),
    notBoughtDays: days(cfg.audience_not_bought_days),
  };
}

/** Algum filtro além dos segmentos está marcado? */
export function hasNarrowingFilter(r: AudienceRules): boolean {
  return r.regions.length > 0 || r.states.length > 0 || r.cities.length > 0 || r.genders.length > 0
    || r.ddds.length > 0 || r.boughtWithinDays > 0 || r.notBoughtDays > 0;
}

/**
 * Quais clientes da matriz carregar. Sem segmento marcado mas com outro filtro
 * (ex.: só "Loja Física") vale "todos os segmentos" — antes isso dava público 0.
 * Sem nada marcado continua vazio, para ninguém disparar para a base inteira sem querer.
 */
export function rfmLoadMode(r: AudienceRules): 'all' | 'segments' | 'none' {
  if (r.rfmAll) return 'all';
  if (r.segments.length > 0) return 'segments';
  return hasNarrowingFilter(r) ? 'all' : 'none';
}

export interface RecentSales { byCustomer: Map<string, number>; bySuffix: Map<string, number> }

/** Última compra de verdade: o maior entre o cadastro e as vendas recentes do PDV/Live. */
export function effectiveLastPurchaseMs(
  row: { id?: string | null; phone_suffix8?: string | null; last_purchase_at?: string | null },
  recent: RecentSales,
): number | null {
  const c = [
    row.last_purchase_at ? Date.parse(row.last_purchase_at) : NaN,
    row.id ? recent.byCustomer.get(row.id) ?? NaN : NaN,
    row.phone_suffix8 ? recent.bySuffix.get(row.phone_suffix8) ?? NaN : NaN,
  ].filter((n) => Number.isFinite(n));
  return c.length ? Math.max(...c) : null;
}

export function passesPurchaseWindow(lastMs: number | null, r: AudienceRules, nowMs: number): boolean {
  const DAY = 86_400_000;
  if (r.boughtWithinDays > 0 && (lastMs === null || lastMs < nowMs - r.boughtWithinDays * DAY)) return false;
  if (r.notBoughtDays > 0 && lastMs !== null && lastMs >= nowMs - r.notBoughtDays * DAY) return false;
  return true;
}
