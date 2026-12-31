import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, CheckCircle2, FileSignature, Layers, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { fetchExpeditionOrders, type ExpOrder } from "@/lib/pos/expedition";
import { alertsOfOrders, buildShippingNotes, type ShippingNote } from "@/lib/pos/shippingAlert";
import { printDeliveryReceipt, type DeliveryReceiptData } from "@/lib/pos/deliveryReceipt";
import type { ShipmentPackage } from "@/lib/pos/salePackages";
import { ExpGeneralPickingScan } from "@/components/pos/expedition/ExpGeneralPickingScan";
import { ExpWaitingPanel } from "@/components/pos/expedition/ExpWaitingPanel";
import { MobilePdvCamera } from "./MobilePdvCamera";
import { buildExchangeLocks, type ExchangeLockRow } from "@/lib/pos/exchangeReplacementLock";
import { loadReverseStates } from "@/lib/pos/reverseArrival";
import { readInChunks, RPC_CHUNK } from "@/lib/pos/chunkedRead";

type Ask = (notes: ShippingNote[], action: string) => Promise<boolean>;
export const PICK_SCOPE_PAGE = 100;
export const PICK_SCOPE_MAX = 800;

/** Fila inteira da Separação (loja e filtros da tela, sem a busca): o bipe acha o par mesmo fora da página aberta. */
export async function loadPickScope(store: string, shipping: string, origin: string): Promise<ExpOrder[]> {
  const out: ExpOrder[] = [];
  for (let offset = 0; offset < PICK_SCOPE_MAX; offset += PICK_SCOPE_PAGE) {
    const rows = await fetchExpeditionOrders(store, "separacao", undefined, "all", "", { limit: PICK_SCOPE_PAGE, offset, shipping, origin });
    out.push(...rows);
    if (rows.length < PICK_SCOPE_PAGE) break;
  }
  if (!out.length) return out;
  // A ordem da bipagem precisa da mesma chegada da reversa usada na lista; uma leitura para toda a fila.
  const ids = out.map(order => order.id);
  const states = await loadReverseStates({ replacementSaleIds: ids }).catch(() => null);
  let lockRows: ExchangeLockRow[];
  if (states) {
    lockRows = states.filter(row => row.pedido_novo_id) as ExchangeLockRow[];
  } else {
    const fallback = await readInChunks<ExchangeLockRow>(ids, RPC_CHUNK, chunk => supabase.from("trocas_devolucoes")
      .select("pedido_novo_id,codigo_devolucao,status,modo_expedicao")
      .in("pedido_novo_id", chunk).not("status", "in", "(cancelada,concluida)"));
    if (fallback.failedIds.length) throw new Error("Não consegui conferir as trocas desta fila.");
    lockRows = fallback.rows.filter(row => row.pedido_novo_id);
  }
  const locks = buildExchangeLocks(lockRows);
  return out.map(order => ({ ...order, exchangeLock: locks[order.id] }));
}

/**
 * Separação no celular: a mesma barra do computador (mesma fila, mesma ordem de prioridade, mesma trava no servidor),
 * com a câmera como leitor. Quando a página aberta já é a fila inteira, não há leitura extra.
 */
export function MobilePickingScan({ store, shipping, origin, page, pageIsWholeQueue, ask, onRefresh }: {
  store: string; shipping: string; origin: string; page: ExpOrder[]; pageIsWholeQueue: boolean; ask: Ask; onRefresh: () => void;
}) {
  const [camera, setCamera] = useState(false);
  const scope = useQuery({ queryKey: ["mobile-pdv-expedition", "pick-scope", store, shipping, origin], enabled: !pageIsWholeQueue,
    queryFn: () => loadPickScope(store, shipping, origin) });
  const orders = pageIsWholeQueue ? page : scope.data || [];
  const notesFor = buildShippingNotes(orders);
  if (!pageIsWholeQueue && scope.isError) return <div role="alert" className="space-y-2 rounded-lg border-2 border-destructive p-3 text-sm"><p className="font-semibold">Não consegui carregar a fila da Separação para bipar.</p><Button variant="outline" className="h-12 w-full" onClick={() => void scope.refetch()}><RefreshCw className="mr-2 h-5 w-5" />Tentar de novo</Button></div>;
  if (!pageIsWholeQueue && scope.isPending) return <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-5 w-5 animate-spin" />Carregando a fila da Separação para bipar…</p>;
  return <ExpGeneralPickingScan orders={orders} onRefresh={onRefresh} scopeHint={`O bipe procura em toda a fila da Separação (${orders.length} pedido(s)), não só nesta página.`}
      guard={(ids, action) => { const touched = new Set(ids); return ask(alertsOfOrders(orders.filter(o => touched.has(o.id)), notesFor), action); }}
      renderCamera={onScan => camera ? <MobilePdvCamera onScan={onScan} onClose={() => setCamera(false)} /> : <Button variant="outline" className="h-12 w-full" onClick={() => setCamera(true)}><Camera className="mr-2 h-5 w-5" />Bipar com a câmera</Button>} />;

}

/** Aguardando no celular: o mesmo painel do computador, com o botão CHEGOU. */
export function MobileWaiting({ store, list, ask, onRefresh, reloadKey }: { store: string; list: (ExpOrder & { packages?: ShipmentPackage[] })[]; ask: Ask; onRefresh: () => void; reloadKey: unknown }) {
  const packages = Object.fromEntries(list.filter(o => o.packages?.length).map(o => [o.id, o.packages!]));
  return <ExpWaitingPanel storeId={store} onRefresh={onRefresh} reloadKey={reloadKey} packagesBySale={packages}
    guard={(touched, action, all) => ask(alertsOfOrders(touched, buildShippingNotes(all?.length ? all : touched)), action)} />;
}

/** Depois de concluir retirada/mototaxista: o comprovante abre com um toque (o navegador do celular exige o toque). */
export function MobileReceiptDone({ receipt, partial, onClose }: { receipt: DeliveryReceiptData; partial: boolean; onClose: () => void }) {
  const print = () => { try { printDeliveryReceipt(receipt, { ownWindow: true }); } catch (failure) { toast.error(failure instanceof Error ? failure.message : "Não consegui abrir o comprovante"); } };
  return <section className="space-y-4 py-6 text-center" aria-label="Pedido concluído">
    <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-600" />
    <h2 className="text-xl font-bold">{partial ? "Envio parcial registrado" : "Expedição concluída"}</h2>
    <p className="text-sm">{receipt.customerName || "Cliente"} · pedido {receipt.orderCode}</p>
    <p className="text-sm text-muted-foreground">{receipt.kind === "retirada" ? "Retirada na loja" : "Entrega por mototaxista"}: imprima o comprovante para a cliente assinar. Depois dá para anexar a foto do assinado em Concluídos.</p>
    <Button className="h-12 w-full text-base" onClick={print}><FileSignature className="mr-2 h-5 w-5" />Imprimir comprovante</Button>
    <Button variant="outline" className="h-12 w-full" onClick={onClose}>Voltar à fila</Button>
  </section>;
}

export function UnifiedBadge({ order }: { order: ExpOrder }) {
  return order.expedition_group_id ? <Badge variant="outline" className="h-auto whitespace-normal border-2 border-sky-600 text-sm font-bold text-sky-800 dark:text-sky-300"><Layers className="mr-1 h-4 w-4 shrink-0" />Envio unificado com outro pedido da cliente</Badge> : null;
}

/** Preparação: desfaz a união do envio inteiro pelo servidor (registra quem desfez e não une de novo sozinho). */
export function MobileUndoUnify({ order, onDone }: { order: ExpOrder; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!order.expedition_group_id || order.expedition_stage !== "preparacao") return null;
  const undo = async () => {
    setBusy(true);
    try {
      const { data: members, error: readError } = await supabase.from("pos_sales").select("id").eq("expedition_group_id", order.expedition_group_id!).limit(50);
      if (readError) throw readError;
      const { error } = await supabase.rpc("expedition_undo_unify" as never, { p_sale_ids: [...new Set([order.id, ...(members || []).map(m => m.id)])] } as never);
      if (error) throw error;
      toast.success("Unificação desfeita"); onDone();
    } catch (failure) { toast.error((failure as { message?: string })?.message || "Erro ao desfazer"); }
    finally { setBusy(false); }
  };
  return <Button variant="outline" className="h-12 w-full" disabled={busy} onClick={() => void undo()}>{busy ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <Layers className="mr-2 h-5 w-5" />}Desfazer unificação</Button>;
}
