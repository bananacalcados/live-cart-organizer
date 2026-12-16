import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScheduledMessagesInline } from './ScheduledMessagesInline';

const item = {
  id: 'agendamento-1',
  message: 'Bom dia! Seu pedido já está separado.',
  scheduled_at: '2026-12-16T12:00:00.000Z',
  status: 'pending' as const,
  created_by: null,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('agendamentos dentro da conversa', () => {
  it('mostra o horário e o corpo completo da mensagem ainda não enviada', () => {
    render(<ScheduledMessagesInline items={[item]} onCancel={vi.fn()} />);
    expect(screen.getByRole('region', { name: 'Mensagens agendadas' })).toBeTruthy();
    expect(screen.getByText('Mensagem agendada')).toBeTruthy();
    expect(screen.getByText('Envio em 16/12 09:00 · horário de Brasília')).toBeTruthy();
    expect(screen.getByText(item.message)).toBeTruthy();
  });

  it('exclui somente após a confirmação e impede o envio pendente', async () => {
    const cancel = vi.fn(async (_id: string) => {});
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ScheduledMessagesInline items={[item]} onCancel={cancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Excluir agendamento' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('agendamento-1'));
  });

  it('não exclui quando a pessoa desiste', () => {
    const cancel = vi.fn(async (_id: string) => {});
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<ScheduledMessagesInline items={[item]} onCancel={cancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Excluir agendamento' }));
    expect(cancel).not.toHaveBeenCalled();
  });
});
