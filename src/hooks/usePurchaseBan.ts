import { useEffect, useMemo, useRef, useState } from 'react';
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

/** Aviso disparado depois de banir/desbanir, para listas que guardam o selo em memória. */
export const PURCHASE_BAN_CHANGED = 'purchase-ban-changed';
const cleanIg = (h: string) => (h || '').replace(/^@/, '').trim().toLowerCase();

/** Selo de banido para listas grandes de @ (comentários): confere só os @ ainda não vistos, 200 por chamada, sem polling. */
export function useInstagramBanFlags(handles: string[], enabled = true) {
  const [flags, setFlags] = useState<Map<string, PurchaseBan>>(new Map());
  const [epoch, setEpoch] = useState(0);
  const known = useRef(new Set<string>());
  const alive = useRef(true);
  const key = useMemo(() => [...new Set(handles.map(cleanIg).filter(Boolean))].sort().join('\n'), [handles]);
  useEffect(() => {
    alive.current = true;
    const reset = () => { known.current = new Set(); setEpoch(e => e + 1); };
    window.addEventListener(PURCHASE_BAN_CHANGED, reset);
    return () => { alive.current = false; window.removeEventListener(PURCHASE_BAN_CHANGED, reset); };
  }, []);
  useEffect(() => {
    if (!enabled || !key) return;
    const seen = known.current;
    const pending = key.split('\n').filter(h => !seen.has(h));
    if (!pending.length) return;
    pending.forEach(h => seen.add(h));
    void (async () => {
      const found = new Map<string, PurchaseBan | null>();
      for (let offset = 0; offset < pending.length; offset += 200) {
        const chunk = pending.slice(offset, offset + 200);
        const { data, error } = await supabase.rpc('customer_purchase_ban_status', { p_identities: chunk.map(h => ({ key: h, instagram: h })) });
        if (error) { chunk.forEach(h => seen.delete(h)); continue; }
        (data as unknown as BanStatus[]).forEach(r => found.set(r.key, r.ban));
      }
      if (!alive.current || seen !== known.current) return;
      setFlags(prev => {
        let changed = false;
        const next = new Map(prev);
        found.forEach((ban, h) => {
          const current = prev.get(h);
          if (ban) { if (current?.id !== ban.id) { next.set(h, ban); changed = true; } }
          else if (current) { next.delete(h); changed = true; }
        });
        return changed ? next : prev;
      });
    })();
  }, [key, epoch, enabled]);
  return flags;
}
