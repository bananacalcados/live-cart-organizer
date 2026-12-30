import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { normalizePaceConfig, paceModelName, type PaceConfig } from "@/lib/livePace";

interface SummaryModel {
  master_id: string | null; modelo: string | null; vezes: number; minutos: number | null; cores: number; pedidos: number;
  pedidos_no_ar?: number; pedidos_fora?: number; marcado?: boolean; primeiro_pedido_min: number | null; minutos_apos_vermelho: number;
}
interface SummaryAlert { modelo: string | null; nivel: string; tipo: string; em: string; minutos: number; trocou: boolean; trocou_em_min: number | null; pedido?: string | null; codigo?: string | null }
interface Summary {
  config: unknown;
  totais: { periodos: number; minutos: number; minutos_sem_pedido: number; periodos_sem_pedido: number; pedidos: number; pedidos_no_ar?: number; pedidos_outros?: number; carrinhos?: number; minutos_apos_vermelho: number; avisos_amarelos: number; avisos_vermelhos: number; avisos_marcacao?: number } | null;
  modelos: SummaryModel[];
  avisos: SummaryAlert[];
}

const db = supabase as any;
const min = (v: number | null | undefined) => v == null ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} min`;
const hour = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Resumo do ritmo da live (só leitura): uma leitura ao abrir a aba e no botão Atualizar. */
export function LivePaceSummary({ eventId }: { eventId: string }) {
  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { isAdmin } = useIsAdmin();

  const load = useCallback(async () => {
    setLoading(true);
    const { data: res, error: err } = await db.rpc("live_pace_summary", { p_event_id: eventId });
    setLoading(false);
    if (err) { setError(err.message); return; }
    setError(null);
    setData(res as Summary);
  }, [eventId]);
  useEffect(() => { void load(); }, [load]);

  const t = data?.totais;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">Ritmo da apresentação</h2>
          <p className="text-xs text-muted-foreground">Quanto tempo cada modelo ficou no ar e quanto pediu. Pedido = uma cliente pedindo um modelo (comentário com código e número, ou só o código em bolsa e acessório, ou carrinho criado). Comentário e carrinho da mesma cliente contam uma vez.</p>
        </div>
        <Button size="sm" variant="outline" onClick={load} disabled={loading} className="gap-1">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Atualizar
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">Não foi possível ler o resumo: {error}</p>}
      {!error && !loading && (!t || !t.periodos) && (
        <p className="rounded-md border p-4 text-sm text-muted-foreground">Ainda não há registro nesta live. O ritmo começa a ser guardado quando a apresentadora marca os produtos pela tela nova.</p>
      )}
      {t && t.periodos > 0 && (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Tempo apresentando" value={min(t.minutos)} />
            <Stat label="Em produto sem pedido" value={min(t.minutos_sem_pedido)} hint={`${t.periodos_sem_pedido} de ${t.periodos} apresentações`} strong />
            <Stat label="Depois do aviso vermelho" value={min(t.minutos_apos_vermelho)} hint={`${t.avisos_vermelhos} vermelhos · ${t.avisos_amarelos} amarelos${t.avisos_marcacao ? ` · ${t.avisos_marcacao} de marcação errada` : ""}`} />
            <Stat label="Pedidos da live" value={String(t.pedidos)}
              hint={t.pedidos_no_ar == null ? undefined : `${t.pedidos_no_ar} do produto no ar · ${t.pedidos_outros ?? 0} de outros produtos ou sem produto marcado${t.carrinhos != null ? ` · ${t.carrinhos} ${t.carrinhos === 1 ? "carrinho criado" : "carrinhos criados"}` : ""}`} />
          </div>
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="bg-muted text-left text-xs">
                <tr><th className="p-2">Modelo</th><th className="p-2">Tempo no ar</th><th className="p-2">Cores</th><th className="p-2">Pedidos</th><th className="p-2">Fora da marcação</th><th className="p-2">1º pedido em</th><th className="p-2">Depois do vermelho</th></tr>
              </thead>
              <tbody>
                {data!.modelos.map((m, i) => (
                  <tr key={m.master_id || `sem-${i}`} className="border-t">
                    <td className="p-2 font-medium">
                      {paceModelName(m.modelo)}{m.vezes > 1 ? <span className="text-xs text-muted-foreground"> · {m.vezes} vezes</span> : null}
                      {m.marcado === false && <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">não foi marcado</span>}
                    </td>
                    <td className="p-2 tabular-nums">{min(m.minutos)}</td>
                    <td className="p-2 tabular-nums">{m.marcado === false ? "—" : m.cores}</td>
                    <td className={`p-2 tabular-nums ${m.pedidos === 0 ? "font-bold text-destructive" : ""}`}>{m.pedidos}</td>
                    <td className={`p-2 tabular-nums ${m.pedidos_fora ? "font-bold text-amber-600" : ""}`}>{m.pedidos_fora ? m.pedidos_fora : "—"}</td>
                    <td className="p-2 tabular-nums">{min(m.primeiro_pedido_min)}</td>
                    <td className="p-2 tabular-nums">{m.minutos_apos_vermelho > 0 ? min(m.minutos_apos_vermelho) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {data!.avisos.length > 0 && (
            <Card className="p-3">
              <h3 className="mb-2 text-sm font-semibold">Avisos mostrados ({data!.avisos.length})</h3>
              <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
                {data!.avisos.map((a, i) => (
                  <li key={i} className="flex flex-wrap gap-x-2 border-b py-1 last:border-0">
                    <span className="tabular-nums text-muted-foreground">{hour(a.em)}</span>
                    {a.tipo === "marcacao" ? (
                      <>
                        <span className="font-bold">Marcação errada</span>
                        <span>pediam {a.codigo} ({paceModelName(a.pedido)})</span>
                        <span className="text-muted-foreground">{a.modelo ? `marcado: ${paceModelName(a.modelo)}` : "nada marcado"}</span>
                        <span className="ml-auto text-muted-foreground">{a.trocou ? `marcou o certo em ${min(a.trocou_em_min)}` : "não marcou o certo"}</span>
                      </>
                    ) : (
                      <>
                        <span className={a.nivel === "vermelho" ? "font-bold text-destructive" : "font-bold text-amber-600"}>{a.nivel === "vermelho" ? "Vermelho" : "Amarelo"}</span>
                        <span>{paceModelName(a.modelo)}</span>
                        <span className="text-muted-foreground">{a.tipo === "parou" ? `último pedido há ${min(a.minutos)}` : `${min(a.minutos)} sem pedido`}</span>
                        <span className="ml-auto text-muted-foreground">{a.trocou ? `trocou em ${min(a.trocou_em_min)}` : "ainda no ar"}</span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      {isAdmin && data && <PaceSettings initial={normalizePaceConfig(data.config)} onSaved={load} />}
    </div>
  );
}

function Stat({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <Card className={`p-3 ${strong ? "border-destructive/50" : ""}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-xl font-extrabold tabular-nums ${strong ? "text-destructive" : ""}`}>{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

/** Tempos gerais dos avisos (só administrador). Vale em toda live; não existe chave por evento. */
function PaceSettings({ initial, onSaved }: { initial: PaceConfig; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(initial); }, [initial.enabled, initial.no_order_yellow, initial.no_order_red, initial.stalled_yellow, initial.stalled_red, initial.min_sizes, initial.sound, initial.grace_after_switch]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const value = normalizePaceConfig(form);
    if (value.no_order_red !== Number(form.no_order_red) || value.stalled_red !== Number(form.stalled_red)) {
      toast.error("O aviso vermelho não pode vir antes do amarelo"); return;
    }
    setSaving(true);
    const { error } = await db.from("app_settings").upsert({ key: "live_presenter_pace", value, updated_at: new Date().toISOString() }, { onConflict: "key" });
    setSaving(false);
    if (error) { toast.error("Não foi possível salvar: " + error.message); return; }
    toast.success("Tempos dos avisos salvos. Valem na próxima marcação de produto.");
    onSaved();
  };
  const field = (key: "no_order_yellow" | "no_order_red" | "stalled_yellow" | "stalled_red" | "min_sizes" | "grace_after_switch", label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`pace-${key}`} className="text-xs">{label}</Label>
      <Input id={`pace-${key}`} type="number" min={key === "min_sizes" || key === "grace_after_switch" ? 0 : 1} max={key === "min_sizes" ? 12 : key === "grace_after_switch" ? 30 : 120} value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: Number(e.target.value) }))} />
    </div>
  );

  return (
    <Card className="p-3">
      <button type="button" className="flex w-full items-center gap-2 text-left text-sm font-semibold" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Settings2 className="h-4 w-4" /> Tempos dos avisos (administrador)
        {!initial.enabled && <span className="rounded bg-destructive px-1.5 text-xs text-destructive-foreground">avisos desligados</span>}
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted-foreground">Vale em todas as lives, sem ninguém precisar ligar. Os minutos contam por modelo, não por cor.</p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            {field("no_order_yellow", "Sem pedido: amarelo (min)")}
            {field("no_order_red", "Sem pedido: vermelho (min)")}
            {field("stalled_yellow", "Parou de pedir: amarelo (min)")}
            {field("stalled_red", "Parou de pedir: vermelho (min)")}
            {field("min_sizes", "Poucos números: menos de")}
            {field("grace_after_switch", "Pedido após a troca vale por (min)")}
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm"><Switch checked={form.sound} onCheckedChange={(v) => setForm((f) => ({ ...f, sound: v }))} /> Som curto e baixo no aviso vermelho</label>
            <label className="flex items-center gap-2 text-sm"><Switch checked={form.enabled} onCheckedChange={(v) => setForm((f) => ({ ...f, enabled: v }))} /> Avisos ligados (desligue só em emergência)</label>
            <Button size="sm" className="ml-auto" onClick={save} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar tempos</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
