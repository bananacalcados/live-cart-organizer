import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { exchangeBadgeLabel, isOpenExchange, reverseTrackingLine, type SaleExchange } from '@/lib/chat/saleExchanges';

const br = (d: string | null) => d ? d.split('-').reverse().join('/') : '';
/** Etiqueta curta para a lista de pedidos. */
export function MobileExchangeTag({ rows }: { rows?: SaleExchange[] }) {
  const open = (rows || []).filter(isOpenExchange);
  if (!open.length) return null;
  return <span className="mt-1 block rounded bg-violet-600 px-2 py-0.5 text-xs font-bold text-white">{exchangeBadgeLabel(open[0])}{open.length > 1 ? ` (+${open.length - 1})` : ''}</span>;
}
/** Bloco completo no detalhe do pedido. */
export function MobileSaleExchanges({ rows, loading }: { rows?: SaleExchange[]; loading?: boolean }) {
  if (loading) return <p className="text-sm text-muted-foreground">Carregando trocas e devoluções…</p>;
  if (!rows?.length) return null;
  return <section className="space-y-2"><h3 className="font-bold">Trocas e devoluções</h3>{rows.map(e => {
    const tr = reverseTrackingLine(e);
    return <div key={e.id} className="space-y-1 rounded-lg border p-3 text-sm">
      <p><strong>{e.tipo === 'devolucao' ? 'Devolução' : 'Troca'} {e.codigo}</strong> · {new Date(e.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p>
      <p>{exchangeBadgeLabel(e)}</p>
      {e.reverse_code ? <div className="flex items-center gap-2"><span>Postagem: <span className="font-mono">{e.reverse_code}</span>{e.valid_until ? ` · válido até ${br(e.valid_until)}` : ''}</span>
        <Button size="icon" variant="ghost" className="h-10 w-10 shrink-0" aria-label="Copiar código de postagem" onClick={() => void navigator.clipboard.writeText(e.reverse_code || '').then(() => toast.success('Código copiado'))}><Copy className="h-4 w-4" /></Button></div>
        : <p className="text-muted-foreground">Código de postagem ainda não gerado</p>}
      {tr ? <p className="font-semibold">{tr}</p> : e.reverse_code ? <p className="text-muted-foreground">Situação da postagem indisponível</p> : null}
    </div>;
  })}</section>;
}
