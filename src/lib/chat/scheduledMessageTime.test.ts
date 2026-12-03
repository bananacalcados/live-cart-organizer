import { describe, expect, it } from 'vitest';
import {
  defaultScheduleFields, formatScheduledAt, saoPauloFields,
  scheduleShortcuts, scheduledAtFromSaoPaulo,
} from './scheduledMessageTime';

describe('horários das mensagens agendadas no mobile', () => {
  it('converte 09:00 de São Paulo para 12:00 UTC, mesmo num aparelho em outro fuso', () => {
    expect(scheduledAtFromSaoPaulo(
      { date: '2026-12-04', time: '09:00' },
      new Date('2026-12-03T12:00:00Z'),
    )).toBe('2026-12-04T12:00:00.000Z');
  });

  it('não permite horário no passado', () => {
    expect(() => scheduledAtFromSaoPaulo(
      { date: '2026-12-03', time: '08:59' },
      new Date('2026-12-03T12:00:00Z'),
    )).toThrow('Escolha um horário no futuro.');
  });

  it('mostra somente atalhos que ainda estão no futuro', () => {
    const shortcuts = scheduleShortcuts(new Date('2026-12-03T15:30:00Z')); // 12:30 em São Paulo, quinta-feira
    expect(shortcuts.map(shortcut => shortcut.label)).toEqual(['Hoje 14h', 'Amanhã 9h', 'Segunda 9h']);
    expect(shortcuts.every(shortcut => new Date(shortcut.scheduledAt) > new Date('2026-12-03T15:30:00Z'))).toBe(true);
  });

  it('Segunda 9h cai na próxima segunda e não repete Amanhã 9h no domingo', () => {
    const thursday = scheduleShortcuts(new Date('2026-12-03T12:00:00Z'));
    expect(thursday.find(shortcut => shortcut.id === 'monday-9')?.scheduledAt).toBe('2026-12-07T12:00:00.000Z');
    const sunday = scheduleShortcuts(new Date('2026-12-06T12:00:00Z'));
    expect(sunday.map(shortcut => shortcut.label)).toEqual(['Hoje 14h', 'Amanhã 9h']);
  });

  it('abre a folha com o primeiro atalho futuro e formata a faixa em São Paulo', () => {
    const now = new Date('2026-12-03T16:00:00Z'); // 13:00 em São Paulo
    expect(defaultScheduleFields(now)).toEqual({ date: '2026-12-03', time: '14:00' });
    expect(formatScheduledAt('2026-12-03T12:00:00.000Z')).toBe('03/12 09:00');
    expect(saoPauloFields(new Date('2026-12-03T12:00:00Z'))).toEqual({ date: '2026-12-03', time: '09:00' });
  });
});
