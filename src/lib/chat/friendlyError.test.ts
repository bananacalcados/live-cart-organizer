import { describe, expect, it, vi } from 'vitest';
import { friendlyError } from './friendlyError';
describe('friendlyError', () => {
  it('hides raw database errors', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(friendlyError({ message: 'column whatsapp_messages_archive.sender_phone does not exist' }, 'Não consegui carregar.')).toBe('Não consegui carregar.');
  });
  it('keeps our own plain messages', () => {
    expect(friendlyError(new Error('Escolha um horário no futuro.'), 'x')).toBe('Escolha um horário no futuro.');
  });
});
