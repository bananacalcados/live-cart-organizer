import { describe, it, expect, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() }, rpc: vi.fn() } }));
import { supabase } from '@/integrations/supabase/client';
import { selectableNewConversationInstances, firstMessageMode, interpretInvoke, invokeConfirmed, newConversationGate, existingConversation, recordUncertain, uncertainFor, clearUncertain } from './newConversation';

describe('nova conversa', () => {
  it('exclui instância só de disparo, inativa, offline e Instagram', () => {
    const list = [
      { id: 'fb7dd381-6460-4f28-8d01-f15943edb879', label: 'Whats Carol', provider: 'uazapi', is_online: true },
      { id: 'x', label: 'Disparos Black', provider: 'uazapi', is_online: true },
      { id: 'a', label: 'Whats Pérola', provider: 'uazapi', is_online: true },
      { id: 'b', label: 'Whats Centro', provider: 'uazapi', is_online: false },
      { id: 'c', label: 'Velha', provider: 'zapi', is_online: true, is_active: false },
      { id: 'd', label: 'Meta Pérola', provider: 'meta', is_online: null },
      { id: 'e', label: '@banana', provider: 'instagram', is_online: true },
    ];
    expect(selectableNewConversationInstances(list).map(n => n.id)).toEqual(['a', 'd']);
  });
  it('janela de 24h só vale para número oficial', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(firstMessageMode('uazapi', null, now)).toBe('free');
    expect(firstMessageMode('meta', null, now)).toBe('template');
    expect(firstMessageMode('meta', '2026-12-02T13:00:00Z', now)).toBe('free');
    expect(firstMessageMode('meta', '2026-12-02T11:59:00Z', now)).toBe('template');
  });
  it('erro devolvido pelo provedor não vira enviada', async () => {
    expect((await interpretInvoke({ data: { error: 'not connected' }, error: null })).state).toBe('rejected');
    expect((await interpretInvoke({ data: { erro: 'falhou' }, error: null })).state).toBe('rejected');
    expect((await interpretInvoke({ data: { success: false }, error: null })).state).toBe('rejected');
    expect(await interpretInvoke({ data: { messageId: 'm1' }, error: null })).toEqual({ state: 'confirmed', messageId: 'm1' });
  });
  it('rede caída ou erro 5xx fica incerto, nunca enviado nem recusado', async () => {
    expect((await interpretInvoke({ data: null, error: { name: 'FunctionsFetchError' } })).state).toBe('uncertain');
    const ctx = (status: number, body: unknown) => ({ status, clone: () => ({ json: async () => { if (body === null) throw new Error('x'); return body; } }) });
    expect((await interpretInvoke({ data: null, error: { name: 'FunctionsHttpError', context: ctx(500, { error: 'Internal server error' }) } })).state).toBe('uncertain');
    expect((await interpretInvoke({ data: null, error: { name: 'FunctionsHttpError', context: ctx(502, null) } })).state).toBe('uncertain');
    expect(await interpretInvoke({ data: null, error: { name: 'FunctionsHttpError', context: ctx(400, { error: 'Failed to send message' }) } })).toEqual({ state: 'rejected', message: 'Failed to send message' });
    expect((await interpretInvoke({ data: null, error: { name: 'FunctionsHttpError', context: ctx(422, { error: 'number_not_on_whatsapp', message: 'Este número não possui WhatsApp.' }) } }))).toEqual({ state: 'rejected', message: 'Este número não possui WhatsApp.' });
    expect((await interpretInvoke(null)).state).toBe('uncertain');
  });
  it('tempo esgotado = incerto, e só uma chamada (sem reenvio sozinho)', async () => {
    vi.useFakeTimers(); const inv = vi.mocked(supabase.functions.invoke); inv.mockReset(); inv.mockReturnValue(new Promise(() => undefined) as never);
    const p = invokeConfirmed('uazapi-send-message', {}, 1000); vi.advanceTimersByTime(1001);
    expect((await p).state).toBe('uncertain'); expect(inv).toHaveBeenCalledTimes(1); vi.useRealTimers();
  });
  it('trava contra toque duplo', () => {
    expect(newConversationGate.enter('k')).toBe(true); expect(newConversationGate.enter('k')).toBe(false);
    newConversationGate.leave('k'); expect(newConversationGate.enter('k')).toBe(true); newConversationGate.leave('k');
  });
  it('tentativa incerta fica registrada até limpar manualmente', () => {
    recordUncertain('p__n', 'oi'); expect(uncertainFor('p__n')?.summary).toBe('oi'); clearUncertain('p__n'); expect(uncertainFor('p__n')).toBeNull();
  });
  it('acha conversa existente só na mesma instância', () => {
    const s = [{ whatsapp_number_id: 'a', phone: '5533999', last_message_at: '2026-12-01T00:00:00Z', last_incoming_at: null }];
    expect(existingConversation(s, 'a')?.phone).toBe('5533999'); expect(existingConversation(s, 'b')).toBeNull();
  });
});
