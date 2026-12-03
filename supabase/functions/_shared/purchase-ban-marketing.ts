import { purchaseRequestIdentity } from './purchase-ban-policy.ts';

type Identity = ReturnType<typeof purchaseRequestIdentity>['p_identity'];
type BanClient = { rpc: (name: string, args: { p_identities: unknown[] }) => PromiseLike<{ data: unknown; error: unknown }> };

/** Commercial candidates only. Never use this filter on support, NPS or provider observations. */
export async function excludePurchaseBanned<T>(client: BanClient, rows: T[], identity: (row: T) => Partial<Identity>): Promise<T[]> {
  const kept: T[] = [];
  for (let offset = 0; offset < rows.length; offset += 200) {
    const chunk = rows.slice(offset, offset + 200);
    const input = chunk.map((row, index) => ({ ...identity(row), key: String(index) }));
    const { data, error } = await client.rpc('purchase_ban_marketing_batch', { p_identities: input });
    if (error || !Array.isArray(data) || data.length !== chunk.length) throw new Error('Não consegui verificar os banimentos. Ação comercial não iniciada.');
    const statuses = new Map(data.map(row => [row.key, row.blocked]));
    for (let index = 0; index < chunk.length; index++) {
      const blocked = statuses.get(String(index));
      if (typeof blocked !== 'boolean') throw new Error('Verificação de banimento incompleta. Ação comercial não iniciada.');
      if (!blocked) kept.push(chunk[index]);
    }
  }
  return kept;
}