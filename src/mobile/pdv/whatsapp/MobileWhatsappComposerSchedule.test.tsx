import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileWhatsappComposer } from './MobileWhatsappComposer';

vi.mock('@/components/MediaAttachmentPicker', () => ({ uploadMediaToStorage: vi.fn() }));
afterEach(cleanup);

describe('atalho de agendamento na bandeja de anexos', () => {
  it('abre Agendar ao lado de Respostas rápidas sem usar o envio imediato', async () => {
    const send = vi.fn(async () => true);
    const schedule = vi.fn(async () => {});
    render(<MobileWhatsappComposer disabled={false} quoted={null} cancelQuote={() => {}} send={send} openCatalog={() => {}} openReplies={() => {}} schedule={schedule} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Mensagem para depois' } });
    fireEvent.click(screen.getByLabelText('Anexar'));
    expect(screen.getByRole('menuitem', { name: 'Respostas rápidas' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agendar' }));
    expect(screen.getByLabelText('Texto agendado')).toHaveProperty('value', 'Mensagem para depois');
    fireEvent.click(screen.getByRole('button', { name: 'Agendar' }));
    await waitFor(() => expect(schedule).toHaveBeenCalledTimes(1));
    expect(send).not.toHaveBeenCalled();
  });
});
