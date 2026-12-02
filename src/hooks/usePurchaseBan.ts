import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export type BanIdentity = { key?: string; phone?: string | null; cpf?: string | null; email?: string | null; instagram?: string | null; instagram_user_id?: string | null; unified_id?: string | null; legacy_id?: string | null; pos_customer_id?: string | null };
export type PurchaseBan = { id: string; reason: string; banned_by_name: string; banned_at: string };
export type BanStatus = { key: string; ban: PurchaseBan | null; can_unban: boolean };
export const banIdentityKey = (identity: BanIdentity) => JSON.stringify(identity);

/** Only the visible page, up to 200 identities per server call. No per-card reads or polling. */
export function usePurchaseBanBatch(identities: BanIdentity[], enabled = true) {
  const serialized = JSON.stringify(identities);
  return useQuery({
    queryKey: ['purchase-ban', serialized], enabled: enabled && identities.length > 0,
    staleTime: 30_000, refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: async () => {
      const rows: BanStatus[] = [];
      const input: BanIdentity[] = JSON.parse(serialized);
      for (let offset = 0; offset < input.length; offset += 200) {
        const { data, error } = await supabase.rpc('customer_purchase_ban_status', { p_identities: input.slice(offset, offset + 200) });
        if (error) throw error;
        rows.push(...(data as unknown as BanStatus[]));
      }
      return rows;
    },
  });
}

export function usePurchaseBan(identity: BanIdentity, enabled = true) {
  const key = banIdentityKey(identity);
  const query = usePurchaseBanBatch([{ ...identity, key }], enabled && Object.values(identity).some(Boolean));
  return { ...query, ban: query.data?.[0]?.ban ?? null, canUnban: query.data?.[0]?.can_unban ?? false };
}