import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

const DAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
type Row = { on: boolean; opens: string; closes: string };

/** Admin-only: store business hours (America/Sao_Paulo) and the general push switch. Empty store = no pushes. */
export function MobileStoreHours({ stores }: { stores: { id: string; name: string }[] }) {
  const qc = useQueryClient();
  const admin = useQuery({ queryKey: ["m-pdv-is-admin"], staleTime: 10 * 60_000, queryFn: async () => {
    const { data: u } = await supabase.auth.getUser(); if (!u.user) return false;
    const { data } = await supabase.rpc("has_role", { _user_id: u.user.id, _role: "admin" }); return !!data;
  } });
  const sw = useQuery({ queryKey: ["m-pdv-push-switch"], enabled: !!admin.data, queryFn: async () => {
    const { data } = await supabase.from("app_settings").select("value").eq("key", "pos_mobile_push").maybeSingle(); return data?.value === "on";
  } });
  const [store, setStore] = useState(stores[0]?.id || "");
  const hours = useQuery({ queryKey: ["m-pdv-hours", store], enabled: !!admin.data && !!store, queryFn: async () => {
    const { data, error } = await supabase.from("pos_store_business_hours").select("weekday,opens_at,closes_at").eq("store_id", store); if (error) throw error; return data;
  } });
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { if (!hours.data) return; setRows(DAYS.map((_, d) => { const h = hours.data.find((x) => x.weekday === d); return { on: !!h, opens: h?.opens_at?.slice(0, 5) || "", closes: h?.closes_at?.slice(0, 5) || "" }; })); }, [hours.data]);
  const [busy, setBusy] = useState(false);
  if (!admin.data) return null;

  const save = async () => {
    const bad = rows.find((r) => r.on && (!r.opens || !r.closes || r.closes <= r.opens));
    if (bad) { toast.error("Confira os horários: o fechamento precisa ser depois da abertura."); return; }
    setBusy(true);
    try {
      const off = rows.map((r, d) => (r.on ? null : d)).filter((d) => d !== null) as number[];
      const on = rows.map((r, d) => ({ r, d })).filter((x) => x.r.on).map(({ r, d }) => ({ store_id: store, weekday: d, opens_at: r.opens, closes_at: r.closes, updated_at: new Date().toISOString() }));
      if (off.length) { const { error } = await supabase.from("pos_store_business_hours").delete().eq("store_id", store).in("weekday", off); if (error) throw error; }
      if (on.length) { const { error } = await supabase.from("pos_store_business_hours").upsert(on, { onConflict: "store_id,weekday" }); if (error) throw error; }
      await qc.invalidateQueries({ queryKey: ["m-pdv-hours", store] }); toast.success("Horário salvo");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = async (v: boolean) => {
    setBusy(true);
    try { const { error } = await supabase.rpc("pos_mobile_push_set", { p_on: v }); if (error) throw error; await qc.invalidateQueries({ queryKey: ["m-pdv-push-switch"] }); toast.success(v ? "Avisos ligados" : "Avisos desligados"); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="font-semibold">Avisos do celular (admin)</p>
      <label className="flex min-h-12 items-center justify-between"><span>Interruptor geral</span><Switch checked={!!sw.data} disabled={busy || sw.isLoading} onCheckedChange={toggle} /></label>
      <p className="text-sm font-semibold">Horário da loja (horário de Brasília)</p>
      <select className="h-12 w-full rounded-md border bg-background px-3" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Loja">
        {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {hours.isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : rows.map((r, d) => (
        <div key={d} className="flex items-center gap-2">
          <label className="flex w-16 items-center gap-2"><Checkbox checked={r.on} onCheckedChange={(v) => setRows((p) => p.map((x, i) => (i === d ? { ...x, on: !!v } : x)))} />{DAYS[d]}</label>
          <Input type="time" className="h-11" disabled={!r.on} value={r.opens} aria-label={`Abre ${DAYS[d]}`} onChange={(e) => setRows((p) => p.map((x, i) => (i === d ? { ...x, opens: e.target.value } : x)))} />
          <Input type="time" className="h-11" disabled={!r.on} value={r.closes} aria-label={`Fecha ${DAYS[d]}`} onChange={(e) => setRows((p) => p.map((x, i) => (i === d ? { ...x, closes: e.target.value } : x)))} />
        </div>
      ))}
      <p className="text-xs text-muted-foreground">Dia sem marcar = loja fechada, sem avisos.</p>
      <Button className="h-12 w-full" disabled={busy} onClick={save}>Salvar horário</Button>
    </div>
  );
}
