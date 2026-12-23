import { supabase } from "@/integrations/supabase/client";

/** Envio em mais de um pacote: o que saiu em cada pacote e o que ainda falta enviar. */
export interface PackageItem { id?: string; name: string | null; variant: string | null; size: string | null; sku: string | null; qty: number }
export interface ShipmentPackage {
  seq: number;
  /** "1º pacote", "2º pacote"... */
  label: string;
  code: string | null;
  carrier: string | null;
  trackingUrl: string | null;
  shippedAt: string;
  shippedBy: string | null;
  items: PackageItem[];
}
export interface PackageRow {
  anchor_sale_id?: string; sale_id: string; seq: number; tracking_code: string | null; carrier: string | null; tracking_carrier: string | null;
  tracking_url: string | null; items: unknown; shipped_at: string; shipped_by_name: string | null;
}
interface StageItem {
  id: string; product_name: string | null; variant_name: string | null; size: string | null; sku: string | null; quantity: number;
  expedition_completed_qty?: number | null; expedition_total_qty?: number;
}

export const packageLabel = (seq: number) => `${seq}º pacote`;
export const packageDay = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
const pairs = (n: number) => `${n} ${n === 1 ? "par" : "pares"}`;
const sameCode = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();

/** Vendas do mesmo envio que saíram no mesmo pacote viram uma linha só, com os produtos somados. */
export function groupPackages(rows: PackageRow[]): ShipmentPackage[] {
  const bySeq = new Map<number, ShipmentPackage>();
  const seenSale = new Set<string>();
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    const key = `${row.seq}:${row.sale_id}`;
    if (seenSale.has(key)) continue;
    seenSale.add(key);
    const items = (Array.isArray(row.items) ? row.items : []).map((i: any): PackageItem => ({
      id: i?.id, name: i?.name ?? null, variant: i?.variant ?? null, size: i?.size ?? null, sku: i?.sku ?? null, qty: Number(i?.qty) || 1,
    }));
    const current = bySeq.get(row.seq);
    if (current) { current.items.push(...items); continue; }
    bySeq.set(row.seq, {
      seq: row.seq, label: packageLabel(row.seq), code: row.tracking_code, carrier: row.carrier || row.tracking_carrier,
      trackingUrl: row.tracking_url, shippedAt: row.shipped_at, shippedBy: row.shipped_by_name, items,
    });
  }
  return [...bySeq.values()];
}

/** Uma leitura para todos os pedidos da tela: devolve os pacotes do envio de cada um (inclui os do agrupamento). */
export async function loadShipmentPackages(saleIds: string[]): Promise<Record<string, ShipmentPackage[]>> {
  const ids = [...new Set(saleIds)];
  if (!ids.length) return {};
  // O servidor aceita 200 por chamada: listas maiores vão em blocos, um de cada vez, para nenhum pedido ficar sem o histórico.
  const byAnchor: Record<string, PackageRow[]> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.rpc("expedition_shipment_packages" as any, { p_sale_ids: ids.slice(i, i + 200) });
    if (error) throw error;
    for (const row of (data || []) as PackageRow[]) (byAnchor[row.anchor_sale_id || row.sale_id] ||= []).push(row);
  }
  return Object.fromEntries(Object.entries(byAnchor).map(([id, rows]) => [id, groupPackages(rows)]));
}

/** O que ainda não saiu, a partir dos produtos do pedido já carregados na tela. */
export function remainingItems(items: StageItem[]): PackageItem[] {
  return items.map((item) => {
    const total = Number(item.expedition_total_qty ?? item.quantity) || 0;
    return { id: item.id, name: item.product_name, variant: item.variant_name, size: item.size, sku: item.sku, qty: total - (Number(item.expedition_completed_qty) || 0) };
  }).filter((item) => item.qty > 0);
}

/** O que falta enviar de uma venda, comparando o que foi vendido com o que já saiu nos pacotes (para telas sem as etapas carregadas). */
export function remainingFromPackages(items: { id: string; product_name?: string | null; variant_name?: string | null; size?: string | null; sku?: string | null; quantity: number }[], packages: ShipmentPackage[]): PackageItem[] {
  const sent = new Map<string, number>();
  for (const pkg of packages) for (const item of pkg.items) if (item.id) sent.set(item.id, (sent.get(item.id) || 0) + item.qty);
  return items.map((item) => ({ id: item.id, name: item.product_name ?? null, variant: item.variant_name ?? null, size: item.size ?? null, sku: item.sku ?? null, qty: (Number(item.quantity) || 0) - (sent.get(item.id) || 0) }))
    .filter((item) => item.qty > 0);
}

export const remainingPairs = (items: StageItem[]) => remainingItems(items).reduce((sum, item) => sum + item.qty, 0);

/** Selo da lista: "Envio parcial — falta 1 par". Vazio quando nada saiu ainda. */
export function partialBadgeText(packagesSent: number, pairsLeft: number): string | null {
  if (!packagesSent || pairsLeft <= 0) return null;
  return `Envio parcial — ${pairsLeft === 1 ? "falta" : "faltam"} ${pairs(pairsLeft)}`;
}

/** Nome do pacote que está sendo preparado agora: "2º pacote — restante". */
export const nextPackageLabel = (packagesSent: number) => `${packageLabel(packagesSent + 1)} — restante`;

/** O código digitado é de um pacote que já saiu? (o restante precisa de código novo) */
export const packageWithCode = (packages: ShipmentPackage[], code: string) => packages.find((p) => sameCode(p.code, code)) || null;

/**
 * Mensagem de rastreio quando o pedido saiu em mais de um pacote: a cliente recebe os códigos de todos,
 * nunca só o último. Sem pacote anterior, a mensagem volta igual.
 */
export function withPackagesNote(message: string, packages: ShipmentPackage[], currentCode: string): string {
  const earlier = packages.filter((p) => p.code && !sameCode(p.code, currentCode));
  if (!earlier.length) return message;
  const lines = earlier.map((p) => `${p.label} (enviado em ${packageDay(p.shippedAt)}): ${p.code}`);
  const current = currentCode.trim();
  const already = packages.find((p) => sameCode(p.code, current));
  if (current) lines.push(`${already ? already.label : packageLabel(Math.max(...packages.map((p) => p.seq)) + 1)}: ${current}`);
  return `${message}\n\nSeu pedido foi enviado em mais de um pacote:\n${lines.join("\n")}`;
}

/**
 * Pacotes de UM pedido (chat do PDV e da live): o envio pode juntar pedidos unificados, então cada pedido
 * mostra só os pacotes em que saiu algum produto dele. Sem os ids dos produtos, mostra todos os pacotes do envio.
 */
export function packagesForOrder(packages: ShipmentPackage[], itemIds: string[]): ShipmentPackage[] {
  if (!itemIds.length) return packages;
  const own = new Set(itemIds);
  return packages.map((pkg) => ({ ...pkg, items: pkg.items.filter((item) => !item.id || own.has(item.id)) })).filter((pkg) => pkg.items.length > 0);
}

/** "1x Tênis X (37), 2x Sandália Y" — resumo curto dos produtos de um pacote. */
export const packageItemsText = (items: PackageItem[]) =>
  items.map((item) => `${item.qty}x ${item.name || "Produto"}${item.size ? ` (${item.size})` : ""}`).join(", ");
