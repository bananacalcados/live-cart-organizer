import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Search, CheckCheck } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { selectableNewConversationInstances, fetchContactState, searchCustomers, validNewConversationPhone, existingConversation, CUSTOMER_PAGE, type CustomerHit, type NewConvInstance } from '@/lib/chat/newConversation';

const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
export interface NewConversationPick { phone: string; numberId: string; existingPhone: string | null; name: string | null }

/** Folha "Nova conversa": telefone ou cliente, e por qual número nosso. Nada é enviado aqui. */
export function MobileNewConversationSheet({ open, numbers, defaultNumberId, onClose, onPick }: { open: boolean; numbers: NewConvInstance[]; defaultNumberId: string | null; onClose: () => void; onPick: (p: NewConversationPick) => void }) {
  const [phone, setPhone] = useState(''); const [name, setName] = useState<string | null>(null);
  const [term, setTerm] = useState(''); const [hits, setHits] = useState<CustomerHit[]>([]); const [more, setMore] = useState(false); const [searching, setSearching] = useState(false);
  const options = selectableNewConversationInstances(numbers);
  const [numberId, setNumberId] = useState<string | null>(null);
  useEffect(() => { if (!open) return; setNumberId(prev => prev && options.some(o => o.id === prev) ? prev : (options.find(o => o.id === defaultNumberId) || options[0])?.id || null); }, [open, defaultNumberId, options.map(o => o.id).join()]);
  useEffect(() => { if (!open) { setPhone(''); setName(null); setTerm(''); setHits([]); setMore(false); } }, [open]);
  const normalized = validNewConversationPhone(phone);
  const states = useQuery({ queryKey: ['m-wa-new-state', normalized], enabled: open && !!normalized, staleTime: 30000, queryFn: () => fetchContactState(normalized!) });
  const search = async (append = false) => {
    setSearching(true);
    try { const page = await searchCustomers(term, append ? hits.length : 0); setHits(p => append ? [...p, ...page] : page); setMore(page.length === CUSTOMER_PAGE); }
    catch { setHits([]); setMore(false); } finally { setSearching(false); }
  };
  const existing = normalized && states.data ? existingConversation(states.data, numberId) : null;
  return <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}><SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-2xl">
    <SheetHeader><SheetTitle>Nova conversa</SheetTitle></SheetHeader>
    <label className="mt-3 block text-sm font-medium">WhatsApp com DDD</label>
    <input inputMode="tel" autoComplete="off" className="mt-1 h-12 w-full rounded-xl border px-3 text-base" placeholder="33 99999-9999" value={phone} onChange={e => { setPhone(e.target.value); setName(null); }} />
    {phone && !normalized && <p className="mt-1 text-xs text-destructive">Número incompleto: coloque DDD + número.</p>}
    <label className="mt-4 block text-sm font-medium">Ou buscar cliente (nome ou telefone)</label>
    <form className="mt-1 flex gap-2" onSubmit={e => { e.preventDefault(); void search(); }}>
      <input className="h-12 min-w-0 flex-1 rounded-xl border px-3 text-base" placeholder="Começo do nome" value={term} onChange={e => setTerm(e.target.value)} />
      <Button type="submit" variant="outline" className="h-12 w-12" aria-label="Buscar cliente" disabled={searching}>{searching ? <Loader2 className="animate-spin" /> : <Search />}</Button>
    </form>
    {hits.length > 0 && <div className="mt-2 rounded-xl border">{hits.map(h => <button key={h.id} type="button" disabled={!h.phone} className="flex min-h-12 w-full flex-col justify-center px-3 py-1 text-left disabled:opacity-50" onClick={() => { setPhone(h.phone || ''); setName(h.name); setHits([]); }}>
      <span className="truncate text-base">{h.name || 'Sem nome'}</span><span className="text-xs text-muted-foreground">{h.phone || 'sem telefone'}{h.city ? ` · ${h.city}` : ''}</span></button>)}
      {more && <button type="button" className="min-h-12 w-full text-[var(--wa-brand)]" disabled={searching} onClick={() => void search(true)}>Carregar mais</button>}</div>}
    {name && normalized && <p className="mt-2 text-sm">Cliente: <strong>{name}</strong></p>}
    <p className="mt-4 text-sm font-medium">Enviar por</p>
    {!options.length && <p className="mt-1 text-sm text-muted-foreground">Nenhum número de atendimento online nesta loja.</p>}
    <div className="mt-1">{options.map(o => { const st = states.data?.find(s => s.whatsapp_number_id === o.id && s.last_message_at); const active = o.id === numberId;
      return <button key={o.id} type="button" className={`flex min-h-14 w-full items-center justify-between gap-2 px-2 text-left ${active ? 'font-semibold text-[var(--wa-brand)]' : ''}`} onClick={() => setNumberId(o.id)}>
        <span className="min-w-0"><span className="block truncate text-base">{o.label}{o.provider === 'meta' ? ' (oficial)' : ''}</span>
          <span className="block text-xs text-muted-foreground">{!normalized ? '' : states.isLoading ? 'Conferindo histórico…' : st ? `Já conversou · ${when(st.last_message_at!)}` : 'Sem histórico'}</span></span>
        {active && <CheckCheck className="h-5 w-5 shrink-0" />}</button>; })}</div>
    {states.isError && <p role="alert" className="mt-1 text-xs text-destructive">Não consegui conferir o histórico.</p>}
    <Button className="mt-4 h-12 w-full rounded-full" disabled={!normalized || !numberId || states.isLoading || states.isError} onClick={() => { if (normalized && numberId) onPick({ phone: normalized, numberId, existingPhone: existing?.phone || null, name }); }}>
      {existing ? 'Abrir conversa existente' : 'Abrir conversa'}</Button>
  </SheetContent></Sheet>;
}
