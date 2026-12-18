// Pedido enviado em mais de um pacote: monta o que a cliente vê de cada pacote.
// Nunca devolve transportadora nem código real; só número do pacote, produtos, datas e movimentações já traduzidas.
import type { PublicEvent } from './shipment-stages.ts';

export interface PackageRow {
  sale_id: string; seq: number; tracking_code: string | null; shipped_at: string;
  items: { name?: string | null; variant?: string | null; size?: string | null; qty?: number | string | null }[] | null;
  real_events: unknown[] | null; delivered_at: string | null;
}
export interface PublicPackageItem { name: string; detail: string; qty: number }
export interface PublicPackage { number: number; label: string; status: string; shipped_at: string; delivered_at: string | null; items: PublicPackageItem[]; events: PublicEvent[] }
export interface PublicPackages { packages: PublicPackage[]; remaining: PublicPackageItem[]; remaining_label: string | null }

const norm = (code: string | null | undefined) => String(code || '').trim().toUpperCase();
const itemOf = (i: { name?: string | null; variant?: string | null; size?: string | null; qty?: number | string | null }): PublicPackageItem => ({
  name: String(i.name || 'Produto'),
  detail: [i.variant, i.size && `Tam ${i.size}`].filter(Boolean).join(' · '),
  qty: Number(i.qty) || 1,
});

export function publicPackages(rows: PackageRow[], opts: {
  /** Código que o acompanhamento principal está seguindo agora. */
  currentCode: string | null;
  currentDeliveredAt: string | null;
  currentRealEvents: unknown[];
  /** Traduz movimentações reais para as linhas públicas (sem transportadora). */
  toPublic: (real: unknown[], sentAt: number) => PublicEvent[];
  remaining: { name?: string | null; variant?: string | null; size?: string | null; qty?: number | string | null }[];
}): PublicPackages | null {
  const bySeq = new Map<number, PackageRow[]>();
  for (const row of rows) bySeq.set(row.seq, [...(bySeq.get(row.seq) || []), row]);
  const remaining = opts.remaining.map(itemOf);
  // Envio único (um pacote só e nada pendente) continua com a página de sempre.
  if (bySeq.size < 2 && !remaining.length) return null;
  const packages = [...bySeq.keys()].sort((a, b) => a - b).map((seq) => {
    const group = bySeq.get(seq)!;
    const first = group[0];
    const current = !!norm(first.tracking_code) && norm(first.tracking_code) === norm(opts.currentCode);
    const deliveredAt = current ? opts.currentDeliveredAt : (group.find((r) => r.delivered_at)?.delivered_at || null);
    const real = current ? opts.currentRealEvents : ((group.find((r) => Array.isArray(r.real_events) && r.real_events.length)?.real_events as unknown[]) || []);
    const sentAt = new Date(first.shipped_at).getTime();
    const events: PublicEvent[] = [{ title: 'Pacote enviado', at: first.shipped_at } as PublicEvent, ...opts.toPublic(real, sentAt)]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    return {
      number: seq, label: `${seq}º pacote`, status: deliveredAt ? 'Entregue' : (events[0]?.title || 'Pacote enviado'),
      shipped_at: first.shipped_at, delivered_at: deliveredAt, items: group.flatMap((r) => (r.items || []).map(itemOf)), events,
    };
  });
  const next = (packages[packages.length - 1]?.number || 0) + 1;
  return { packages, remaining, remaining_label: remaining.length ? `${next}º pacote — aguardando produto` : null };
}
