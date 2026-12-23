import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

export function EventRaffleParticipants({ handles, selected, participants, onSave }: {
  handles: string[]; selected: string | null;
  participants: { phone: string; display_name: string | null; eligible: boolean }[];
  onSave: (handles: string[], selected: string | null) => Promise<void>;
}) {
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (next: string[], winner: string | null) => {
    setSaving(true);
    try { await onSave(next, winner); setInput(""); }
    catch (e: any) { toast.error(e.message || "Não foi possível salvar"); }
    finally { setSaving(false); }
  };
  const add = () => {
    const additions = input.split(/[\s,;]+/).filter(Boolean).map(h => h.replace(/^@+/, "").toLowerCase());
    if (!additions.length || additions.some(h => !/^[a-z0-9_][a-z0-9_.]{0,29}$/.test(h))) {
      toast.error("Informe um @ válido; separe vários por espaço ou vírgula"); return;
    }
    const next = [...new Set([...handles, ...additions])];
    if (next.length > 200) { toast.error("Máximo de 200 participantes adicionados"); return; }
    void save(next, selected);
  };
  return <div className="rounded-lg border p-3 space-y-3">
    <p className="text-sm font-medium">Adicionar outros Instagram</p>
    <p className="text-xs text-muted-foreground">Os @ adicionados concorrem por inclusão manual, fora dos filtros de cadastro e compra. Quem já ganhou continua excluído. Sem telefone confirmado, a entrega do prêmio é manual.</p>
    <div className="flex gap-2">
      <Input aria-label="Instagram para adicionar" placeholder="@cliente, @outra_cliente" value={input} disabled={saving} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <Button variant="outline" size="sm" disabled={saving || !input.trim()} onClick={add}>Adicionar @</Button>
    </div>
    <div className="flex gap-2 flex-wrap">{handles.map(h => <Badge key={h} variant="secondary" className="gap-2">@{h}<button type="button" aria-label={`Remover @${h}`} disabled={saving} onClick={() => void save(handles.filter(x => x !== h), null)}>×</button></Badge>)}</div>
    <label className="text-sm font-medium" htmlFor="raffle-winner">Escolha do ganhador</label>
    <Select value={selected || "random"} disabled={saving} onValueChange={v => void save(handles, v === "random" ? null : v)}>
      <SelectTrigger aria-label="Escolha do ganhador"><SelectValue placeholder="Aleatório" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="random">Aleatório — sortear entre os elegíveis</SelectItem>
        {participants.filter(p => p.eligible).map(p => <SelectItem key={p.phone} value={p.phone}>{p.display_name || "Cliente"}</SelectItem>)}
      </SelectContent>
    </Select>
    {selected && <p className="text-xs text-muted-foreground">Resultado definido pela equipe: esse participante ganha o primeiro prêmio. A escolha aparece identificada também no overlay; demais prêmios são aleatórios.</p>}
  </div>;
}
