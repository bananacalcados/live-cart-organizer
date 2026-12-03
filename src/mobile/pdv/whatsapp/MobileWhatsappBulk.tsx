import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCheck, Loader2 } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { supabase } from '@/integrations/supabase/client';
import { fetchContactInstances, type ContactInstance } from '@/lib/chat/mobileBulkActions';

/** Segurar ~0,5 s entra no modo seleção (como no WhatsApp); rolar cancela. */
export function useLongPress<T>(onLong: (item: T) => void, ms = 500) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), fired = useRef(false), start = useRef<{ x: number; y: number } | null>(null);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  return {
    bind: (item: T) => ({
      onTouchStart: (e: React.TouchEvent) => { fired.current = false; const t = e.touches[0]; start.current = t ? { x: t.clientX, y: t.clientY } : null; clear(); timer.current = setTimeout(() => { fired.current = true; navigator.vibrate?.(20); onLong(item); }, ms); },
      onTouchMove: (e: React.TouchEvent) => { const t = e.touches[0]; if (start.current && t && Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y) > 10) clear(); },
      onTouchEnd: clear, onTouchCancel: clear,
    }),
    /** true uma vez depois de um toque longo, para o clique seguinte não abrir a conversa. */
    consumed: () => { const f = fired.current; fired.current = false; return f; },
  };
}

export function MobileFinishSheet({ open, count, busy, onClose, onPick }: { open: boolean; count: number; busy: boolean; onClose: () => void; onPick: (reason: string) => void }) {
  const reasons = useQuery({ queryKey: ['m-wa-finish-reasons'], enabled: open, staleTime: 600000, queryFn: async () => {
    const { data, error } = await supabase.from('chat_finish_reasons').select('value,label,icon').eq('is_active', true).order('sort_order').limit(50);
    if (error) throw error; return data || [];
  } });
  return <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}><SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto rounded-t-2xl">
    <SheetHeader><SheetTitle>Finalizar {count > 1 ? `${count} conversas` : 'conversa'}</SheetTitle></SheetHeader>
    <p className="mt-1 text-sm text-muted-foreground">Sai da fila e volta quando a cliente mandar nova mensagem. Nenhuma mensagem é enviada.</p>
    {reasons.isLoading && <Loader2 className="mx-auto my-4 animate-spin" />}
    {reasons.isError && <p role="alert" className="mt-2 text-sm text-destructive">Não consegui carregar os motivos.</p>}
    <div className="mt-2">{reasons.data?.map(r => <button key={r.value} type="button" disabled={busy} className="flex min-h-12 w-full items-center gap-2 px-2 text-left text-base disabled:opacity-50" onClick={() => onPick(r.value)}>{r.icon && <span aria-hidden>{r.icon}</span>}{r.label}</button>)}</div>
    {busy && <Loader2 className="mx-auto my-3 animate-spin" />}
  </SheetContent></Sheet>;
}

const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
/** Carrega só ao abrir: em quais números nossos existe histórico com este telefone. */
export function MobileInstanceSheet({ open, storeId, phone, currentId, onClose, onPick }: { open: boolean; storeId: string; phone: string; currentId: string | null; onClose: () => void; onPick: (i: ContactInstance) => void }) {
  const list = useQuery({ queryKey: ['m-wa-contact-instances', storeId, phone], enabled: open, staleTime: 30000, queryFn: () => fetchContactInstances(storeId, phone) });
  return <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}><SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto rounded-t-2xl">
    <SheetHeader><SheetTitle>Conversar por qual número</SheetTitle></SheetHeader>
    {list.isLoading && <Loader2 className="mx-auto my-4 animate-spin" />}
    {list.isError && <p role="alert" className="mt-2 text-sm text-destructive">Não consegui carregar as instâncias.</p>}
    <div className="mt-2">{list.data?.map(i => { const active = i.id === currentId; const has = !!i.last_message_at;
      return <button key={i.id} type="button" disabled={!has || active} className={`flex min-h-14 w-full items-center justify-between gap-2 px-2 text-left disabled:opacity-60 ${active ? 'font-semibold text-[var(--wa-brand)]' : ''}`} onClick={() => onPick(i)}>
        <span className="min-w-0"><span className="block truncate text-base">{i.label}{i.provider === 'meta' ? ' (oficial)' : ''}</span><span className="block text-xs text-muted-foreground">{has ? `Última mensagem ${when(i.last_message_at!)}` : 'Sem histórico com este número'}</span></span>
        {active && <CheckCheck className="h-5 w-5 shrink-0" />}
      </button>; })}</div>
  </SheetContent></Sheet>;
}
