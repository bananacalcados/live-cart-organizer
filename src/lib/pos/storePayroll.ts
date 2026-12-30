// Leitura e apresentação das metas escalonadas por loja.
// Fonte única para "Metas Escalonadas & Comissão" e "Meus Dados": as duas telas
// usam computePayroll com os mesmos dados, então mostram sempre o mesmo número.
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { fetchCommissionSales, PAYROLL_SALE_SELECT } from "@/lib/pos/commissionSales";
import {
  computePayroll, buildGoalTiers, buildFixedGoalTiers, commissionPctForAchievement, fixedTiersByPerson,
  type PayrollFixedTier, type PayrollGoal, type PayrollPerson, type PayrollResult, type PayrollSale,
  type PayrollScaleRow, type PayrollSeller, type PayrollStore, type PersonRow,
} from "@/lib/pos/payroll";

/** Crédito de meta lançado para uma pessoa da folha (pos_commission_adjustments). */
export interface GoalAdjustment {
  id: string;
  person_id: string;
  amount: number;
  ref_date: string; // yyyy-MM-dd
  reason: string;
  sale_id: string | null;
}

/** Créditos de meta com ref_date dentro do período (uma leitura). Erro sobe para quem chamou. */
export async function fetchGoalAdjustments(startDate: string, endDate: string): Promise<GoalAdjustment[]> {
  const { data, error } = await (supabase as any).from("pos_commission_adjustments")
    .select("id, person_id, amount, ref_date, reason, sale_id")
    .gte("ref_date", startDate).lte("ref_date", endDate)
    .order("ref_date", { ascending: false }).order("id")
    .limit(1000);
  if (error) throw error;
  return (data || []).map((r: any) => ({ ...r, amount: Number(r.amount) })) as GoalAdjustment[];
}

export const GOALS_LOAD_ERROR = "Não foi possível carregar as metas. Tente de novo";

export interface StorePayrollData {
  stores: PayrollStore[];
  sellers: PayrollSeller[];
  people: PayrollPerson[];
  peopleSellers: { person_id: string; seller_id: string }[];
  liveParticipants: { person_id: string; store_id: string }[];
  scale: PayrollScaleRow[];
  goals: PayrollGoal[];
  sales: PayrollSale[];
  eventOptOuts: { person_id: string; event_id: string }[];
  fixedTiers: PayrollFixedTier[];
  /** Créditos de meta com data dentro do período. */
  adjustments: GoalAdjustment[];
  result: PayrollResult;
}

/**
 * Busca tudo que o cálculo da folha precisa para o período (11 leituras em paralelo, uma vez).
 * Qualquer leitura que falhe derruba a carga inteira: número incompleto nunca vira faturamento menor.
 */
export async function loadStorePayroll(start: Date, end: Date): Promise<StorePayrollData> {
  const startDate = format(start, "yyyy-MM-dd");
  const endDate = format(end, "yyyy-MM-dd");
  const [storesRes, sellersRes, peopleRes, psRes, lpRes, scaleRes, goalsRes, sales, optOutRes, fixedRes, adjustments] = await Promise.all([
    supabase.from("pos_stores").select("id, name").eq("is_active", true).eq("is_simulation", false).order("name"),
    supabase.from("pos_sellers").select("id, name, store_id").eq("is_active", true),
    supabase.from("pos_commission_people").select("id, name, is_active, receives_all_lives, manual_goal_value"),
    supabase.from("pos_commission_people_sellers").select("person_id, seller_id"),
    supabase.from("pos_commission_live_participants").select("person_id, store_id, period_start, period_end"),
    supabase.from("pos_commission_scale").select("achievement_percent, commission_percent"),
    supabase.from("pos_goals").select("seller_id, goal_value, period, period_start, period_end")
      .eq("is_active", true).eq("goal_type", "seller_revenue").not("seller_id", "is", null),
    // Live só conta com Expedição concluída (pela data de conclusão); valor sem frete via saleNet.
    fetchCommissionSales({ startIso: start.toISOString(), endIso: end.toISOString(), select: PAYROLL_SALE_SELECT }),
    supabase.from("pos_commission_live_event_optouts").select("person_id, event_id"),
    supabase.from("pos_commission_person_fixed_tiers").select("person_id, achievement_percent, bonus_value"),
    fetchGoalAdjustments(startDate, endDate),
  ]);
  for (const r of [storesRes, sellersRes, peopleRes, psRes, lpRes, scaleRes, goalsRes, optOutRes, fixedRes]) {
    if (r.error) throw r.error;
  }
  const data = {
    stores: (storesRes.data || []) as PayrollStore[],
    sellers: (sellersRes.data || []) as PayrollSeller[],
    people: (peopleRes.data || []) as PayrollPerson[],
    peopleSellers: (psRes.data || []) as { person_id: string; seller_id: string }[],
    liveParticipants: (lpRes.data || [])
      .filter((r: any) => r.period_start <= endDate && r.period_end >= startDate)
      .map((r: any) => ({ person_id: r.person_id, store_id: r.store_id })),
    scale: (scaleRes.data || []) as PayrollScaleRow[],
    goals: (goalsRes.data || []).filter((r: any) => {
      if (r.period === "monthly") return true;
      if (r.period_start && r.period_end) return r.period_start <= endDate && r.period_end >= startDate;
      return false;
    }).map((r: any) => ({ seller_id: r.seller_id, goal_value: r.goal_value })),
    sales: sales as PayrollSale[],
    eventOptOuts: (optOutRes.data || []) as { person_id: string; event_id: string }[],
    fixedTiers: (fixedRes.data || []).map((r: any) => ({
      person_id: r.person_id,
      achievement_percent: Number(r.achievement_percent),
      bonus_value: Number(r.bonus_value),
    })),
    adjustments,
  };
  return { ...data, result: computePayroll(data) };
}

/** Pessoas (folha) que têm algum cadastro de vendedora na loja. */
export function personIdsOfStore(data: Pick<StorePayrollData, "sellers" | "peopleSellers">, storeId: string): Set<string> {
  const storeSellerIds = new Set(data.sellers.filter((s) => s.store_id === storeId).map((s) => s.id));
  return new Set(data.peopleSellers.filter((ps) => storeSellerIds.has(ps.seller_id)).map((ps) => ps.person_id));
}

export type PersonGoalView = PersonRow & { missing: number };

/**
 * Meta, % atingido, comissão/bônus e degraus de uma pessoa como aparecem na tela.
 * No modo diário a meta é a do mês dividida pelos dias úteis e o bônus fixo
 * (apurado sobre a meta do mês) mostra só os alvos, sem valor a receber.
 */
export function personGoalView(
  p: PersonRow,
  opts: { daily?: boolean; businessDaysInMonth?: number; scale: PayrollScaleRow[]; fixedTiers: PayrollFixedTier[] },
): PersonGoalView {
  const daily = !!opts.daily;
  const goal = daily ? p.goal / (opts.businessDaysInMonth || 1) : p.goal;
  const achievementPct = goal > 0 ? (p.total / goal) * 100 : 0;
  const missing = Math.max(0, goal - p.total);
  if (p.fixedBonus) {
    return {
      ...p, goal, achievementPct, missing,
      commissionPct: daily ? 0 : p.commissionPct,
      commissionValue: daily ? 0 : p.commissionValue,
      tiers: buildFixedGoalTiers(goal, p.total, fixedTiersByPerson(opts.fixedTiers).get(p.personId) || []),
    };
  }
  const commissionPct = goal > 0 ? commissionPctForAchievement(achievementPct, opts.scale) : 0;
  return {
    ...p, goal, achievementPct, missing, commissionPct,
    commissionValue: p.total * (commissionPct / 100),
    tiers: buildGoalTiers(goal, p.total, opts.scale),
  };
}

export interface RevenueLogRow {
  id: string;
  sale_id: string;
  old_seller_id: string | null;
  new_seller_id: string | null;
  customer_name: string | null;
  value_before: number;
  value_after: number;
  reason: string;
  changed_at: string;
}

/** Quanto a mudança somou (+) ou tirou (−) do faturamento de quem tem estes cadastros de vendedora. */
export function revenueLogImpact(row: RevenueLogRow, sellerIds: Set<string>): number {
  const before = row.old_seller_id && sellerIds.has(row.old_seller_id) ? Number(row.value_before || 0) : 0;
  const after = row.new_seller_id && sellerIds.has(row.new_seller_id) ? Number(row.value_after || 0) : 0;
  return Math.round((after - before) * 100) / 100;
}

/** Mudanças do faturamento de uma vendedora no período (uma leitura, só quando a pessoa é expandida). */
export async function fetchRevenueLog(opts: { storeIds: string[]; sellerIds: string[]; startIso: string; endIso: string }): Promise<RevenueLogRow[]> {
  if (opts.sellerIds.length === 0 || opts.storeIds.length === 0) return [];
  const ids = opts.sellerIds.join(",");
  const { data, error } = await (supabase as any).from("pos_sale_revenue_log")
    .select("id, sale_id, old_seller_id, new_seller_id, customer_name, value_before, value_after, reason, changed_at")
    .in("store_id", opts.storeIds)
    .gte("changed_at", opts.startIso).lte("changed_at", opts.endIso)
    .or(`old_seller_id.in.(${ids}),new_seller_id.in.(${ids})`)
    .order("changed_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data || []) as RevenueLogRow[];
}
