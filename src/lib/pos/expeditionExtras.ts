import { supabase } from "@/integrations/supabase/client";
import { ITEM_CHUNK, RPC_CHUNK, readInChunks } from "./chunkedRead";
import { loadShipmentPackages, type ShipmentPackage } from "./salePackages";
import { loadReverseStates } from "./reverseArrival";
import { buildExchangeLocks, type ExchangeLock, type ExchangeLockRow } from "./exchangeReplacementLock";

/**
 * Complementos dos cartões da Expedição (cotação, selo dos Correios, pacotes, nota reduzida e trava de troca).
 * Valem para TODOS os pedidos da lista, em blocos; o que falhar volta em `failed` para a tela avisar,
 * nunca como "não tem".
 */
export type ExtraKind = "freight" | "correios" | "packages" | "priceAdj" | "locks" | "refunds";
export const EXTRA_LABEL: Record<ExtraKind, string> = {
  freight: "última cotação", correios: "selo dos Correios", packages: "histórico de pacotes",
  priceAdj: "nota reduzida", locks: "trava de produto de troca", refunds: "aviso de estorno",
};
type Summary = { cheapest: unknown; selected: unknown };
export type CorreiosBadge = { id: string; codigo_objeto: string | null; status: string };
/** Estorno ligado ao pedido: pedido/em andamento, com erro ou já feito (valor somado; full = devolveu tudo). */
export type RefundFlag = { state: "pendente" | "falhou" | "feito"; amount: number; full: boolean };
const money = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
/** Texto do aviso no cartão. Só estorno parcial já feito deixa enviar (o restante). */
export function refundFlagNotice(f: RefundFlag): { text: string; block: boolean } {
  const v = money(f.amount);
  if (f.state === "pendente") return { text: `⛔ ESTORNO DE ${v} PEDIDO — NÃO ENVIAR ATÉ RESOLVER`, block: true };
  if (f.state === "falhou") return { text: `⛔ ESTORNO DE ${v} DEU ERRO — NÃO ENVIAR ATÉ RESOLVER`, block: true };
  return f.full
    ? { text: `⛔ PEDIDO JÁ ESTORNADO (${v}) — NÃO ENVIAR`, block: true }
    : { text: `⚠ ESTORNO PARCIAL DE ${v} JÁ FEITO — ENVIAR SÓ O RESTANTE`, block: false };
}
export interface CardExtras {
  freightDates: Record<string, string>;
  freightSummaries: Record<string, Summary>;
  correios: Record<string, CorreiosBadge>;
  packages: Record<string, ShipmentPackage[]>;
  priceAdj: Record<string, { refund_amount: number }>;
  locks: Record<string, ExchangeLock>;
  refunds: Record<string, RefundFlag>;
  failed: ExtraKind[];
}

async function lockRows(ids: string[]): Promise<{ rows: ExchangeLockRow[]; failed: boolean }> {
  // A mesma leitura traz a situação da reversa; se ela falhar, a trava continua com o aviso de sempre.
  const states = await loadReverseStates({ replacementSaleIds: ids }).catch(() => null);
  if (states) return { rows: states.filter((t) => t.pedido_novo_id) as ExchangeLockRow[], failed: false };
  const r = await readInChunks<ExchangeLockRow>(ids, RPC_CHUNK, (chunk) => supabase.from("trocas_devolucoes")
    .select("pedido_novo_id, codigo_devolucao, status, modo_expedicao").in("pedido_novo_id", chunk).not("status", "in", "(cancelada,concluida)"));
  return { rows: r.rows.filter((t) => t.pedido_novo_id), failed: r.failedIds.length > 0 };
}

export async function loadCardExtras(saleIds: string[], stage: string): Promise<CardExtras> {
  const ids = [...new Set(saleIds)];
  const out: CardExtras = { freightDates: {}, freightSummaries: {}, correios: {}, packages: {}, priceAdj: {}, locks: {}, refunds: {}, failed: [] };
  if (!ids.length) return out;
  // Cada tipo lê seus blocos em sequência; os tipos correm lado a lado, como antes.
  const [freight, ships, packs, adj, locks, refunds] = await Promise.all([
    readInChunks<{ sale_id: string; quoted_at: string; cheapest: unknown; selected: unknown }>(ids, RPC_CHUNK,
      (chunk) => supabase.rpc("latest_sale_freight_summaries" as never, { p_sale_ids: chunk } as never)),
    readInChunks<{ id: string; sale_ids: string[]; codigo_objeto: string | null; status: string; dispatched_at: string | null }>(ids, ITEM_CHUNK,
      (chunk) => supabase.from("correios_shipments").select("id,sale_ids,codigo_objeto,status,dispatched_at").overlaps("sale_ids", chunk)
        .not("status", "in", "(cancelada,erro)").order("created_at").limit(200)),
    loadShipmentPackages(ids).catch(() => null),
    readInChunks<{ sale_id: string; refund_amount: number }>(ids, RPC_CHUNK,
      (chunk) => supabase.from("pos_sale_price_adjustments" as never).select("sale_id, refund_amount").in("sale_id", chunk).is("reverted_at", null)),
    lockRows(ids),
    // Pedido já concluído com devolução é rotina: o aviso de estorno só vale para a fila aberta.
    stage === "concluido" ? Promise.resolve({ rows: [], failedIds: [] } as { rows: { sale_id: string; state: RefundFlag["state"]; amount: number; full_refund: boolean }[]; failedIds: string[] })
      : readInChunks<{ sale_id: string; state: RefundFlag["state"]; amount: number; full_refund: boolean }>(ids, RPC_CHUNK,
        (chunk) => supabase.rpc("expedition_refund_flags" as never, { p_sale_ids: chunk } as never)),
  ]);
  for (const row of freight.rows) { out.freightDates[row.sale_id] = row.quoted_at; out.freightSummaries[row.sale_id] = { cheapest: row.cheapest, selected: row.selected }; }
  // Etiqueta de pacote que já saiu não é a etiqueta em uso: fica fora do selo e da impressão em lote.
  for (const sh of ships.rows) if (!sh.dispatched_at || stage === "concluido") for (const id of sh.sale_ids) out.correios[id] = { id: sh.id, codigo_objeto: sh.codigo_objeto, status: sh.status };
  if (packs) out.packages = packs;
  for (const a of adj.rows) out.priceAdj[a.sale_id] = { refund_amount: Number(a.refund_amount) };
  out.locks = buildExchangeLocks(locks.rows);
  for (const r of refunds.rows) out.refunds[r.sale_id] = { state: r.state, amount: Number(r.amount), full: !!r.full_refund };
  if (refunds.failedIds.length) out.failed.push("refunds");
  if (freight.failedIds.length) out.failed.push("freight");
  if (ships.failedIds.length) out.failed.push("correios");
  if (!packs) out.failed.push("packages");
  if (adj.failedIds.length) out.failed.push("priceAdj");
  if (locks.failed) out.failed.push("locks");
  return out;
}
