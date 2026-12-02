import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, Loader2 } from "lucide-react";
import { ChangeAreaPasswordButton } from "@/components/pos/ChangeAreaPasswordButton";

interface Row { dia: string; expedidor: string; leituras_ok: number; divergencias: number; liberacoes: number; faltas_estoque: number }

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); };

/** Relatório simples de divergências da bipagem por expedidor e dia (1 consulta ao abrir/trocar datas). */
export function ExpDivergenceReport() {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(daysAgo(7));
  const [to, setTo] = useState(today());
  const q = useQuery({
    queryKey: ["expedition_divergence_report", from, to],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as any)("expedition_divergence_report", { p_from: from, p_to: to, p_limit: 200, p_offset: 0 });
      if (error) throw error;
      return (data || []) as Row[];
    },
  });
  return (
    <>
      <Button variant="outline" className="h-12" onClick={() => setOpen(true)}>
        <AlertTriangle className="h-4 w-4 mr-1" /> Divergências
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle className="text-xl font-black">Divergências da bipagem por expedidor</DialogTitle></DialogHeader>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm font-semibold">De<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="text-sm font-semibold">Até<Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <div className="ml-auto"><ChangeAreaPasswordButton area="expedicao" label="Senha de liberação" /></div>
          </div>
          {q.isLoading ? <Loader2 className="h-6 w-6 animate-spin" /> : q.error ? (
            <p className="text-destructive">Não consegui carregar o relatório.</p>
          ) : !q.data?.length ? <p className="text-muted-foreground">Nenhuma leitura no período.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left border-b">
                <th className="py-2">Dia</th><th>Expedidor</th><th className="text-right">Caixas certas</th>
                <th className="text-right">Produto errado</th><th className="text-right">Liberações</th><th className="text-right">Falta de estoque</th>
              </tr></thead>
              <tbody>{q.data.map((r) => (
                <tr key={`${r.dia}-${r.expedidor}`} className="border-b">
                  <td className="py-2">{new Date(`${r.dia}T12:00:00`).toLocaleDateString("pt-BR")}</td>
                  <td className="font-semibold">{r.expedidor}</td>
                  <td className="text-right">{r.leituras_ok}</td>
                  <td className={`text-right font-black ${Number(r.divergencias) > 0 ? "text-destructive" : ""}`}>{r.divergencias}</td>
                  <td className="text-right">{r.liberacoes}</td>
                  <td className="text-right">{r.faltas_estoque}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
