import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { format } from "date-fns";

type Rank = { chave: string; casos: number; ultimo: string; numeracoes: string | null };
type Row = { id: string; occurred_at: string; customer_name: string | null; product_name: string | null; color: string | null; size: string | null; sku: string | null; supplier: string | null; description: string | null; photo_url: string | null };

const PERIODS: Record<string, number> = { "30": 30, "90": 90, "180": 180 };

/** Relatório de defeitos: ranking por produto/fornecedor (agregado no servidor) e últimos 50 casos. */
export function DefectReportPanel() {
  const [days, setDays] = useState("90");
  const [group, setGroup] = useState<"produto" | "fornecedor">("produto");
  const [rank, setRank] = useState<Rank[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    const to = new Date(Date.now() + 864e5).toISOString();
    const from = new Date(Date.now() - PERIODS[days] * 864e5).toISOString();
    setLoading(true);
    Promise.all([
      supabase.rpc("product_defect_ranking", { p_from: from, p_to: to, p_group: group, p_limit: 50, p_offset: 0 }),
      supabase.from("product_defect_reports").select("id,occurred_at,customer_name,product_name,color,size,sku,supplier,description,photo_url")
        .gte("occurred_at", from).order("occurred_at", { ascending: false }).limit(50),
    ]).then(([r, l]) => {
      if (!alive) return;
      setRank((r.data as Rank[]) ?? []); setRows((l.data as Row[]) ?? []); setLoading(false);
    });
    return () => { alive = false; };
  }, [days, group]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="30">Últimos 30 dias</SelectItem>
            <SelectItem value="90">Últimos 90 dias</SelectItem>
            <SelectItem value="180">Últimos 180 dias</SelectItem>
          </SelectContent>
        </Select>
        <Button variant={group === "produto" ? "default" : "outline"} onClick={() => setGroup("produto")}>Por produto</Button>
        <Button variant={group === "fornecedor" ? "default" : "outline"} onClick={() => setGroup("fornecedor")}>Por fornecedor/marca</Button>
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Ranking de defeitos {loading && "…"}</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>{group === "produto" ? "Produto" : "Fornecedor/marca"}</TableHead><TableHead>Casos</TableHead><TableHead>Numerações</TableHead><TableHead>Último</TableHead></TableRow></TableHeader>
            <TableBody>
              {rank.map((r) => (
                <TableRow key={r.chave}><TableCell>{r.chave}</TableCell><TableCell className="font-semibold">{r.casos}</TableCell><TableCell>{r.numeracoes ?? "—"}</TableCell><TableCell>{format(new Date(r.ultimo), "dd/MM/yyyy")}</TableCell></TableRow>
              ))}
              {!rank.length && !loading && <TableRow><TableCell colSpan={4} className="text-muted-foreground">Nenhum defeito no período.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Últimos casos</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Data</TableHead><TableHead>Cliente</TableHead><TableHead>Produto</TableHead><TableHead>Nº</TableHead><TableHead>SKU</TableHead><TableHead>Descrição</TableHead><TableHead>Foto</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{format(new Date(r.occurred_at), "dd/MM/yyyy")}</TableCell>
                  <TableCell>{r.customer_name ?? "—"}</TableCell>
                  <TableCell>{[r.product_name, r.color].filter(Boolean).join(" · ") || "—"}{r.supplier ? <div className="text-xs text-muted-foreground">{r.supplier}</div> : null}</TableCell>
                  <TableCell>{r.size ?? "—"}</TableCell>
                  <TableCell className="text-xs">{r.sku ?? "—"}</TableCell>
                  <TableCell className="max-w-xs text-xs">{r.description ?? "—"}</TableCell>
                  <TableCell>{r.photo_url ? <a href={r.photo_url} target="_blank" rel="noreferrer" className="underline">ver</a> : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
