import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { setMarketingAuthorization } from "@/lib/marketing/templateGate";
import { TemplateCategoryBadge } from "./TemplateCategoryBadge";

interface Row { template: string; category: string | null; status: string | null; authorizedBy: string | null; authorizedAt: string | null }

/**
 * Modelos deste fluxo que a Meta classifica como marketing (ou que não estão aprovados) e a autorização de cada um.
 * Sem autorização o servidor não envia. Só administrador liga; cópia do fluxo nasce sem autorização.
 */
export function FlowMarketingAuthorization({ flowId, reloadKey }: { flowId: string; reloadKey?: unknown }) {
  const { isAdmin } = useIsAdmin();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data: steps } = await supabase.from("automation_steps").select("action_config").eq("flow_id", flowId).eq("action_type", "send_template");
    const names = Array.from(new Set((steps || []).map((s: any) => String(s.action_config?.templateName || "")).filter(Boolean)));
    if (names.length === 0) { setRows([]); return; }
    const [{ data: cats }, { data: auths }] = await Promise.all([
      supabase.from("meta_template_categories").select("template_name, category, correct_category, status, checked_at").in("template_name", names).order("checked_at", { ascending: false }),
      supabase.from("meta_marketing_authorizations").select("template_name, authorized_by_name, authorized_at").eq("origin_kind", "flow").eq("origin_id", flowId),
    ]);
    setRows(names.map((template) => {
      const all = (cats || []).filter((c: any) => c.template_name === template);
      // Várias instâncias podem ter o mesmo nome: mostra a pior (marketing ganha), como o servidor faz.
      const c: any = all.find((x: any) => String(x.correct_category || x.category).toUpperCase() === "MARKETING") || all.find((x: any) => x.status !== "APPROVED") || all[0];
      const a: any = (auths || []).find((x: any) => x.template_name === template);
      return { template, category: c ? (c.correct_category || c.category) : null, status: c?.status ?? null, authorizedBy: a?.authorized_by_name ?? (a ? "administrador" : null), authorizedAt: a?.authorized_at ?? null };
    }));
  }, [flowId]);

  useEffect(() => { void load(); }, [load, reloadKey]);

  const risky = rows.filter((r) => String(r.category || "").toUpperCase() === "MARKETING" || (r.status && r.status !== "APPROVED") || r.authorizedAt);
  if (risky.length === 0) return null;

  const toggle = async (r: Row) => {
    setBusy(r.template);
    const err = await setMarketingAuthorization({ kind: "flow", id: flowId }, r.template, !r.authorizedAt);
    setBusy(null);
    if (err) { toast.error(err); return; }
    toast.success(r.authorizedAt ? "Autorização retirada." : "Envio como marketing autorizado para este fluxo.");
    void load();
  };

  return (
    <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs" data-testid="flow-marketing-authorization">
      <p className="flex items-center gap-1 font-semibold text-destructive"><AlertTriangle className="h-3.5 w-3.5" />Conferência de categoria na Meta</p>
      {risky.map((r) => {
        const marketing = String(r.category || "").toUpperCase() === "MARKETING";
        return (
          <div key={r.template} className="flex flex-wrap items-center gap-2 rounded border border-destructive/30 bg-background/60 p-2">
            <span className="font-mono">{r.template}</span>
            <TemplateCategoryBadge category={r.category} />
            <span className="flex-1 min-w-[120px] text-muted-foreground">
              {r.status && r.status !== "APPROVED" ? "Não aprovado na Meta: não envia."
                : r.authorizedAt ? `Marketing autorizado por ${r.authorizedBy} em ${new Date(r.authorizedAt).toLocaleString("pt-BR")}.`
                : marketing ? "É marketing na Meta: este fluxo não envia este modelo sem autorização." : "Autorização gravada, mas o modelo não é mais marketing."}
            </span>
            {isAdmin && (marketing || r.authorizedAt) && (!r.status || r.status === "APPROVED" || r.authorizedAt) && (
              <Button size="sm" variant={r.authorizedAt ? "outline" : "destructive"} className="h-7 text-xs" disabled={busy === r.template} onClick={() => void toggle(r)}>
                {r.authorizedAt ? "Retirar autorização" : "Autorizar como marketing"}
              </Button>
            )}
          </div>
        );
      })}
      {!isAdmin && <p className="text-muted-foreground">Só um administrador pode autorizar o envio como marketing.</p>}
    </div>
  );
}
