import type React from 'react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Instagram, MessageCircle, Link2, Loader2, Unlink } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { clearIgLink, formatLinkPhone, getIgLink, getWhatsappIgLink, parseLinkPhone, setIgLink, igLinkQueryKey } from '@/lib/chat/igWhatsappLink';

/** Barra pequena compartilhada (computador e celular): vínculo @ ↔ WhatsApp. 1 leitura ao abrir a conversa. */
export function ChannelLinkBar({ channel, id, handleHint, onOpenWhatsapp, onOpenDirect, extra, className = '' }: {
  extra?: React.ReactNode;
  channel: 'instagram' | 'whatsapp'; id: string; handleHint?: string | null;
  onOpenWhatsapp?: (phone: string) => void; onOpenDirect?: (igUserId: string, numberId: string | null) => void; className?: string;
}) {
  const qc = useQueryClient();
  const ig = useQuery({ queryKey: igLinkQueryKey(id), enabled: channel === 'instagram' && !!id, staleTime: 60000, queryFn: () => getIgLink(id, handleHint) });
  const wa = useQuery({ queryKey: ['wa-ig-link', id], enabled: channel === 'whatsapp' && !!id, staleTime: 60000, queryFn: () => getWhatsappIgLink(id) });
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<{ phone: string; other: string | null } | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ig-wa-link', id] }); void qc.invalidateQueries({ queryKey: ['wa-ig-link'] }); };
  const save = async (raw: string, confirm = false) => {
    const phone = parseLinkPhone(raw);
    if (!phone) { toast.error('Número inválido. Digite com DDD, ex.: (33) 99999-1234.'); return; }
    setBusy(true);
    try {
      const r = await setIgLink(id, phone, handleHint || null, confirm);
      if (r.status === 'conflict') { setConflict({ phone: r.phone, other: r.other_handle }); return; }
      if (r.status === 'invalid_phone') { toast.error('Número inválido.'); return; }
      toast.success('WhatsApp vinculado.'); setOpen(false); setConflict(null); setValue(''); refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Não consegui vincular.'); } finally { setBusy(false); }
  };
  const unlink = async () => {
    if (!window.confirm('Desvincular o WhatsApp deste Instagram? (o sistema não vai sugerir mais esse número para este @)')) return;
    setBusy(true); try { await clearIgLink(id, ig.data?.linked?.phone); toast.success('Desvinculado.'); refresh(); } catch (e) { toast.error(e instanceof Error ? e.message : 'Não consegui desvincular.'); } finally { setBusy(false); }
  };

  if (channel === 'whatsapp') {
    const l = wa.data; if (!l) return null;
    return <div className={`flex items-center gap-2 text-xs ${className}`}>
      <Instagram className="h-4 w-4 shrink-0 text-pink-600" /><span className="truncate">{l.handle ? `@${l.handle.replace(/^@/, '')}` : 'Instagram vinculado'}</span>
      {onOpenDirect && <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => onOpenDirect(l.ig_user_id, l.number_id)}>Abrir Direct</Button>}
    </div>;
  }
  const linked = ig.data?.linked;
  return <>
    <div className={`flex items-center gap-2 text-xs ${className}`}>
      <MessageCircle className="h-4 w-4 shrink-0 text-emerald-600" />
      {ig.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : linked ? <>
        <span className="min-w-0 truncate"><span className="font-medium">{linked.name ? `${linked.name} · ` : ''}{formatLinkPhone(linked.phone)}</span>{linked.source === 'automatico' && <span className="ml-1 text-muted-foreground">(achado pelo @)</span>}</span>
        {onOpenWhatsapp && <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => onOpenWhatsapp(linked.phone)}>Abrir no WhatsApp</Button>}{extra}
        <Button size="sm" variant="ghost" className="h-8 shrink-0" disabled={busy} onClick={() => { setValue(''); setOpen(true); }}>Trocar</Button>
        <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Desvincular WhatsApp" disabled={busy} onClick={() => void unlink()}><Unlink className="h-4 w-4" /></Button>
      </> : <Button size="sm" variant="outline" className="h-8" onClick={() => setOpen(true)}><Link2 className="mr-1 h-4 w-4" />Vincular WhatsApp</Button>}
    </div>
    <Dialog open={open} onOpenChange={o => { setOpen(o); if (!o) setConflict(null); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Vincular WhatsApp</DialogTitle><DialogDescription>Fica salvo no cadastro da cliente{handleHint ? ` (@${handleHint.replace(/^@/, '')})` : ''}.</DialogDescription></DialogHeader>
        {conflict ? <div className="space-y-3">
          <p className="text-sm">O número {formatLinkPhone(conflict.phone)} já está ligado a {conflict.other ? `@${conflict.other.replace(/^@/, '')}` : 'outro Instagram'}. Trocar para este?</p>
          <div className="flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setConflict(null)}>Cancelar</Button><Button className="flex-1" disabled={busy} onClick={() => void save(conflict.phone, true)}>Sim, trocar</Button></div>
        </div> : <div className="space-y-3">
          {!!ig.data?.suggestions?.length && <div className="space-y-2"><p className="text-sm font-medium">Clientes com esse @</p>
            {ig.data.suggestions.map(s => <Button key={s.phone} variant="outline" className="h-auto min-h-11 w-full justify-start whitespace-normal text-left" disabled={busy} onClick={() => void save(s.phone)}>{formatLinkPhone(s.phone)}{s.name ? ` · ${s.name}` : ''}</Button>)}</div>}
          <Input inputMode="tel" aria-label="Número do WhatsApp" placeholder="(33) 99999-1234" value={value} onChange={e => setValue(e.target.value)} />
          <Button className="h-11 w-full" disabled={busy || !value.trim()} onClick={() => void save(value)}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Vincular</Button>
        </div>}
      </DialogContent>
    </Dialog>
  </>;
}
