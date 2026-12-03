import { useEffect, useId, useState } from 'react';
import { CalendarClock, Clock, Loader2, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { PendingScheduledMessage } from '@/lib/chat/scheduledMessages';
import {
  defaultScheduleFields, formatScheduledAt, saoPauloFields,
  scheduleShortcuts, scheduledAtFromSaoPaulo,
} from '@/lib/chat/scheduledMessageTime';

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialText: string;
  initialScheduledAt?: string;
  quoted?: boolean;
  hasMedia?: boolean;
  onSave: (message: string, scheduledAt: string) => Promise<void>;
}

export function MobileScheduleMessageSheet({
  open, onOpenChange, initialText, initialScheduledAt, quoted = false, hasMedia = false, onSave,
}: SheetProps) {
  const id = useId();
  const [text, setText] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shortcuts, setShortcuts] = useState<ReturnType<typeof scheduleShortcuts>>([]);
  const editing = Boolean(initialScheduledAt);

  useEffect(() => {
    if (!open) return;
    const now = new Date();
    const fields = initialScheduledAt ? saoPauloFields(new Date(initialScheduledAt)) : defaultScheduleFields(now);
    setText(initialText);
    setDate(fields.date);
    setTime(fields.time);
    setShortcuts(scheduleShortcuts(now));
    setError('');
    setBusy(false);
  }, [open, initialText, initialScheduledAt]);

  const save = async () => {
    setError('');
    if (!text.trim()) { setError('Escreva a mensagem.'); return; }
    let scheduledAt: string;
    try { scheduledAt = scheduledAtFromSaoPaulo({ date, time }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Escolha um horário no futuro.'); return; }
    setBusy(true);
    try {
      await onSave(text.trim(), scheduledAt);
      toast.success(editing ? 'Agendamento atualizado.' : `Mensagem agendada para ${formatScheduledAt(scheduledAt)}.`);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não consegui salvar o agendamento.');
    } finally { setBusy(false); }
  };

  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side="bottom" aria-describedby={undefined} className="m-wa-schedule-sheet max-h-[92dvh] overflow-y-auto rounded-t-3xl px-4 pb-[max(20px,env(safe-area-inset-bottom))]">
      <SheetHeader><SheetTitle className="flex items-center gap-2 text-left"><CalendarClock className="h-6 w-6 text-[var(--wa-brand)]" />{editing ? 'Editar agendamento' : 'Agendar mensagem'}</SheetTitle></SheetHeader>
      <div className="mt-4 space-y-4">
        <div>
          <label htmlFor={`${id}-text`} className="mb-1 block text-sm font-medium">Texto</label>
          <textarea id={`${id}-text`} aria-label="Texto agendado" rows={4} value={text} onChange={event => setText(event.target.value)} disabled={busy} className="w-full resize-none rounded-xl border border-[var(--wa-border)] bg-[var(--wa-surface)] p-3 text-base outline-none focus:border-[var(--wa-brand)]" placeholder="Escreva a mensagem" />
          <p className="mt-1 text-xs text-[var(--wa-secondary)]">O agendamento envia somente texto{hasMedia ? '; o anexo preparado não entra no agendamento' : ''}.</p>
          {quoted && <p role="note" className="mt-2 rounded-lg m-wa-quote p-3 text-sm">A resposta citada não entra no agendamento. O texto será enviado sem a citação.</p>}
        </div>
        {shortcuts.length > 0 && <div className="grid grid-cols-2 gap-2" aria-label="Atalhos de horário">
          {shortcuts.map(shortcut => <button key={shortcut.id} type="button" className="m-wa-chip justify-center" disabled={busy} onClick={() => { const fields = saoPauloFields(new Date(shortcut.scheduledAt)); setDate(fields.date); setTime(fields.time); }}>{shortcut.label}</button>)}
        </div>}
        <div className="grid grid-cols-2 gap-3">
          <div><label htmlFor={`${id}-date`} className="mb-1 block text-sm font-medium">Data</label><input id={`${id}-date`} aria-label="Data do agendamento" type="date" required min={saoPauloFields(new Date()).date} value={date} onChange={event => setDate(event.target.value)} disabled={busy} className="h-12 w-full rounded-xl border border-[var(--wa-border)] bg-[var(--wa-surface)] px-3 text-base" /></div>
          <div><label htmlFor={`${id}-time`} className="mb-1 block text-sm font-medium">Hora</label><input id={`${id}-time`} aria-label="Hora do agendamento" type="time" required value={time} onChange={event => setTime(event.target.value)} disabled={busy} className="h-12 w-full rounded-xl border border-[var(--wa-border)] bg-[var(--wa-surface)] px-3 text-base" /></div>
        </div>
        <p className="text-xs text-[var(--wa-secondary)]">Horário de Brasília. Não é possível escolher um horário que já passou.</p>
        {error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        <Button type="button" className="m-wa-schedule-save min-h-14 w-full rounded-full text-base" disabled={busy || !text.trim() || !date || !time} onClick={() => void save()}>
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Clock className="h-5 w-5" />}{editing ? 'Salvar alterações' : 'Agendar'}
        </Button>
      </div>
    </SheetContent>
  </Sheet>;
}

interface BannerProps {
  items: PendingScheduledMessage[];
  onEdit: (id: string, message: string, scheduledAt: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  onOpen: () => void;
}

export function MobileScheduledMessagesBanner({ items, onEdit, onCancel, onOpen }: BannerProps) {
  const [listOpen, setListOpen] = useState(false);
  const [editing, setEditing] = useState<PendingScheduledMessage | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!items.length) return null;
  const first = items[0];
  const label = items.length === 1
    ? `1 mensagem agendada para ${formatScheduledAt(first.scheduled_at)}`
    : `${items.length} mensagens agendadas · próxima ${formatScheduledAt(first.scheduled_at)}`;
  const cancel = async (id: string) => {
    if (!window.confirm('Cancelar esta mensagem agendada?')) return;
    setBusyId(id);
    try { await onCancel(id); toast.success('Agendamento cancelado.'); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Não consegui cancelar.'); }
    finally { setBusyId(null); }
  };
  return <>
    <button type="button" className="m-wa-schedule-banner flex min-h-12 w-full shrink-0 items-center justify-center gap-2 px-3 py-2 text-left text-sm font-medium" onClick={() => { onOpen(); setListOpen(true); }}>
      <Clock className="h-5 w-5 shrink-0" /><span>{label}</span>
    </button>
    <Sheet open={listOpen} onOpenChange={setListOpen}>
      <SheetContent side="bottom" className="m-wa-schedule-sheet max-h-[85dvh] overflow-y-auto rounded-t-3xl px-4 pb-[max(20px,env(safe-area-inset-bottom))]">
        <SheetHeader><SheetTitle>Mensagens agendadas</SheetTitle></SheetHeader>
        <div className="mt-3 space-y-3">{items.map(item => <article key={item.id} className="rounded-2xl border border-[var(--wa-divider)] p-3">
          <time className="text-sm font-semibold text-[var(--wa-brand)]">{formatScheduledAt(item.scheduled_at)} · horário de Brasília</time>
          <p className="my-2 whitespace-pre-wrap break-words text-base">{item.message}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" className="min-h-12" disabled={busyId === item.id} onClick={() => { setListOpen(false); setEditing(item); }}><Pencil className="h-5 w-5" />Editar</Button>
            <Button type="button" variant="outline" className="min-h-12 text-destructive" disabled={busyId === item.id} onClick={() => void cancel(item.id)}>{busyId === item.id ? <Loader2 className="h-5 w-5 animate-spin" /> : <Trash2 className="h-5 w-5" />}Cancelar</Button>
          </div>
        </article>)}</div>
      </SheetContent>
    </Sheet>
    {editing && <MobileScheduleMessageSheet open={Boolean(editing)} onOpenChange={open => { if (!open) setEditing(null); }} initialText={editing.message} initialScheduledAt={editing.scheduled_at} onSave={async (message, scheduledAt) => { await onEdit(editing.id, message, scheduledAt); setEditing(null); }} />}
  </>;
}
