import { useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { toast } from 'sonner';
import type { ExpOrder } from './expeditionTypes';
import { expeditionQueueRank } from './maximumPriority';
import type { ExchangeLock } from '@/lib/pos/exchangeReplacementLock';

interface Result { status: string; remaining: number; moved: number; product_name?: string; variant_name?: string; size?: string }
interface Job { code: string; action: 'scan' | 'missing'; id: string; ids: string[] }
interface Props { orders: ExpOrder[]; onRefresh: () => void; guard?: (ids: string[], action: string) => Promise<boolean>;
  exchangeLocks?: Record<string, ExchangeLock>;
  /** Celular: leitor pela câmera. Cada leitura entra na mesma fila do Enter (1 par por leitura). */
  renderCamera?: (onScan: (code: string) => void) => React.ReactNode;
  /** Onde o bipe procura; no celular é a fila inteira, não só a página aberta. */
  scopeHint?: string }

/** Fila local serial: cada Enter é um par. A reexecução de uma falha conserva a chave, nunca soma duas vezes. */
export function ExpGeneralPickingScan({ orders, onRefresh, guard, renderCamera, scopeHint = 'A busca considera os pedidos desta lista.', exchangeLocks }: Props) {
  const [code, setCode] = useState('');
  const [session, setSession] = useState<{ code: string; ids: string[]; result: Result } | null>(null);
  const sessionRef = useRef<typeof session>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Job | null>(null);
  const failedRef = useRef<Job | null>(null);
  const queue = useRef<Job[]>([]);
  const running = useRef(false);
  const changed = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const modalField = useRef<HTMLInputElement>(null);
  const finish = () => {
    setSession(null); sessionRef.current = null;
    if (changed.current) { changed.current = false; onRefresh(); }
    field.current?.focus();
  };
  const drain = async () => {
    if (running.current || failedRef.current) return;
    running.current = true; setBusy(true);
    while (queue.current.length) {
      const job = queue.current.shift()!;
      try {
        if (guard && !(await guard(job.ids, job.action === 'scan' ? 'separar por bipagem' : 'informar pares em falta'))) continue;
        const { data, error } = await supabase.rpc('expedition_pick_scan' as any, { p_sale_ids: job.ids, p_code: job.code, p_request_id: job.id, p_action: job.action });
        if (error) throw error;
        const result = data as unknown as Result;
        if (!result || result.status !== 'ok') { toast.error('Código sem par pendente na Separação. Confira a caixa e os filtros da lista.'); if (sessionRef.current) { sessionRef.current = null; setSession(null); changed.current = true; } continue; }
        changed.current = true;
        if (result.remaining > 0) {
          const next = { code: job.code, ids: job.ids, result };
          sessionRef.current = next; setSession(next);
        } else {
          sessionRef.current = null; setSession(null);
          toast.success(job.action === 'missing' ? `${result.moved} par(es) em Aguardando. Os bipados estão na Conferência.` : 'Par separado para a Conferência.');
        }
      } catch (e: any) {
        failedRef.current = job; setFailed(job);
        toast.error(e.message || 'Não foi possível confirmar o bipe. Tente de novo sem bipar outro par.');
        break;
      }
    }
    running.current = false; setBusy(false);
    if (!sessionRef.current && !failedRef.current) finish();
    else modalField.current?.focus();
  };
  const submit = (action: Job['action'] = 'scan', read?: string) => {
    if (failedRef.current) return;
    const current = sessionRef.current;
    const raw = action === 'missing' ? current?.code : (read ?? code).trim();
    if (!raw) return;
    if (current && raw.replace(/\s/g,'').toUpperCase() !== current.code.replace(/\s/g,'').toUpperCase()) {
      toast.error('Bipe o mesmo produto desta janela ou feche para separar outro.'); setCode(''); return;
    }
    const lockFor = (order: ExpOrder) => exchangeLocks?.[order.id] ?? order.exchangeLock;
    const ids = current?.ids || [...new Set(orders.filter(o => !o.load_gaps?.includes('items')).sort((a, b) => expeditionQueueRank(a, lockFor(a)) - expeditionQueueRank(b, lockFor(b)) || +new Date(a.created_at) - +new Date(b.created_at)).map(o => o.id))];
    if (!ids.length) { toast.error('Carregue os itens antes de bipar.'); return; }
    queue.current.push({ code: raw, action, ids, id: crypto.randomUUID() });
    setCode(''); void drain();
  };
  const retry = () => {
    if (!failedRef.current) return;
    queue.current.unshift(failedRef.current); failedRef.current = null; setFailed(null); void drain();
  };
  const fieldProps = { value: code, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCode(e.target.value), onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }, disabled: !!failed };
  // Uma câmera só: fora da janela enquanto não há pares faltando, dentro dela depois.
  const camera = renderCamera?.((read) => submit('scan', read));
  return <div className="rounded-lg border-2 border-exp-pick p-4 space-y-2">
    <Label htmlFor="general-picking-code" className="text-lg font-black">Bipagem geral da Separação</Label>
    <div className="flex gap-2"><Input id="general-picking-code" ref={field} placeholder="Bipe o código da caixa e pressione Enter" {...fieldProps} /><Button disabled={!!failed} onClick={() => submit()}>Separar par</Button></div>
    {!session && camera}
    <p className="text-sm text-pos-muted-text">Cada bipe separa 1 par. Na Conferência, bipe a caixa de novo. {scopeHint}</p>
    {busy && <p role="status">Confirmando bipagem…</p>}
    {failed && <div role="alert">Bipe não confirmado — não conte outro par ainda. <Button onClick={retry}>Tentar de novo o mesmo bipe</Button></div>}
    <Dialog open={!!session} onOpenChange={open => { if (!open && !running.current && !failedRef.current) finish(); }}>
      <DialogContent className="max-w-md"><DialogHeader><DialogTitle>{session?.result.remaining === 1 ? "Falta 1 par" : `Faltam ${session?.result.remaining} pares`}</DialogTitle></DialogHeader>
        <p className="font-bold">{[session?.result.product_name,session?.result.variant_name,session?.result.size].filter(Boolean).join(' · ')}</p>
        <DialogDescription>O par bipado já foi para a Conferência. Bipe os próximos ou informe que só tem os separados.</DialogDescription>
        <Label htmlFor="remaining-picking-code">Bipar mais um par</Label>
        <Input id="remaining-picking-code" ref={modalField} autoFocus {...fieldProps} />
        {session && camera}
        {failed && <Button onClick={retry}>Tentar de novo o mesmo bipe</Button>}
        <Button disabled={busy || !!failed} onClick={() => submit('missing')}>Só tenho os pares bipados</Button>
        <Button variant="outline" disabled={busy || !!failed} onClick={finish}>Continuar depois, sem marcar falta</Button>
      </DialogContent>
    </Dialog>
  </div>;
}
