import { supabase } from '@/integrations/supabase/client';

/** Trocas/devoluções dos pedidos da ficha do chat + situação da postagem reversa (só exibição). */
export interface SaleExchange {
  id: string; sale_id: string; codigo: string | null; tipo: string; status: string; created_at: string;
  reverse_code: string | null; valid_until: string | null; tracking_status: string | null;
  tracking_posted_at: string | null; tracking_delivered_at: string | null; tracking_last_event: string | null; tracking_checked_at: string | null;
  /** Envio do novo par (troca): venda de reposição, despacho, código real e link próprio. */
  replacement_sale_id?: string | null; replacement_shipped_at?: string | null; replacement_real_code?: string | null;
  replacement_carrier?: string | null; replacement_public_code?: string | null;
}
export const REVERSE_CACHE_MS = 30 * 60 * 1000;
const ddmm = (v: string | null) => v ? new Date(v).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }) : '';
export const isOpenExchange = (e: Pick<SaleExchange, 'status'>) => e.status !== 'concluida' && e.status !== 'cancelada';
const tipoLabel = (t: string) => t === 'devolucao' ? 'Devolução' : 'Troca';

/** Situação da postagem reversa em palavras simples; null quando não há código ou rastreio. */
export function reverseTrackingLine(e: SaleExchange): string | null {
  if (!e.reverse_code) return null;
  switch (e.tracking_status) {
    case 'nao_postado': return 'Ainda não postou';
    case 'postado': return `Postado em ${ddmm(e.tracking_posted_at)}`;
    case 'em_transito': return 'Em trânsito para a loja';
    case 'entregue': return `Entregue na loja em ${ddmm(e.tracking_delivered_at)}${e.status === 'aguardando_retorno' || e.status === 'iniciada' ? ' · falta conferir' : ''}`;
    default: return null;
  }
}

/** Situação do envio do novo par; null em devolução ou quando a troca ainda não tem reposição a despachar. */
export function replacementShipmentLine(e: SaleExchange): string | null {
  if (e.tipo === 'devolucao' || !e.replacement_sale_id || e.status === 'cancelada') return null;
  if (e.replacement_shipped_at) return `Novo par enviado em ${ddmm(e.replacement_shipped_at)}`;
  return e.status === 'concluida' || e.status === 'aguardando_envio' ? 'Novo par ainda não despachado' : null;
}

/** Etiqueta curta para o card do pedido: "Devolução aberta · aguardando postagem" etc. */
export function exchangeBadgeLabel(e: SaleExchange): string {
  const t = tipoLabel(e.tipo);
  switch (e.status) {
    case 'cancelada': return `${t} cancelada`;
    case 'concluida': return `${t} concluída`;
    case 'recebido_conferencia': return `${t} · recebida na loja, em conferência`;
    case 'aguardando_envio': return `${t} · aguardando envio da reposição`;
    default: {
      const tr = e.tracking_status;
      const step = tr === 'entregue' ? 'entregue na loja, falta conferir' : tr === 'em_transito' || tr === 'postado' ? 'em trânsito para a loja' : e.reverse_code ? 'aguardando postagem' : 'aguardando código de postagem';
      return `${t} aberta · ${step}`;
    }
  }
}

export const staleReverseCodes = (rows: SaleExchange[], now = Date.now()) => [...new Set(rows
  .filter(r => r.reverse_code && isOpenExchange(r) && (!r.tracking_checked_at || now - new Date(r.tracking_checked_at).getTime() >= REVERSE_CACHE_MS))
  .map(r => r.reverse_code as string))].slice(0, 10);

/** Uma leitura; se houver código reverso com cache vencido, consulta os Correios uma vez e relê. */
export async function loadSaleExchanges(saleIds: string[]): Promise<SaleExchange[]> {
  const ids = [...new Set(saleIds)].slice(0, 100);
  if (!ids.length) return [];
  const read = async () => { const { data, error } = await supabase.rpc('chat_sale_exchanges', { p_sale_ids: ids }); if (error) throw error; return (data || []) as SaleExchange[]; };
  const rows = await read();
  const codes = staleReverseCodes(rows);
  if (!codes.length) return rows;
  const { error } = await supabase.functions.invoke('reverse-tracking-refresh', { body: { codes } });
  return error ? rows : read();
}
