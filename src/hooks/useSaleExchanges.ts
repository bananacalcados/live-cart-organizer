import { useQuery } from '@tanstack/react-query';
import { loadSaleExchanges, type SaleExchange } from '@/lib/chat/saleExchanges';

/** Trocas/devoluções dos pedidos visíveis na ficha: 1 leitura ao abrir (cache 5 min), sem polling. */
export function useSaleExchanges(saleIds: string[], enabled = true) {
  const ids = [...new Set(saleIds)].sort();
  const q = useQuery({ queryKey: ['sale-exchanges', ids.join(',')], enabled: enabled && ids.length > 0, staleTime: 300000, queryFn: () => loadSaleExchanges(ids) });
  const bySale = new Map<string, SaleExchange[]>();
  for (const r of q.data || []) bySale.set(r.sale_id, [...(bySale.get(r.sale_id) || []), r]);
  return { ...q, bySale };
}
