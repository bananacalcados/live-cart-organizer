import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import type { CentralItem, CentralType } from '@/lib/centralApi';

export interface CentralGroupSubmit { items: { item_id: string; quantity: number }[]; reason: string; detail: string; unused: boolean }

/** Pacote com vários pedidos: a cliente marca os itens e gera um único código de postagem. */
export default function CentralGroupForm({ type, items, ordersCount, busy, onSubmit }: {
  type: CentralType; items: CentralItem[]; ordersCount: number; busy: boolean; onSubmit: (data: CentralGroupSubmit) => void;
}) {
  const free = items.filter(i => !i.open);
  const [marked, setMarked] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [unused, setUnused] = useState(false);
  const valid = marked.length > 0 && !!reason && detail.trim().length >= 3;
  const toggle = (id: string, on: boolean) => setMarked(m => on ? [...new Set([...m, id])] : m.filter(x => x !== id));
  const acao = type === 'troca' ? 'trocar' : 'devolver';
  if (!free.length) return null;
  return <section className="space-y-5" aria-label="Itens do pacote">
    <p className="text-sm">Seus {ordersCount} pedidos vieram no mesmo pacote. Marque tudo o que vai {acao}: sai <strong>um único código de postagem</strong>.</p>
    <div className="space-y-2">
      <div className="flex items-center justify-between"><span className="font-semibold">Quais produtos?</span>
        <Button type="button" variant="outline" size="sm" onClick={() => setMarked(free.map(i => i.id))}>Marcar todos</Button></div>
      {free.map(i => <label key={i.id} className="flex items-start gap-3 rounded-md border p-3">
        <Checkbox checked={marked.includes(i.id)} onCheckedChange={v => toggle(i.id, v === true)} aria-label={`${i.name} ${i.size || ''}`} />
        <span className="min-w-0"><strong className="block break-words">{i.name}</strong><span className="text-sm text-muted-foreground">{i.size || 'Único'}{i.quantity > 1 ? ` · ${i.quantity} un.` : ''}{i.order_label ? ` · pedido de ${i.order_label}` : ''}</span></span>
      </label>)}
    </div>
    <div className="space-y-2"><label className="font-semibold" htmlFor="central-group-reason">Por que deseja {acao}?</label>
      <Select value={reason} onValueChange={setReason}>
        <SelectTrigger id="central-group-reason"><SelectValue placeholder="Escolha o motivo" /></SelectTrigger>
        <SelectContent><SelectItem value="tamanho">O tamanho não ficou bom</SelectItem><SelectItem value="nao_gostou">Não gostei / arrependimento</SelectItem><SelectItem value="defeito">O produto tem defeito</SelectItem><SelectItem value="produto_errado">Recebi outro produto</SelectItem><SelectItem value="outro">Outro motivo</SelectItem></SelectContent>
      </Select>
    </div>
    <div className="space-y-2"><label htmlFor="central-group-detail" className="font-semibold">Conte um pouco mais</label><Textarea id="central-group-detail" maxLength={1000} value={detail} onChange={e => setDetail(e.target.value)} /></div>
    <label className="flex items-start gap-3 text-sm"><Checkbox checked={unused} onCheckedChange={v => setUnused(v === true)} />Os produtos estão sem uso, com etiquetas e embalagem original.</label>
    <Button className="w-full" disabled={!valid || busy} onClick={() => onSubmit({ items: free.filter(i => marked.includes(i.id)).map(i => ({ item_id: i.id, quantity: i.quantity })), reason, detail, unused })}>
      {busy ? 'Enviando…' : `Gerar código de postagem (${marked.length} ${marked.length === 1 ? 'item' : 'itens'})`}
    </Button>
  </section>;
}
