import { useItemPhotos } from "@/hooks/useItemPhotos";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, LayoutGrid, PackageCheck, AlertTriangle, RefreshCw } from "lucide-react";
import { ExpGradeReport } from "./ExpGradeReport";
import { ExpItem, ExpOrder, fetchExpeditionOrders, orderChannelLabel } from "./expeditionTypes";
import { expeditionWaitingRank } from "@/lib/expeditionPriority";

interface Props {
  storeId: string;
  onRefresh: () => void;
  /** Recarrega quando a lista da etapa muda. */
  reloadKey?: unknown;
  /** Pedidos que já tiveram um pacote enviado (envio parcial), para marcar na linha do pedido. */
  packagesBySale?: Record<string, unknown[]>;
  /** Pedido com aviso de atenção: confirma na tela antes de avançar (false = não continuar). */
  /** Confirmação do aviso de atenção: recebe os pedidos tocados e a lista do próprio painel (que não depende dos filtros da tela). */
  guard?: (list: ExpOrder[], action: string, all?: ExpOrder[]) => Promise<boolean>;
}

interface WaitDep {
  order: ExpOrder;
  item: ExpItem;
  missing: number;
}

interface WaitLine {
  key: string;
  product_name: string;
  variant_name: string | null;
  size: string | null;
  sku: string | null;
  barcode: string | null;
  total: number;
  deps: WaitDep[];
}

const STAGE_LABEL: Record<string, string> = {
  separacao: "Outro par na Separação",
  aguardando: "Aguardando",
  conferencia: "Conferência",
};

const lineKey = (it: ExpItem) =>
  [
    (it.product_name || "").trim().toLowerCase(),
    (it.variant_name || "").trim().toLowerCase(),
    (it.size || "").trim().toLowerCase(),
  ].join("|");

const missingOf = (it: ExpItem) =>
  Math.max(0, Number(it.quantity) || 0);

const pairsText = (n: number) => `${n} ${n === 1 ? "par" : "pares"}`;

/** "desde 23/12 16:40 (há 3 dias) · falta informada por Kewinny" — vazio para faltas antigas, sem registro. */
export function waitingSinceText(item: Pick<ExpItem, "expedition_waiting_since" | "expedition_waiting_by">, now = Date.now()): string | null {
  if (!item.expedition_waiting_since) return null;
  const at = new Date(item.expedition_waiting_since);
  if (Number.isNaN(at.getTime())) return null;
  const days = Math.floor((now - at.getTime()) / 86_400_000);
  const when = at.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  return `desde ${when}${days >= 1 ? ` (há ${days} ${days === 1 ? "dia" : "dias"})` : ""}${item.expedition_waiting_by ? ` · falta informada por ${item.expedition_waiting_by}` : ""}`;
}

/** Painel de faltas da etapa AGUARDANDO: produtos aguardados + pedidos que dependem deles. */
export function ExpWaitingPanel({ storeId, onRefresh, reloadKey, packagesBySale, guard }: Props) {
  const [orders, setOrders] = useState<ExpOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [gradeOpen, setGradeOpen] = useState(false);
  /** Janela "quantos pares chegaram?" do produto. */
  const [arrive, setArrive] = useState<{ line: WaitLine; qty: string } | null>(null);
  /** Chave da tentativa: repetir a mesma chegada depois de uma falha não move os pares duas vezes. */
  const attempt = useRef<{ key: string; id: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await fetchExpeditionOrders(storeId, "aguardando");
      setOrders(rows);
      if (rows.some((o) => o.load_gaps?.includes("items"))) toast.error("Os produtos de alguns pedidos não carregaram. Atualize para tentar de novo.");
    } catch (e: any) {
      toast.error(e?.message || "Erro ao carregar produtos aguardados");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  const lines = useMemo<WaitLine[]>(() => {
    const map = new Map<string, WaitLine>();
    for (const o of orders) {
      for (const item of o.items) {
        const missing = missingOf(item);
        if (missing <= 0) continue;
        const k = lineKey(item);
        const cur =
          map.get(k) ||
          ({
            key: k,
            product_name: item.product_name || "Produto",
            variant_name: item.variant_name,
            size: item.size,
            sku: item.sku,
            barcode: item.barcode,
            total: 0,
            deps: [],
          } as WaitLine);
        cur.total += missing;
        cur.sku = cur.sku || item.sku;
        cur.barcode = cur.barcode || item.barcode;
        cur.deps.push({ order: o, item, missing });
        map.set(k, cur);
      }
    }
    const rank = (l: WaitLine) => Math.min(...l.deps.map((d) => expeditionWaitingRank(d.order)));
    const oldest = (l: WaitLine) =>
      Math.min(...l.deps.map((d) => new Date(d.order.created_at).getTime()));
    return [...map.values()]
      .map((l) => ({
        ...l,
        deps: [...l.deps].sort(
          (a, b) =>
            expeditionWaitingRank(a.order) - expeditionWaitingRank(b.order) ||
            +new Date(a.order.created_at) - +new Date(b.order.created_at),
        ),
      }))
      .sort((a, b) => rank(a) - rank(b) || oldest(a) - oldest(b));
  }, [orders]);

  const saleIds = useMemo(() => [...new Set(orders.map((o) => o.id))], [orders]);
  const photos = useItemPhotos(lines.map((l) => itemPhotoKey(l)));

  /** Chegada do produto: o servidor entrega os pares aos pedidos na ordem da fila e os manda para a Conferência. */
  const markArrived = async (deps: WaitDep[], qty: number, label: string) => {
    if (guard && !(await guard([...new Map(deps.map((d) => [d.order.id, d.order])).values()], "marcar a chegada deste produto", orders))) return;
    const itemIds = deps.map((d) => d.item.id);
    const key = `${itemIds.join(",")}:${qty}`;
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setBusy(label);
    try {
      const { data, error } = await supabase.rpc("expedition_waiting_arrived" as any, { p_item_ids: itemIds, p_qty: qty, p_request_id: attempt.current.id });
      if (error) throw error;
      attempt.current = null;
      const result = data as unknown as { status: string; moved: number; remaining: number } | null;
      if (result?.status !== "ok") toast.error("Esse produto já foi movido por outra pessoa. A lista foi atualizada.");
      else toast.success(`${pairsText(Number(result.moved))} na Conferência — bipe a caixa lá.${Number(result.remaining) > 0 ? ` Ainda ${Number(result.remaining) === 1 ? "falta" : "faltam"} ${pairsText(Number(result.remaining))}.` : ""}`);
      setArrive(null);
      await load();
      onRefresh();
    } catch (e: any) {
      toast.error(e?.message || "Não foi possível confirmar a chegada. Tente de novo.");
    } finally {
      setBusy(null);
    }
  };

  const arriveQty = Math.floor(Number(arrive?.qty));
  const arriveValid = !!arrive && Number.isFinite(arriveQty) && arriveQty >= 1 && arriveQty <= arrive.line.total;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-lg font-black text-pos-text">
          {lines.length} produto(s) aguardado(s) · {lines.reduce((s, l) => s + l.total, 0)} peça(s)
        </span>
        <Button variant="outline" onClick={load} className="font-bold" disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <RefreshCw className="h-4 w-4 mr-1" />}
          Atualizar
        </Button>
        <Button
          variant="outline"
          onClick={() => setGradeOpen(true)}
          className="font-bold ml-auto"
          disabled={!saleIds.length}
        >
          <LayoutGrid className="h-4 w-4 mr-1" /> Grades · Reposição
        </Button>
      </div>

      <p className="text-sm font-semibold text-pos-muted-text">
        Aqui ficam os pares que faltaram na Separação. Quando o produto chegar, clique em CHEGOU: ele vai para a Conferência, onde a caixa é bipada.
      </p>

      {loading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
        </div>
      ) : lines.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-pos-border p-6 text-center text-lg font-bold text-pos-muted-text">
          Nenhum produto aguardando reposição.
        </div>
      ) : (
        lines.map((l) => (
          <div key={l.key} className="rounded-xl bg-pos-card border-2 border-amber-500/50 p-4">
            <div className="flex items-start gap-3 flex-wrap">
              {photos.enabled && <ItemPhotoThumb photo={photos.get(itemPhotoKey(l))} size={48} alt={l.product_name || ""} />}
              <div className="min-w-[12rem] flex-1">
                <p className="text-xl font-black text-pos-text">{l.product_name}</p>
                <p className="text-base font-semibold text-pos-muted-text">
                  {[l.variant_name, l.size && `Tam ${l.size}`, l.sku, l.barcode].filter(Boolean).join(" • ")}
                </p>
              </div>
              <Badge className="bg-amber-500 text-white text-base font-black">
                {l.total === 1 ? "FALTA 1 PAR" : `FALTAM ${l.total} PARES`}
              </Badge>
              <Button
                className="bg-exp-done hover:bg-exp-done/90 text-white font-black"
                disabled={busy === l.key}
                onClick={() => (l.total === 1 ? void markArrived(l.deps, 1, l.key) : setArrive({ line: l, qty: String(l.total) }))}
              >
                {busy === l.key ? (
                  <Loader2 className="h-5 w-5 animate-spin mr-1" />
                ) : (
                  <PackageCheck className="h-5 w-5 mr-1" />
                )}
                CHEGOU
              </Button>
            </div>

            <div className="mt-3 space-y-1.5">
              <p className="text-sm font-black uppercase text-pos-muted-text">
                Pedidos que dependem deste produto
              </p>
              {l.deps.map((d, i) => (
                <div
                  key={`${d.item.id}-${i}`}
                  className="flex items-center gap-2 flex-wrap text-base font-semibold text-pos-text border-b border-pos-border/50 last:border-0 py-1"
                >
                  <span className="font-black">{d.order.customer_name || "Sem nome"}</span>
                  <Badge variant="outline" className="text-xs font-bold">
                    {orderChannelLabel(d.order)}
                  </Badge>
                  <Badge
                    className={`text-xs font-black text-white ${
                      d.order.expedition_stage === "conferencia" ? "bg-exp-check" : "bg-amber-500"
                    }`}
                  >
                    {STAGE_LABEL[d.order.expedition_stage] || d.order.expedition_stage}
                  </Badge>
                  {!!packagesBySale?.[d.order.id]?.length && (
                    <Badge className="border border-amber-600 bg-amber-400 text-xs font-black text-amber-950">Envio parcial — 1º pacote já saiu</Badge>
                  )}
                  {expeditionWaitingRank(d.order) <= 3 && (
                    <Badge variant="outline" className="text-xs font-black border-orange-500 text-orange-600">
                      PRIORIDADE
                    </Badge>
                  )}
                  <span className="text-sm text-pos-muted-text">
                    {d.missing}x · pedido de {new Date(d.order.created_at).toLocaleDateString("pt-BR")}
                  </span>
                  {waitingSinceText(d.item) && (
                    <span className="text-sm font-bold text-amber-700 dark:text-amber-400">Aguardando {waitingSinceText(d.item)}</span>
                  )}
                  {d.order.expedition_stage === "conferencia" && (
                    <span className="flex items-center gap-1 text-sm font-black text-destructive">
                      <AlertTriangle className="h-4 w-4" /> NÃO CONCLUIR
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="ml-auto font-bold border-exp-done text-exp-done"
                    disabled={busy === `${l.key}-${i}`}
                    onClick={() => markArrived([d], d.missing, `${l.key}-${i}`)}
                  >
                    Chegou só para este pedido
                  </Button>
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      <Dialog open={!!arrive} onOpenChange={(open) => { if (!open && !busy) setArrive(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-black">Quantos pares chegaram?</DialogTitle>
            <DialogDescription>
              {[arrive?.line.product_name, arrive?.line.variant_name, arrive?.line.size && `Tam ${arrive.line.size}`].filter(Boolean).join(" · ")} — faltam {pairsText(arrive?.line.total || 0)} para {arrive?.line.deps.length} pedido(s).
            </DialogDescription>
          </DialogHeader>
          <Label htmlFor="waiting-arrived-qty" className="font-bold">Pares que chegaram</Label>
          <Input
            id="waiting-arrived-qty"
            type="number"
            inputMode="numeric"
            min={1}
            max={arrive?.line.total}
            value={arrive?.qty ?? ""}
            onChange={(e) => setArrive((cur) => (cur ? { ...cur, qty: e.target.value } : cur))}
          />
          <p className="text-sm text-pos-muted-text">
            Os pares vão primeiro para os pedidos do topo da lista (prioridade, depois o mais antigo) e seguem para a Conferência. O que não chegou continua aqui.
          </p>
          {!arriveValid && <p role="alert" className="text-sm font-bold text-destructive">Informe de 1 a {arrive?.line.total}.</p>}
          <Button
            className="bg-exp-done hover:bg-exp-done/90 text-white font-black"
            disabled={!arriveValid || !!busy}
            onClick={() => arrive && void markArrived(arrive.line.deps, arriveQty, arrive.line.key)}
          >
            {busy ? <Loader2 className="h-5 w-5 animate-spin mr-1" /> : <PackageCheck className="h-5 w-5 mr-1" />}
            Confirmar chegada
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog open={gradeOpen} onOpenChange={setGradeOpen}>
        <DialogContent className="max-w-6xl max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-2xl font-black">Grades · Reposição — Aguardando</DialogTitle>
          </DialogHeader>
          <ExpGradeReport saleIds={saleIds} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
