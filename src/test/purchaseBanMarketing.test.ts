import { describe, it, expect } from 'vitest';
import { excludePurchaseBanned } from '../../supabase/functions/_shared/purchase-ban-marketing';

describe('supressão comercial por identidade', () => {
  it('exclui telefone e e-mail banidos e preserva outra cliente', async () => {
    const client = { rpc: async (_name: string, args: { p_identities: unknown[] }) => ({ error: null, data: args.p_identities.map(value => { const row = value as { key: string; phone?: string; email?: string }; return { key: row.key, blocked: row.phone === '5533999991234' || row.email === 'banida@teste.local' }; }) }) };
    const rows = [{ phone: '5533999991234' }, { email: 'banida@teste.local' }, { phone: '5511912345678' }];
    expect(await excludePurchaseBanned(client, rows, row => row)).toEqual([{ phone: '5511912345678' }]);
  });
  it('não prossegue quando a consulta falha', async () => {
    const client = { rpc: async () => ({ error: new Error('indisponível'), data: null }) };
    await expect(excludePurchaseBanned(client, [{ phone: '5533999991234' }], row => row)).rejects.toThrow('Ação comercial não iniciada');
  });
  it('consulta no máximo 200 identidades por lote', async () => {
    const sizes: number[] = [];
    const client = { rpc: async (_name: string, args: { p_identities: unknown[] }) => { sizes.push(args.p_identities.length); return { error: null, data: args.p_identities.map(value => ({ key: (value as { key: string }).key, blocked: false })) }; } };
    const rows = Array.from({ length: 201 }, () => ({ phone: '5511912345678' }));
    expect((await excludePurchaseBanned(client, rows, row => row)).length).toBe(201);
    expect(sizes).toEqual([200, 1]);
  });
});