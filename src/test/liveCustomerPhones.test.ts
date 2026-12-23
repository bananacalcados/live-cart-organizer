import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { formatLivePhone, liveOtherPhoneList, liveOtherPhones } from '@/lib/liveCustomerPhones';

describe('Telefones da cliente na ficha da live', () => {
  it('mostra o número digitado errado ao lado do da conversa', () => {
    const list = liveOtherPhoneList('5511942464979', liveOtherPhones([{ phone: '5511945464979', source: 'cadastro' }]), '(11) 94246-4979');
    expect(list.map((p) => p.phone)).toEqual(['5511945464979']);
  });
  it('oferece o número da ficha do pedido quando é diferente do da conversa', () => {
    const list = liveOtherPhoneList('5511945464979', [], '11942464979');
    expect(list).toEqual([{ phone: '5511942464979', source: 'ficha' }]);
  });
  it('não repete o número da conversa nem números iguais escritos de formas diferentes', () => {
    const saved = liveOtherPhones([{ phone: '11 94246-4979' }, { phone: '5511988887777' }, { phone: '(11) 98888-7777' }, { phone: '123' }]);
    expect(liveOtherPhoneList('5511942464979', saved, '').map((p) => p.phone)).toEqual(['5511988887777']);
  });
  it('formata para leitura', () => expect(formatLivePhone('5511942464979')).toBe('(11) 94246-4979'));
});
