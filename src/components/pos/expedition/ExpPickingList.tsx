import { useItemPhotos } from "@/hooks/useItemPhotos";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { syncWaitingProductsFlag } from "./waitingFlag";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { throwIfAnyError } from "@/lib/pos/expeditionActions";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2, Printer, Package, Store, ChevronRight, Pencil, ShoppingCart, LayoutGrid, CalendarDays, PauseCircle } from "lucide-react";
import { ExpGeneralPickingScan } from "./ExpGeneralPickingScan";
import { ExpGradeReport } from "./ExpGradeReport";
import { ExpArrivalsDialog } from "./ExpArrivalsDialog";
import { ExpItem, ExpOrder, ExpStage, orderChannelLabel } from "./expeditionTypes";
import { expeditionPriorityRank } from "@/lib/expeditionPriority";
import { ExpStockAdjustDialog, StockRow } from "./ExpStockAdjustDialog";
import { ExpPurchaseRequestDialog, PurchaseTarget } from "./ExpPurchaseRequestDialog";
import type { ExchangeLock } from "@/lib/pos/exchangeReplacementLock";


interface Props {
  orders: ExpOrder[];
  stage: ExpStage;
  onRefresh: () => void;
  storeId?: string;
  exchangeLocks?: Record<string, ExchangeLock>;
  /** Pedido com aviso de atenção: confirma na tela antes de mover (false = não continuar). */
  guard?: (saleIds: string[], action: string) => Promise<boolean>;
}

interface PickLine {
  key: string;
  product_name: string;
  variant_name: string | null;
  size: string | null;
  sku: string | null;
  barcode: string | null;
  quantity: number;
  orders: { id: string; customer: string; qty: number; created_at: string; channel: string; waiting: boolean }[];
}

const lineKey = (it: any) =>
  [
    (it.product_name || "").trim().toLowerCase(),
    (it.variant_name || "").trim().toLowerCase(),
    (it.size || "").trim().toLowerCase(),
  ].join("|");

/** Pedido na fila de separação (da etapa Separação ou pendências da etapa Aguardando). */
interface PickEntry {
  o: ExpOrder;
  waiting: boolean;
}

/** Itens com a quantidade que AINDA falta separar (desconta o que já foi separado). */
const pendingItems = (o: ExpOrder, waiting: boolean) =>
  o.items.map((it: ExpItem) => {
    const picked = waiting ? Number(it.expedition_picked_qty) || 0 : 0;
    const qty = Number(it.quantity) || 0;
    return { item: it, picked, eff: Math.max(0, qty - picked) };
  });

const prefixOf = (o: ExpOrder) => (expeditionPriorityRank(o) <= 2 ? "p" : "n");

/** Etapa SEPARAÇÃO: lista unificada de produtos a separar (não de pedidos). */
export function ExpPickingList({ orders, stage, onRefresh, storeId, guard, exchangeLocks }: Props) {
  const [separated, setSeparated] = useState<Record<string, number>>({});
  const [stock, setStock] = useState<Record<string, StockRow[]>>({});
  const [resolved, setResolved] = useState<
    Record<string, { name: string; variant: string | null; size: string | null; sku: string | null }>
  >({});
  const [qtyDialog, setQtyDialog] = useState<PickLine | null>(null);
  const [qtyInput, setQtyInput] = useState("");
  /** Envio parcial de um produto para AGUARDANDO (ex.: 3 pares, mandar só 2). */
  const [waitDialog, setWaitDialog] = useState<PickLine | null>(null);
  const [waitInput, setWaitInput] = useState("");
  const [advancing, setAdvancing] = useState(false);
  const [adjustLine, setAdjustLine] = useState<PickLine | null>(null);
  const [purchaseTarget, setPurchaseTarget] = useState<PurchaseTarget | null>(null);
  const [gradeOpen, setGradeOpen] = useState(false);
  const [arrivalsOpen, setArrivalsOpen] = useState(false);

  const allEntries = useMemo<PickEntry[]>(
    () => orders.map((o) => ({ o, waiting: false })),
    [orders],
  );

  const buildLines = (list: PickEntry[], prefix: string) => {
    const map = new Map<string, PickLine>();
    for (const { o, waiting } of list) {
      for (const { item: it, eff } of pendingItems(o, waiting)) {
        if (eff <= 0) continue;
        const k = `${prefix}|${lineKey(it)}`;
        const cur =
          map.get(k) ||
          ({
            key: k,
            product_name: it.product_name || "Produto",
            variant_name: it.variant_name,
            size: it.size,
            sku: it.sku,
            barcode: it.barcode,
            quantity: 0,
            orders: [],
          } as PickLine);
        cur.quantity += eff;
        cur.barcode = cur.barcode || it.barcode;
        cur.sku = cur.sku || it.sku;
        cur.orders.push({
          id: o.id,
          customer: o.customer_name || "Sem nome",
          qty: eff,
          created_at: o.created_at,
          channel: orderChannelLabel(o),
          waiting,
        });
        map.set(k, cur);
      }
    }
    return [...map.values()].sort((a, b) => a.product_name.localeCompare(b.product_name));
  };

  const sections = useMemo(() => {
    // Produtos já enviados para AGUARDANDO não voltam a aparecer na SEPARAÇÃO.
    // Os pedidos aguardando continuam em allEntries apenas para manter o envio
    // unificado coeso quando um dos outros pedidos avançar parcialmente.
    const visibleEntries = allEntries.filter((e) => !e.waiting);
    const prio = visibleEntries.filter((e) => expeditionPriorityRank(e.o) <= 2);
    const rest = visibleEntries.filter((e) => expeditionPriorityRank(e.o) > 2);
    return [
      { id: "p", title: "PRIORITÁRIOS", lines: buildLines(prio, "p") },
      { id: "n", title: "DEMAIS PEDIDOS", lines: buildLines(rest, "n") },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allEntries]);

  const lines = useMemo(() => sections.flatMap((s) => s.lines), [sections]);
  const photos = useItemPhotos(lines.map((l) => itemPhotoKey(l)));

  const loadStock = async () => {
    const barcodes = [...new Set(lines.map((l) => (l.barcode || "").trim()).filter(Boolean))];
    const skus = [...new Set(lines.map((l) => (l.sku || "").trim()).filter(Boolean))];
    const codes = [...new Set([...barcodes, ...skus])];
    if (!codes.length) return;

    const select =
      "id, name, variant, size, barcode, sku, stock, store_id, pos_stores!inner(name, is_simulation, is_active)";
    const base = () =>
      supabase
        .from("pos_products")
        .select(select)
        .eq("pos_stores.is_simulation", false)
        .eq("pos_stores.is_active", true)
        .limit(2000);

    try {
      // Consultas separadas (barcode / sku) evitam quebrar o filtro `or` com valores especiais.
      const [byBarcode, bySku] = await Promise.all([base().in("barcode", codes), base().in("sku", codes)]);
      if (byBarcode.error) console.error("[picking] barcode lookup", byBarcode.error);
      if (bySku.error) console.error("[picking] sku lookup", bySku.error);

      const rows = [...(byBarcode.data || []), ...(bySku.data || [])] as any[];
      const map: Record<string, StockRow[]> = {};
      const names: Record<string, { name: string; variant: string | null; size: string | null; sku: string | null }> = {};
      const seen = new Set<string>();
      for (const r of rows) {
        const dedup = `${r.id}`;
        const keys = [r.barcode, r.sku]
          .map((v: any) => (v ? String(v).trim() : ""))
          .filter((v: string) => v && codes.includes(v));
        for (const k of keys) {
          if (!seen.has(`${dedup}|${k}`)) {
            seen.add(`${dedup}|${k}`);
            const arr = map[k] || [];
            arr.push({
              product_id: r.id,
              store_id: r.store_id,
              store: r.pos_stores?.name || "Loja",
              stock: Number(r.stock) || 0,
            });
            map[k] = arr;
          }
          if (!names[k] && r.name) {
            names[k] = { name: r.name, variant: r.variant || null, size: r.size || null, sku: r.sku || null };
          }
        }
      }
      setStock(map);
      setResolved(names);
    } catch (e) {
      console.error("[picking] loadStock", e);
    }
  };


  useEffect(() => {
    loadStock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines]);


  /**
   * Distribui o que foi separado entre os pedidos.
   * 1ª passada: pedidos que ficam COMPLETOS (não deixa um item "roubar" o par de quem fecharia o pedido).
   * 2ª passada: sobras vão para pedidos parciais (que ficarão em AGUARDANDO).
   */
  const allocation = useMemo(() => {
    const remaining = { ...separated };
    // O que já está em AGUARDANDO nunca pode consumir uma seleção feita na
    // SEPARAÇÃO. Ele só acompanha o próprio envio unificado em selectedEntries.
    const sorted = allEntries.filter((e) => !e.waiting).sort(
      (a, b) => +new Date(a.o.created_at) - +new Date(b.o.created_at),
    );
    const picked = new Map<string, Map<string, number>>();
    const full = new Set<string>();

    const needOf = (e: PickEntry) => {
      const pref = prefixOf(e.o);
      const byLine = new Map<string, number>();
      const byItem: { itemId: string; key: string; eff: number }[] = [];
      for (const { item, eff } of pendingItems(e.o, e.waiting)) {
        const k = `${pref}|${lineKey(item)}`;
        byLine.set(k, (byLine.get(k) || 0) + eff);
        byItem.push({ itemId: item.id, key: k, eff });
      }
      return { byLine, byItem };
    };

    for (const e of sorted) {
      const { byLine, byItem } = needOf(e);
      if (!byItem.length) continue;
      let ok = true;
      for (const [k, q] of byLine) if ((remaining[k] || 0) < q) ok = false;
      if (!ok) continue;
      for (const [k, q] of byLine) remaining[k] = (remaining[k] || 0) - q;
      picked.set(e.o.id, new Map(byItem.map((i) => [i.itemId, i.eff])));
      full.add(e.o.id);
    }

    for (const e of sorted) {
      if (full.has(e.o.id)) continue;
      const { byItem } = needOf(e);
      const m = new Map<string, number>();
      for (const i of byItem) {
        const have = Math.min(remaining[i.key] || 0, i.eff);
        remaining[i.key] = (remaining[i.key] || 0) - have;
        m.set(i.itemId, have);
      }
      picked.set(e.o.id, m);
    }

    return { picked, full };
  }, [allEntries, separated]);

  /** Somente os pedidos realmente tocados pela seleção atual. */
  const selectedEntries = useMemo(() => {
    return allEntries.filter((e) => {
      const picked = allocation.picked.get(e.o.id);
      return picked ? [...picked.values()].some((qty) => qty > 0) : false;
    });
  }, [allEntries, allocation]);

  const selectedShipmentCount = useMemo(
    () =>
      new Set(
        selectedEntries.map((e) => e.o.expedition_group_id || e.o.id),
      ).size,
    [selectedEntries],
  );

  const toggleLine = (l: PickLine, checked: boolean) => {
    if (!checked) {
      setSeparated((p) => ({ ...p, [l.key]: 0 }));
      return;
    }
    if (l.quantity > 1) {
      setQtyInput(String(l.quantity));
      setQtyDialog(l);
      return;
    }
    setSeparated((p) => ({ ...p, [l.key]: l.quantity }));
  };

  const confirmQty = () => {
    if (!qtyDialog) return;
    const q = Math.max(0, Math.min(qtyDialog.quantity, Number(qtyInput) || 0));
    setSeparated((p) => ({ ...p, [qtyDialog.key]: q }));
    setQtyDialog(null);
  };

  /** Move somente as quantidades selecionadas para a etapa escolhida. */
  const persistPicked = async (entries: PickEntry[], target: "conferencia" | "aguardando") => {
    const updates: { id: string; picked: number; conference: number; waiting: number }[] = [];
    for (const e of entries) {
      const m = allocation.picked.get(e.o.id);
      if (!m) continue;
      for (const it of e.o.items) {
        const add = m.get(it.id) || 0;
        if (add <= 0) continue;
        const conference = (Number(it.expedition_conference_qty) || 0) + (target === "conferencia" ? add : 0);
        const waiting = (Number(it.expedition_waiting_qty) || 0) + (target === "aguardando" ? add : 0);
        updates.push({ id: it.id, picked: conference + waiting, conference, waiting });
      }
    }
    for (let i = 0; i < updates.length; i += 20) {
      throwIfAnyError(await Promise.all(
        updates.slice(i, i + 20).map((u) =>
          supabase.from("pos_sale_items").update({
            expedition_picked_qty: u.picked,
            expedition_conference_qty: u.conference,
            expedition_waiting_qty: u.waiting,
          } as any).eq("id", u.id),
        ),
      ));
    }
  };

  const moveEntries = async (entries: PickEntry[], to: "conferencia" | "aguardando", label: string) => {
    if (!entries.length) return;
    if (guard && !(await guard(entries.map((e) => e.o.id), to === "conferencia" ? "avançar a seleção para a Conferência" : "mandar a seleção para Aguardando"))) return;
    setAdvancing(true);
    try {
      await persistPicked(entries, to);
      const ids = entries.map((e) => e.o.id);
      const { error } = await supabase.from("pos_sales").update({
        expedition_stage: to === "conferencia" ? "conferencia" : "aguardando",
      } as any).in("id", ids);
      if (error) throw error;
      await syncWaitingProductsFlag(ids);
      toast.success(`${Object.values(separated).reduce((s, n) => s + (n || 0), 0)} produto(s) ${label}`);
      setSeparated({});
      onRefresh();
    } catch (e: any) {
      toast.error(e.message || "Erro ao mover pedidos");
    } finally {
      setAdvancing(false);
    }
  };

  const advanceSelected = async () => {
    if (!selectedEntries.length) return;
    await moveEntries(selectedEntries, "conferencia", "movido(s) para Conferência");
  };
  const sendWaiting = () => moveEntries(selectedEntries, "aguardando", "movido(s) para Aguardando");

  /**
   * Manda para AGUARDANDO apenas parte das unidades de UM produto.
   * Ex.: 3 pares do mesmo modelo, mando 2 pra Aguardando e 1 continua na Separação.
   * As unidades são distribuídas entre os pedidos deste produto (mais prioritários/antigos primeiro).
   */
  const sendLineToWaiting = async (line: PickLine, qty: number) => {
    let left = Math.max(0, Math.min(qty, line.quantity));
    if (!left) return;
    if (guard && !(await guard(line.orders.map((o) => o.id), "mandar este produto para Aguardando"))) return;
    setAdvancing(true);
    try {
      const orderIds = new Set(line.orders.map((o) => o.id));
      const entries = allEntries
        .filter((e) => !e.waiting && orderIds.has(e.o.id))
        .sort((a, b) => {
          const r = expeditionPriorityRank(a.o) - expeditionPriorityRank(b.o);
          return r !== 0 ? r : +new Date(a.o.created_at) - +new Date(b.o.created_at);
        });

      const itemUpdates: { id: string; waiting: number; picked: number }[] = [];
      const saleAdds = new Map<string, number>();

      for (const e of entries) {
        if (left <= 0) break;
        for (const it of e.o.items) {
          if (left <= 0) break;
          if (`${prefixOf(e.o)}|${lineKey(it)}` !== line.key) continue;
          const add = Math.min(left, Number(it.quantity) || 0);
          if (add <= 0) continue;
          left -= add;
          const waiting = (Number(it.expedition_waiting_qty) || 0) + add;
          itemUpdates.push({
            id: it.id,
            waiting,
            picked: (Number(it.expedition_conference_qty) || 0) + waiting,
          });
          saleAdds.set(e.o.id, (saleAdds.get(e.o.id) || 0) + add);
        }
      }

      for (let i = 0; i < itemUpdates.length; i += 20) {
        throwIfAnyError(await Promise.all(
          itemUpdates.slice(i, i + 20).map((u) =>
            supabase
              .from("pos_sale_items")
              .update({ expedition_waiting_qty: u.waiting, expedition_picked_qty: u.picked } as any)
              .eq("id", u.id),
          ),
        ));
      }

      // O pedido só muda de etapa quando NÃO sobra mais nada dele na Separação.
      for (const [saleId, added] of saleAdds) {
        const order = allEntries.find((e) => e.o.id === saleId)?.o;
        const restante =
          (order?.items.reduce((s, it) => s + (Number(it.quantity) || 0), 0) || 0) - added;
        await supabase
          .from("pos_sales")
          .update({
            expedition_stage: restante > 0 ? "separacao" : "aguardando",
          } as any)
          .eq("id", saleId);
        await syncWaitingProductsFlag([saleId]);
      }

      toast.success(`${qty - left} par(es) movido(s) para Aguardando`);
      setWaitDialog(null);
      onRefresh();
    } catch (e: any) {
      toast.error(e.message || "Erro ao mover para Aguardando");
    } finally {
      setAdvancing(false);
    }
  };

  const print = () => {
    const rows = lines
      .map(
        (l, i) => `<tr>
        <td style="text-align:center">${i + 1}</td>
        <td><strong>${l.product_name}</strong><br/><span style="font-size:11px;color:#555">${[l.variant_name, l.size && `Tam ${l.size}`, l.sku]
          .filter(Boolean)
          .join(" • ")}</span><br/><span style="font-size:11px;color:#333">${l.orders
            .map((ord) => `${ord.channel} • ${ord.customer}${ord.qty > 1 ? ` ×${ord.qty}` : ""}${ord.waiting ? " (aguardando)" : ""}`)
            .join("  |  ")}</span></td>
        <td style="font-size:11px">${(stock[(l.barcode || "").trim()] || stock[(l.sku || "").trim()] || [])
          .map((s) => `${s.store}: ${s.stock}`)
          .join(" | ") || "—"}</td>
        <td style="text-align:center;font-size:18px;font-weight:bold">${l.quantity}</td>
        <td style="text-align:center">☐</td>
      </tr>`,
      )
      .join("");
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<html><head><title>Lista de separação</title><style>
      @page{margin:12mm}
      body{font-family:Arial,Helvetica,sans-serif;padding:16px}
      h1{font-size:20px;margin:0 0 4px}
      table{width:100%;border-collapse:collapse;margin-top:12px}
      th{background:#1a1a1a;color:#f5c518;padding:8px;text-align:left;font-size:11px;text-transform:uppercase}
      td{padding:8px;border-bottom:1px solid #ddd;font-size:13px}
    </style></head><body>
      <h1>📦 LISTA DE SEPARAÇÃO</h1>
      <div style="font-size:12px;color:#555">${new Date().toLocaleString("pt-BR")} • ${lines.length} produto(s) • ${lines.reduce(
        (s, l) => s + l.quantity,
        0,
      )} peça(s)</div>
      <table><thead><tr><th style="width:32px">#</th><th>Produto</th><th>Estoque por loja</th><th style="width:60px">Qtd</th><th style="width:40px">✓</th></tr></thead>
      <tbody>${rows}</tbody></table>
    </body></html>`);
    w.document.close();
    w.print();
  };

  const totalPieces = lines.reduce((s, l) => s + l.quantity, 0);
  const totalSeparated = Object.values(separated).reduce((s, n) => s + (n || 0), 0);

  if (!lines.length) {
    return (
      <div className="text-center py-20">
        <Package className="h-16 w-16 mx-auto text-pos-muted-text/40" />
        <p className="mt-3 text-xl font-bold text-pos-muted-text">Nenhum produto para separar</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <ExpGeneralPickingScan orders={orders} exchangeLocks={exchangeLocks} guard={guard} onRefresh={() => { setSeparated({}); onRefresh(); }} />
      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-lg font-black text-pos-text">
          {lines.length} produto(s) • {totalPieces} peça(s)
        </span>
        <Badge className="bg-exp-pick text-white font-bold">{totalSeparated} separada(s)</Badge>
        <Button
          onClick={() => setArrivalsOpen(true)}
          className="ml-auto h-14 px-6 text-lg font-black bg-exp-prep hover:bg-exp-prep/90 text-white"
        >
          <CalendarDays className="h-6 w-6 mr-2" /> DATA DE CHEGADA
        </Button>
        <Button variant="outline" onClick={() => setGradeOpen(true)} className="font-bold">
          <LayoutGrid className="h-4 w-4 mr-1" /> Grades · Reposição
        </Button>
        <Button variant="outline" onClick={print} className="font-bold">
          <Printer className="h-4 w-4 mr-1" /> Imprimir lista
        </Button>
        <Button
          variant="outline"
          className="font-black border-2 border-amber-500 text-amber-600"
          disabled={!selectedEntries.length || advancing}
          onClick={sendWaiting}
          title="Guarda o que já foi separado e deixa o pedido esperando o restante dos produtos"
        >
          <PauseCircle className="h-4 w-4 mr-1" />
          MOVER SELEÇÃO PARA AGUARDANDO
        </Button>
        <Button
          className="bg-exp-pick hover:bg-exp-pick/90 text-white font-black"
          disabled={!selectedEntries.length || advancing}
          onClick={advanceSelected}
        >
          {advancing ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <ChevronRight className="h-4 w-4 mr-1" />}
          AVANÇAR {selectedShipmentCount} ENVIO(S) PARA CONFERÊNCIA
        </Button>
      </div>

      {sections.filter((sec) => sec.lines.length > 0).map((sec) => (
        <div key={sec.id} className="space-y-3">
          <div
            className={`rounded-lg px-3 py-2 text-lg font-black ${
              sec.id === "p" ? "bg-destructive/15 text-destructive" : "bg-muted text-pos-muted-text"
            }`}
          >
            {sec.id === "p" ? "🚨 " : ""}
            {sec.title} · {sec.lines.length} produto(s) · {sec.lines.reduce((s, l) => s + l.quantity, 0)} peça(s)
          </div>
          {sec.lines.map((l) => {
        const done = separated[l.key] || 0;
        const bc = (l.barcode || "").trim();
        const sk = (l.sku || "").trim();
        const locs = stock[bc] || stock[sk] || [];
        const res = resolved[bc] || resolved[sk] || null;
        const displayName = res?.name || l.product_name;
        const displayVariant = res?.variant || l.variant_name;
        const displaySize = res?.size || l.size;
        const displaySku = res?.sku || l.sku;
        return (
          <div
            key={l.key}
            className={`rounded-xl bg-pos-card border-2 p-4 ${done >= l.quantity ? "border-exp-done" : "border-exp-pick/40"}`}
          >
            <div className="flex items-start gap-3">
              <Checkbox
                className="mt-1 h-6 w-6"
                checked={done > 0}
                onCheckedChange={(v) => toggleLine(l, !!v)}
              />
              {photos.enabled && <ItemPhotoThumb photo={photos.get(itemPhotoKey(l))} size={48} alt={displayName || ""} />}
              <div className="min-w-0 flex-1">
                <p className="text-xl font-black text-pos-text">{displayName}</p>
                {res && res.name !== l.product_name && (
                  <p className="text-xs font-semibold text-pos-muted-text/70">Venda: {l.product_name}</p>
                )}
                <p className="text-base font-semibold text-pos-muted-text">
                  {[displayVariant, displaySize && `Tam ${displaySize}`, displaySku, l.barcode].filter(Boolean).join(" • ")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {locs.length ? (
                    locs.map((s, i) => (
                      <Badge
                        key={`${s.store}-${i}`}
                        variant="outline"
                        className={`text-sm font-bold ${s.stock > 0 ? "border-exp-done text-exp-done" : "border-destructive text-destructive"}`}
                      >
                        <Store className="h-3 w-3 mr-1" /> {s.store}: {s.stock}
                      </Badge>
                    ))
                  ) : (
                    <Badge variant="outline" className="text-sm font-bold text-pos-muted-text">
                      Sem estoque localizado
                    </Badge>
                  )}
                </div>
                {/* Clientes que compraram este item (canal + nome + quantidade) */}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {l.orders.map((ord, i) => (
                    <Badge
                      key={`${ord.id}-${i}`}
                      variant="outline"
                      className={`text-sm font-semibold ${
                        ord.waiting
                          ? "border-amber-500 text-amber-600"
                          : "border-pos-muted-text/40 text-pos-text"
                      }`}
                    >
                      {ord.channel} • {ord.customer}
                      {ord.qty > 1 ? ` ×${ord.qty}` : ""}
                      {ord.waiting ? " · aguardando" : ""}
                    </Badge>
                  ))}
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <p className="text-sm font-semibold text-pos-muted-text">{l.orders.length} pedido(s)</p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 font-bold"
                    disabled={!locs.length}
                    onClick={() => setAdjustLine(l)}
                  >
                    <Pencil className="h-3 w-3 mr-1" /> Ajustar estoque
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 font-bold border-exp-prep text-exp-prep"
                    onClick={() =>
                      setPurchaseTarget({
                        product_name: displayName,
                        variant_name: displayVariant,
                        size: displaySize,
                        sku: displaySku,
                        barcode: l.barcode,
                        suggestedQty: Math.max(1, l.quantity),
                      })
                    }
                  >
                    <ShoppingCart className="h-3 w-3 mr-1" /> Solicitar compra
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 font-black border-2 border-amber-500 text-amber-600"
                    disabled={advancing}
                    onClick={() => {
                      setWaitInput(String(l.quantity));
                      setWaitDialog(l);
                    }}
                    title="Mandar só alguns pares deste produto para a etapa Aguardando"
                  >
                    <PauseCircle className="h-3 w-3 mr-1" /> Aguardando
                    {l.quantity > 1 ? " (parcial)" : ""}
                  </Button>
                </div>



              </div>
              <div className="text-right shrink-0">
                <p className="text-3xl font-black text-pos-text">{l.quantity}</p>
                <p className="text-sm font-bold text-pos-muted-text">a separar</p>
                {done > 0 && (
                  <button
                    className="mt-1 text-sm font-bold text-exp-pick underline"
                    onClick={() => {
                      setQtyInput(String(done));
                      setQtyDialog(l);
                    }}
                  >
                    {done} separada(s)
                  </button>
                )}
              </div>
            </div>
          </div>
        );
          })}
        </div>
      ))}

      <Dialog open={!!qtyDialog} onOpenChange={(v) => !v && setQtyDialog(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-black">Quantidade separada</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-base font-semibold text-pos-muted-text">
              {qtyDialog?.product_name} — necessário {qtyDialog?.quantity}
            </p>
            <div>
              <Label>Quantas unidades você separou?</Label>
              <Input
                type="number"
                min={0}
                max={qtyDialog?.quantity}
                value={qtyInput}
                autoFocus
                onChange={(e) => setQtyInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && confirmQty()}
                className="h-12 text-lg font-bold"
              />
            </div>
            <Button className="w-full h-12 font-black bg-exp-pick text-white" onClick={confirmQty}>
              CONFIRMAR
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!waitDialog} onOpenChange={(v) => !v && setWaitDialog(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-black">Mandar para Aguardando</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-base font-semibold text-pos-muted-text">
              {waitDialog?.product_name} — {waitDialog?.quantity} par(es) na Separação
            </p>
            <div>
              <Label>Quantos pares vão para Aguardando?</Label>
              <Input
                type="number"
                min={1}
                max={waitDialog?.quantity}
                value={waitInput}
                autoFocus
                onChange={(e) => setWaitInput(e.target.value)}
                onKeyDown={(e) =>
                  e.key === "Enter" &&
                  waitDialog &&
                  sendLineToWaiting(waitDialog, Number(waitInput) || 0)
                }
                className="h-12 text-lg font-bold"
              />
              <p className="mt-1 text-sm font-semibold text-pos-muted-text">
                O restante continua na Separação.
              </p>
            </div>
            <Button
              className="w-full h-12 font-black bg-amber-500 hover:bg-amber-500/90 text-white"
              disabled={advancing}
              onClick={() => waitDialog && sendLineToWaiting(waitDialog, Number(waitInput) || 0)}
            >
              {advancing ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              CONFIRMAR
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ExpStockAdjustDialog
        open={!!adjustLine}
        onOpenChange={(v) => !v && setAdjustLine(null)}
        title={[adjustLine?.product_name, adjustLine?.variant_name, adjustLine?.size && `Tam ${adjustLine?.size}`]
          .filter(Boolean)
          .join(" • ")}
        rows={
          (adjustLine &&
            ((adjustLine.barcode && stock[adjustLine.barcode]) || (adjustLine.sku && stock[adjustLine.sku]) || [])) ||
          []
        }
        onDone={loadStock}
      />

      <ExpPurchaseRequestDialog
        open={!!purchaseTarget}
        onOpenChange={(v) => !v && setPurchaseTarget(null)}
        storeId={storeId || ""}
        target={purchaseTarget}
      />

      <ExpArrivalsDialog open={arrivalsOpen} onOpenChange={setArrivalsOpen} />

      <Dialog open={gradeOpen} onOpenChange={setGradeOpen}>
        <DialogContent className="max-w-6xl h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-xl font-black">
              Relatório de grades · Reposição
            </DialogTitle>
          </DialogHeader>
          <ExpGradeReport saleIds={allEntries.map((e) => e.o.id)} className="flex-1" />
        </DialogContent>
      </Dialog>
    </div>

  );
}

export default ExpPickingList;
