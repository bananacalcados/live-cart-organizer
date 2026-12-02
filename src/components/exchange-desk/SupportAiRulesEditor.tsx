import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

type Rule = { id: string; titulo: string; texto: string; ativo: boolean; ordem: number };
type Report = { outcome: string; total: number };

/** Regras do atendimento IA (só admin): textos curtos que o agente segue em todas as respostas. */
export function SupportAiRulesEditor() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [report, setReport] = useState<Report[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const load = async () => {
    const [{ data, error }, rep] = await Promise.all([
      supabase.from("support_ai_rules").select("id,titulo,texto,ativo,ordem").order("ordem").limit(100),
      supabase.rpc("support_free_mode_report", { p_days: 7 }),
    ]);
    if (error) toast.error("Não consegui carregar as regras"); else setRules(data ?? []);
    setReport((rep.data as Report[] | null) ?? []);
  };
  useEffect(() => { void load(); }, []);
  const edit = (id: string, patch: Partial<Rule>) => setRules((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const save = async (r: Rule) => {
    setSaving(r.id);
    const { error } = await supabase.from("support_ai_rules").update({ titulo: r.titulo.trim(), texto: r.texto.trim(), ativo: r.ativo, ordem: r.ordem, updated_at: new Date().toISOString() }).eq("id", r.id);
    setSaving(null);
    if (error) toast.error("Não salvou: " + error.message); else toast.success("Regra salva");
  };
  const add = async () => {
    const { error } = await supabase.from("support_ai_rules").insert({ titulo: "Nova regra", texto: "Escreva a regra aqui.", ordem: (rules.at(-1)?.ordem ?? 0) + 10 });
    if (error) toast.error("Não criou: " + error.message); else void load();
  };
  const remove = async (id: string) => {
    if (!confirm("Apagar esta regra?")) return;
    const { error } = await supabase.from("support_ai_rules").delete().eq("id", id);
    if (error) toast.error("Não apagou: " + error.message); else void load();
  };
  const solved = report.find((r) => r.outcome === "resolvida_sem_equipe")?.total ?? 0;
  const team = report.filter((r) => r.outcome.startsWith("equipe:"));
  return (
    <div className="rounded-lg border p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Regras do atendimento IA</h3>
        <Button size="sm" variant="outline" onClick={add}>Adicionar regra</Button>
      </div>
      {rules.map((r) => (
        <div key={r.id} className="space-y-2 rounded border p-3">
          <div className="flex items-center gap-2">
            <Input value={r.titulo} maxLength={120} onChange={(e) => edit(r.id, { titulo: e.target.value })} />
            <Switch checked={r.ativo} onCheckedChange={(v) => edit(r.id, { ativo: v })} aria-label="Regra ativa" />
          </div>
          <Textarea value={r.texto} maxLength={800} rows={2} onChange={(e) => edit(r.id, { texto: e.target.value })} />
          <div className="flex gap-2">
            <Button size="sm" disabled={saving === r.id || !r.titulo.trim() || !r.texto.trim()} onClick={() => save(r)}>Salvar</Button>
            <Button size="sm" variant="ghost" onClick={() => remove(r.id)}>Apagar</Button>
          </div>
        </div>
      ))}
      <div className="rounded border p-3 text-sm space-y-1">
        <div className="font-medium">Conversa livre (teste, últimos 7 dias)</div>
        <div>Resolveria sem equipe: {solved} · Mandaria para equipe: {team.reduce((a, b) => a + Number(b.total), 0)}</div>
        {team.map((t) => <div key={t.outcome} className="text-muted-foreground">{t.outcome.replace("equipe:", "")}: {t.total}</div>)}
      </div>
    </div>
  );
}
