import { describe, expect, it, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { toggleSelection, summarize, MAX_BULK } from './mobileBulkActions';
import { parseLinkPhone, cleanHandle } from './igWhatsappLink';
describe('seleção em lote', () => {
  it('mesmo telefone em outra instância é outra conversa; tocar de novo desmarca', () => {
    let s = toggleSelection([], { phone: '5533999990000', whatsapp_number_id: 'a' });
    s = toggleSelection(s, { phone: '5533999990000', whatsapp_number_id: 'b' });
    expect(s).toHaveLength(2);
    s = toggleSelection(s, { phone: '5533999990000', whatsapp_number_id: 'a' });
    expect(s).toEqual([{ phone: '5533999990000', whatsapp_number_id: 'b' }]);
  });
  it('não passa do teto do lote', () => {
    let s: { phone: string; whatsapp_number_id: string | null }[] = [];
    for (let i = 0; i < MAX_BULK + 5; i++) s = toggleSelection(s, { phone: `55339999${String(i).padStart(5, '0')}`, whatsapp_number_id: null });
    expect(s).toHaveLength(MAX_BULK);
  });
  it('resume sucesso e falha por conversa', () => {
    expect(summarize([{ phone: '1', number_id: null, ok: true }, { phone: '2', number_id: null, ok: false }])).toEqual({ ok: 1, failed: 1 });
  });
});
describe('número do vínculo', () => {
  it('exige DDD e injeta o 9º dígito', () => {
    expect(parseLinkPhone('(33) 9999-1234')).toBe('5533999991234');
    expect(parseLinkPhone('33 99999-1234')).toBe('5533999991234');
    expect(parseLinkPhone('+55 33 99999-1234')).toBe('5533999991234');
    expect(parseLinkPhone('99999-1234')).toBeNull();
    expect(parseLinkPhone('abc')).toBeNull();
  });
  it('@ limpo ou inválido', () => { expect(cleanHandle('@Maria.Silva')).toBe('Maria.Silva'); expect(cleanHandle('Maria Silva')).toBeNull(); });
});
