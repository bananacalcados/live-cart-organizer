import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { categoryInfo, setMarketingAuthorization } from "@/lib/marketing/templateGate";

interface AlertRow {
  id: string; template_name: string; new_category: string; previous_category: string | null;
  origin_kind: string | null; origin_id: string | null; origin_label: string | null; reason: string | null; detected_at: string;
}

const ORIGIN_LABEL: Record<string, string> = {
  dispatch: "Disparo", flow: "Fluxo", campanha_auto: "Campanha", campanha_tamanho: "Campanha por tamanho", event_bulk_send: "Envio da live",
  live_campaign: "Campanha da live", event_followup: "Follow-up da live", ads_nurture: "Nutrição de anúncios", pos_task: "Tarefas do PDV",
  dispatch_link: "Link de disparo", massa: "Envio em massa", automacao: "Automação", individual: "Envio individual",
};

/** Faixa vermelha: modelos barrados pela trava de categoria. `kinds` filtra por origem (ex.: só fluxos). */
export function TemplateGateAlerts({ kinds }: { kinds?: string[] }) {
  const [rows, setRows] = useState<AlertRow[]>([]);
  const [open, setOpen] = useState(false);
  const { isAdmin } = useIsAdmin();
  const kindsKey = (kinds || []).join(",");

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("list_unack_template_alerts");
    if (error) return;
    const wanted = kindsKey ? kindsKey.split(",") : null;
    setRows(((data || []) as unknown as AlertRow[]).filter((r) => !wanted || (r.origin_kind && wanted.includes(r.origin_kind))));
  }, [kindsKey]);

  useEffect(() => { void load(); }, [load]);

  const acknowledge = async (ids: string[]) => {
    const { data: auth } = await supabase.auth.getUser();
    const { error } = await supabase.from("meta_template_category_alerts")
      .update({ acknowledged: true, acknowledged_by: auth.user?.id ?? null, acknowledged_at: new Date().toISOString() })
      .in("id", ids);
    if (error) { toast.error("Não foi possível marcar como visto."); return; }
    setRows((prev) => prev.filter((r) => !ids.includes(r.id)));
  };

  // Autorização vale só para aquela origem (disparo, fluxo, campanha) e aquele modelo; o servidor confere se é administrador.
  const authorize = async (r: AlertRow) => {
    if (!r.origin_kind || !r.origin_id) return;
    const err = await setMarketingAuthorization({ kind: r.origin_kind, id: r.origin_id }, r.template_name, true);
    if (err) { toast.error(err); return; }
    toast.success("Envio como marketing autorizado para esta origem.");
    await acknowledge([r.id]);
  };
  const canAuthorize = (r: AlertRow) => isAdmin && r.new_category === "MARKETING" && !!r.origin_id
    && !["massa", "automacao", "individual", "campanha_tamanho"].includes(r.origin_kind || "");

  if (rows.length === 0) return null;
  const templates = Array.from(new Set(rows.map((r) => r.template_name)));

  return (
    <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive" data-testid="template-gate-alerts">
      <div className="flex items-start gap-2">
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="font-semibold">
            {rows.length === 1 ? "1 envio foi barrado" : `${rows.length} envios estão barrados`} pela conferência de categoria da Meta
          </p>
          <p className="text-xs opacity-90 truncate">Modelos: {templates.slice(0, 6).join(", ")}{templates.length > 6 ? ` e mais ${templates.length - 6}` : ""}</p>
        </div>
        <Button size="sm" variant="outline" className="h-7 text-xs border-destructive/50 text-destructive" onClick={() => setOpen((v) => !v)}>
          {open ? "Fechar" : "Ver detalhes"}
        </Button>
      </div>
      {open && (
        <ul className="mt-3 space-y-2 max-h-72 overflow-y-auto">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start gap-2 rounded border border-destructive/30 bg-background/60 p-2 text-foreground">
              <div className="flex-1 min-w-0 text-xs">
                <p className="font-medium">
                  {ORIGIN_LABEL[r.origin_kind || ""] || "Envio"}{r.origin_label ? `: ${r.origin_label}` : ""} · {r.template_name} · {categoryInfo(r.new_category).label}
                </p>
                <p className="text-muted-foreground">{r.reason || "Envio barrado pela conferência de categoria."}</p>
              </div>
              {canAuthorize(r) && (
                <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => void authorize(r)}>Autorizar como marketing</Button>
              )}
              {isAdmin && (
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void acknowledge([r.id])}>
                  <Check className="h-3 w-3 mr-1" />Visto
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
