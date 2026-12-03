import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { supabase } from '@/integrations/supabase/client';

type Work = { id: string; kind: string; customer_name: string | null; label: string | null; instance_id: string | null; status: string; reason: string };
type Page = { items: Work[]; total: number; orders: number; sales: number; memberships: number };
const LABELS: Record<string, string> = { order: 'Pedido da live', sale: 'Venda/Link', vip_group: 'Grupo VIP' };

export function PurchaseBanOpenWork({ banId }: { banId?: string }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [all, setAll] = useState(false);
  const query = useQuery({
    queryKey: ['purchase-ban', 'open-work', all ? null : banId, offset], enabled: open,
    staleTime: 30_000, refetchOnMount: false, refetchOnReconnect: false, refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('customer_purchase_ban_open_work_page', { p_ban_id: all ? undefined : banId, p_limit: 50, p_offset: offset });
      if (error) throw error;
      return data as unknown as Page;
    },
  });
  return <>
    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => { setOffset(0); setOpen(true); }}><ClipboardList className="h-4 w-4"/>Pedidos e grupos pendentes</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85dvh] max-w-3xl overflow-y-auto">
      <DialogHeader><DialogTitle>Banidos — pedidos e grupos pendentes</DialogTitle><DialogDescription>Pedidos preservados, sem novos pagamentos. Participantes não foram removidos dos grupos. Pós-venda continua liberado.</DialogDescription></DialogHeader>
      {banId && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={e => { setAll(e.target.checked); setOffset(0); }}/>Todos os clientes banidos</label>}
      {query.isFetching && <Loader2 aria-label="Carregando pendências" className="h-5 w-5 animate-spin"/>}
      {query.isError && <p role="alert" className="text-destructive">Não consegui consultar as pendências. <Button variant="outline" onClick={() => void query.refetch()}>Tentar novamente</Button></p>}
      {query.data && <>
        <p className="text-sm font-semibold">{query.data.orders} pedidos da live · {query.data.sales} vendas/links · {query.data.memberships} participações VIP</p>
        <ul className="divide-y divide-border">{query.data.items.map(item => <li key={`${item.kind}:${item.id}`} className="py-3 space-y-1 text-sm">
          <p className="font-bold">{item.customer_name && item.customer_name !== 'invite' ? item.customer_name : 'Cliente identificado pelo banimento'} · {LABELS[item.kind]}</p>
          <p className="break-words">{item.label === '[object Object]' ? 'Grupo sem nome válido' : item.label} {item.instance_id && `· Instância ${item.instance_id.slice(0, 8)}`}</p>
          <p className="break-all text-xs text-muted-foreground">{item.id} · {item.status}</p><p className="break-words">Motivo: {item.reason}</p>
        </li>)}</ul>
        {!query.data.total && <p className="text-muted-foreground">Nenhum pedido ou grupo pendente.</p>}
        <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Anterior</Button><span className="text-sm">{query.data.total ? offset + 1 : 0}–{Math.min(offset + 50, query.data.total)} de {query.data.total}</span><Button variant="outline" disabled={offset + 50 >= query.data.total} onClick={() => setOffset(offset + 50)}>Próxima</Button></div>
      </>}
    </DialogContent></Dialog>
  </>;
}