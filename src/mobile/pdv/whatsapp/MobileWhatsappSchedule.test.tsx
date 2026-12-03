import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileScheduleMessageSheet } from './MobileWhatsappSchedule';

afterEach(cleanup);

describe('folha de agendamento do WhatsApp mobile', () => {
  it('traz o texto digitado, avisa sobre a citação e agenda sem disparar envio imediato', async () => {
    const save = vi.fn(async (_message: string, _scheduledAt: string) => {});
    render(<MobileScheduleMessageSheet open onOpenChange={() => {}} initialText="Olá, tudo bem?" quoted onSave={save} />);
    expect(screen.getByLabelText('Texto agendado')).toHaveProperty('value', 'Olá, tudo bem?');
    expect(screen.getByRole('note').textContent).toContain('sem a citação');
    expect(screen.getByLabelText('Data do agendamento').getAttribute('type')).toBe('date');
    expect(screen.getByLabelText('Hora do agendamento').getAttribute('type')).toBe('time');
    fireEvent.click(screen.getByRole('button', { name: 'Agendar' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toBe('Olá, tudo bem?');
    expect(new Date(save.mock.calls[0]?.[1]).getTime()).toBeGreaterThan(Date.now());
  });

  it('edição mantém texto e horário existentes', () => {
    render(<MobileScheduleMessageSheet open onOpenChange={() => {}} initialText="Texto antigo" initialScheduledAt="2026-12-04T12:00:00.000Z" onSave={vi.fn()} />);
    expect(screen.getByLabelText('Texto agendado')).toHaveProperty('value', 'Texto antigo');
    expect(screen.getByLabelText('Data do agendamento')).toHaveProperty('value', '2026-12-04');
    expect(screen.getByLabelText('Hora do agendamento')).toHaveProperty('value', '09:00');
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeTruthy();
  });
});
