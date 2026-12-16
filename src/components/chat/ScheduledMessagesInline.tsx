import { useState } from 'react';
import { CalendarClock, Loader2, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { friendlyError } from '@/lib/chat/friendlyError';
import { formatScheduledAt } from '@/lib/chat/scheduledMessageTime';
import type { PendingScheduledMessage } from '@/lib/chat/scheduledMessages';
import { cn } from '@/lib/utils';

interface ScheduledMessagesInlineProps {
  items: PendingScheduledMessage[];
  onCancel: (id: string) => Promise<void>;
  onEdit?: (item: PendingScheduledMessage) => void;
  mobile?: boolean;
}

export function ScheduledMessagesInline({ items, onCancel, onEdit, mobile = false }: ScheduledMessagesInlineProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!items.length) return null;

  const remove = async (item: PendingScheduledMessage) => {
    if (!window.confirm('Excluir este agendamento? A mensagem não será enviada.')) return;
    setBusyId(item.id);
    try {
      await onCancel(item.id);
      toast.success('Agendamento excluído. A mensagem não será enviada.');
    } catch (cause) {
      toast.error(friendlyError(cause, 'Não consegui excluir o agendamento.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Mensagens agendadas"
      className={cn(
        'mt-3 space-y-2',
        mobile ? 'm-wa-scheduled-inline' : 'mx-auto w-full max-w-[85%] sm:max-w-[75%]',
      )}
    >
      {items.map(item => (
        <article
          key={item.id}
          className={cn(
            'rounded-lg border border-dashed border-primary/40 bg-background/95 p-3 text-sm shadow-sm',
            mobile && 'm-wa-bubble out tail m-wa-scheduled-card',
          )}
        >
          <div className="flex items-start gap-2 text-primary">
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold text-foreground">Mensagem agendada</p>
              <time dateTime={item.scheduled_at} className="text-xs text-muted-foreground">
                Envio em {formatScheduledAt(item.scheduled_at)} · horário de Brasília
              </time>
            </div>
          </div>
          <p className="my-2 whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]">{item.message}</p>
          <div className="flex flex-wrap justify-end gap-2">
            {onEdit && (
              <Button type="button" variant="ghost" size="sm" disabled={busyId === item.id} onClick={() => onEdit(item)}>
                <Pencil className="h-4 w-4" />Editar
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              disabled={busyId === item.id}
              onClick={() => void remove(item)}
            >
              {busyId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Excluir agendamento
            </Button>
          </div>
        </article>
      ))}
    </section>
  );
}
