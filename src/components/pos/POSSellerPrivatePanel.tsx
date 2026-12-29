import { useState, useEffect, useMemo } from "react";
import { startOfMonth, endOfMonth } from "date-fns";
import { Lock, DollarSign, Target, Trophy, TrendingUp, RefreshCw, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { ScaledGoalTiers } from "./ScaledGoalTiers";
import { GOALS_LOAD_ERROR, loadStorePayroll, personGoalView, type StorePayrollData } from "@/lib/pos/storePayroll";

const money = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2 });

interface Props {
  open: boolean;
  onClose: () => void;
  storeId: string;
  period: string;
  periodStart: Date;
  periodEnd: Date;
  sellerMetrics: { name: string; totalSales: number; salesCount: number; totalItems: number; sellerId?: string }[];
}

export function POSSellerPrivatePanel({ open, onClose, storeId, period, periodStart, periodEnd, sellerMetrics }: Props) {
  const [step, setStep] = useState<"pin" | "data">("pin");
  const [pin, setPin] = useState("");
  const [authenticatedSeller, setAuthenticatedSeller] = useState<{ id: string; name: string } | null>(null);
  // Mesma meta, faturamento, escala e bônus de "Metas Escalonadas & Comissão" (computePayroll), sempre do mês.
  const [payroll, setPayroll] = useState<StorePayrollData | null>(null);
  const [payrollLoading, setPayrollLoading] = useState(false);
  const [payrollError, setPayrollError] = useState(false);
  const [goals, setGoals] = useState<any[]>([]);
  const [prizes, setPrizes] = useState<any[]>([]);

  useEffect(() => {
    if (open) {
      setStep("pin");
      setPin("");
      setAuthenticatedSeller(null);
      setPayroll(null);
      setPayrollError(false);
    }
  }, [open]);

  // Uma carga (10 leituras em paralelo) depois do PIN; sem repetição automática.
  const loadMonthPayroll = async () => {
    setPayrollLoading(true);
    setPayrollError(false);
    try {
      const now = new Date();
      setPayroll(await loadStorePayroll(startOfMonth(now), endOfMonth(now)));
    } catch (e) {
      console.error("[POSSellerPrivatePanel] metas", e);
      setPayroll(null);
      setPayrollError(true);
    } finally {
      setPayrollLoading(false);
    }
  };

  const handlePinComplete = async (value: string) => {
    setPin(value);
    if (value.length === 4) {
      const { data: matches, error: pinError } = await supabase.rpc("pos_seller_verify_pin" as any, { p_store_id: storeId, p_pin: value });
      if (pinError) { toast.error("Não foi possível conferir o PIN. Tente de novo."); setPin(""); return; }
      const match = ((matches as any[]) || [])[0];
      if (match) {
        setAuthenticatedSeller({ id: match.id, name: match.name });
        // Load goals and prizes
        const [goalsRes, prizesRes] = await Promise.all([
          supabase.from("pos_goals").select("*").eq("store_id", storeId).eq("is_active", true),
          supabase.from("customer_prizes").select("*").eq("store_id", storeId).gte("created_at", periodStart.toISOString()).lte("created_at", periodEnd.toISOString()),
        ]);
        setGoals(goalsRes.data || []);
        setPrizes(prizesRes.data || []);
        setStep("data");
        loadMonthPayroll();
      } else {
        toast.error("PIN incorreto!");
        setPin("");
      }
    }
  };

  const sellerData = authenticatedSeller
    ? sellerMetrics.find(s => s.sellerId === authenticatedSeller.id)
    : null;

  const sellerRevenue = sellerData?.totalSales || 0;
  // Pessoa da folha ligada a esta vendedora, com a mesma visão do bloco de Metas Escalonadas (modo Mês).
  const monthView = useMemo(() => {
    if (!payroll || !authenticatedSeller) return null;
    const personId = payroll.peopleSellers.find((ps) => ps.seller_id === authenticatedSeller.id)?.person_id;
    const person = personId ? payroll.result.people.find((p) => p.personId === personId) : null;
    return person ? personGoalView(person, { scale: payroll.scale, fixedTiers: payroll.fixedTiers }) : null;
  }, [payroll, authenticatedSeller]);
  const nextTier = monthView?.tiers.find((t) => !t.reached) || null;

  // Meta mensal compara com o faturamento do mês; as demais, com o período escolhido no painel.
  const goalRevenue = (g: any) => (g.period === "monthly" && monthView ? monthView.total : sellerRevenue);
  // Find seller goals
  const sellerGoals = goals.filter(g => g.seller_id === authenticatedSeller?.id);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="bg-pos-black border-pos-orange/30 text-pos-white max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-pos-white">
            <Lock className="h-4 w-4 text-pos-orange" />
            {step === "pin" ? "Digite seu PIN" : `Meus Dados - ${authenticatedSeller?.name}`}
          </DialogTitle>
        </DialogHeader>

        {step === "pin" && (
          <div className="flex flex-col items-center gap-6 py-8">
            <p className="text-sm text-pos-white/60">Digite seu PIN de 4 dígitos para acessar seus dados</p>
            <InputOTP maxLength={4} value={pin} onChange={handlePinComplete}>
              <InputOTPGroup>
                <InputOTPSlot index={0} className="border-pos-orange/30 text-pos-white bg-pos-white/5" />
                <InputOTPSlot index={1} className="border-pos-orange/30 text-pos-white bg-pos-white/5" />
                <InputOTPSlot index={2} className="border-pos-orange/30 text-pos-white bg-pos-white/5" />
                <InputOTPSlot index={3} className="border-pos-orange/30 text-pos-white bg-pos-white/5" />
              </InputOTPGroup>
            </InputOTP>
          </div>
        )}

        {step === "data" && authenticatedSeller && (
          <div className="space-y-4 max-h-[70vh] overflow-y-auto">
            {/* Revenue */}
            <div className="p-4 rounded-xl bg-pos-white/5 border border-pos-orange/10">
              <div className="flex items-center gap-2 mb-2">
                <DollarSign className="h-4 w-4 text-green-400" />
                <span className="text-xs text-pos-white/50">Faturamento no Período</span>
              </div>
              <p className="text-2xl font-bold text-pos-white">
                R$ {sellerRevenue.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
              </p>
              <p className="text-xs text-pos-white/40 mt-1">
                {sellerData?.salesCount || 0} vendas · Ticket médio: R$ {sellerData && sellerData.salesCount > 0 ? (sellerData.totalSales / sellerData.salesCount).toFixed(2) : "0.00"}
              </p>
              <p className="text-xs text-pos-white/40">
                {sellerData?.totalItems || 0} itens · Média {sellerData && sellerData.salesCount > 0 ? (sellerData.totalItems / sellerData.salesCount).toFixed(1) : "0.0"} itens/venda · Preço médio: R$ {sellerData && sellerData.totalItems > 0 ? (sellerData.totalSales / sellerData.totalItems).toFixed(2) : "0.00"}
              </p>
            </div>

            {/* Meta, faturamento e comissão do mês — mesmos números de Metas Escalonadas & Comissão */}
            {payrollLoading && (
              <div className="flex items-center justify-center py-4 text-pos-white/50 text-sm">
                <Loader2 className="h-4 w-4 animate-spin mr-2" /> Carregando sua meta...
              </div>
            )}
            {payrollError && (
              <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex flex-col items-center gap-2 text-center">
                <p className="text-sm text-red-300">{GOALS_LOAD_ERROR}</p>
                <Button size="sm" className="gap-1.5 text-xs bg-pos-orange hover:bg-pos-orange/90 text-white" onClick={loadMonthPayroll}>
                  <RefreshCw className="h-3.5 w-3.5" /> Tentar de novo
                </Button>
              </div>
            )}
            {!payrollLoading && !payrollError && payroll && (!monthView || monthView.goal <= 0) && (
              <div className="p-4 rounded-xl bg-pos-white/5 border border-pos-orange/10">
                <p className="text-xs text-pos-white/50">Sua meta do mês ainda não foi definida. Fale com a gerência.</p>
              </div>
            )}
            {!payrollLoading && !payrollError && monthView && monthView.goal > 0 && (
              <>
                <div className="p-4 rounded-xl bg-pos-orange/5 border border-pos-orange/20">
                  <div className="flex items-center gap-2 mb-2">
                    <Target className="h-4 w-4 text-pos-orange" />
                    <span className="text-xs text-pos-white/50">Meta do Mês</span>
                  </div>
                  <p className="text-lg font-bold text-pos-orange">R$ {money(monthView.goal)}</p>
                  <p className="text-xs text-pos-white/60 mt-1">Faturamento do mês: <span className="font-bold text-pos-white">R$ {money(monthView.total)}</span></p>
                  <div className="mt-2">
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-pos-white/60">Atingimento</span>
                      <span className={`font-bold ${monthView.achievementPct >= 100 ? "text-green-400" : "text-pos-orange"}`}>
                        {monthView.achievementPct.toFixed(1)}%
                      </span>
                    </div>
                    <Progress
                      value={Math.min(100, monthView.achievementPct)}
                      className={`h-3 ${monthView.achievementPct >= 100 ? "[&>div]:bg-green-500" : "[&>div]:bg-pos-orange"} bg-pos-white/10`}
                    />
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-green-500/5 border border-green-500/20">
                  <div className="flex items-center gap-2 mb-2">
                    <TrendingUp className="h-4 w-4 text-green-400" />
                    <span className="text-xs text-pos-white/50">{monthView.fixedBonus ? "Bônus do mês" : "Comissão do mês"}</span>
                  </div>
                  <p className="text-2xl font-bold text-green-400">R$ {money(monthView.commissionValue)}</p>
                  {!monthView.fixedBonus && (
                    <p className="text-xs text-pos-white/40 mt-1">
                      {monthView.commissionPct.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}% sobre o faturamento do mês
                    </p>
                  )}
                </div>

                {nextTier && (
                  <div className="p-3 rounded-lg bg-pos-orange/10 border border-pos-orange/20">
                    <p className="text-xs text-pos-orange font-bold">
                      🚀 Falta R$ {money(nextTier.missing)} para {nextTier.achievementPercent}% da meta
                      {nextTier.fixedBonus
                        ? ` (bônus de R$ ${money(nextTier.commissionValue)})`
                        : ` (${nextTier.commissionPercent.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}% de comissão)`}!
                    </p>
                  </div>
                )}

                <div className="p-3 rounded-xl bg-pos-white/5 border border-pos-orange/10 overflow-x-auto">
                  <ScaledGoalTiers goal={monthView.goal} total={monthView.total} tiers={monthView.tiers} variant="dark" />
                </div>
              </>
            )}

            {/* Goals progress */}
            {sellerGoals.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-pos-white flex items-center gap-2">
                  <Target className="h-3.5 w-3.5 text-pos-orange" /> Metas Individuais
                </h4>
                {sellerGoals.map((goal: any) => {
                  const current = goalRevenue(goal);
                  const pct = goal.goal_value > 0 ? Math.min(100, (current / goal.goal_value) * 100) : 0;
                  const achieved = pct >= 100;
                  return (
                    <div key={goal.id} className={`p-3 rounded-lg border ${achieved ? "bg-green-500/10 border-green-500/30" : "bg-pos-white/5 border-pos-orange/10"}`}>
                      <div className="flex justify-between mb-1">
                        <span className="text-xs text-pos-white">{goal.goal_type === 'seller_revenue' ? 'Faturamento' : goal.goal_type}</span>
                        <span className={`text-xs font-bold ${achieved ? "text-green-400" : "text-pos-orange"}`}>{pct.toFixed(0)}%</span>
                      </div>
                      <Progress value={pct} className={`h-2 ${achieved ? "[&>div]:bg-green-500" : "[&>div]:bg-pos-orange"} bg-pos-white/10`} />
                      <p className="text-[10px] text-pos-white/40 mt-1">
                        R$ {current.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}{goal.period === "monthly" ? " no mês" : ""} / R$ {goal.goal_value.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}
                      </p>
                      {goal.prize_label && (
                        <p className={`text-[10px] font-bold mt-1 ${achieved ? "text-green-400" : "text-black"}`}>
                          {achieved ? `✅ Ganhou: ${goal.prize_label}` : `🏆 Prêmio: ${goal.prize_label}`}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Bonuses won */}
            {sellerGoals.filter((g: any) => {
              const pct = g.goal_value > 0 ? (goalRevenue(g) / g.goal_value) * 100 : 0;
              return pct >= 100 && g.prize_label;
            }).length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-pos-white flex items-center gap-2">
                  <Trophy className="h-3.5 w-3.5 text-yellow-400" /> Bônus Conquistados
                </h4>
                {sellerGoals.filter((g: any) => {
                  const pct = g.goal_value > 0 ? (goalRevenue(g) / g.goal_value) * 100 : 0;
                  return pct >= 100 && g.prize_label;
                }).map((g: any) => (
                  <div key={g.id} className="flex items-center gap-2 p-2 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                    <span className="text-lg">🎁</span>
                    <div>
                      <p className="text-sm font-bold text-pos-white">{g.prize_label}</p>
                      {g.prize_value && <p className="text-[10px] text-yellow-400">Valor: R$ {Number(g.prize_value).toFixed(2)}</p>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
