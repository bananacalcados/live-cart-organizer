import { useCallback, useEffect, useMemo, useState } from "react";
import { History, ListOrdered, Loader2, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useTeamIdentity } from "@/hooks/chat/useTeamIdentity";
import { SHEETS, type A4Layout, type SheetId, type SheetSpec } from "@/lib/labels/a4Sheet";
import { printLabelList } from "@/lib/labels/labelHtml";
import { STOCK_LABEL_STORES } from "@/lib/labels/stockLabelApi";
import {
  allocateQueue, expandQueue, loadJobLabels, loadQueue, loadQueueJobs, markQueuePrinted, planQueuePrint,
  queueFill, removeQueueItem, type QueueItem, type QueueJob,
} from "@/lib/labels/printQueue";

function layoutFor(sheet: SheetSpec): A4Layout {
  try { const raw = localStorage.getItem(sheet.layoutKey); if (raw) return { ...sheet.defaultLayout, ...JSON.parse(raw) }; } catch { /* ignore */ }
  return sheet.defaultLayout;
}
const dt = (v: string) => new Date(v).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Indicador + fila de impressão por loja e formato. Sem loja/formato nas props, mostra os seletores. */
export function LabelPrintQueue({ storeId: fixedStore, format: fixedFormat, refreshKey = 0 }: { storeId?: string; format?: SheetId; refreshKey?: number }) {
  const { senderName } = useTeamIdentity();
  const [ownStore, setOwnStore] = useState(STOCK_LABEL_STORES[0].id);
  const [ownFormat, setOwnFormat] = useState<SheetId>("letter30");
  const storeId = fixedStore ?? ownStore;
  const format = fixedFormat ?? ownFormat;
  const sheet = SHEETS[format];
  const [items, setItems] = useState<QueueItem[]>([]);
  const [nextPos, setNextPos] = useState(1);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [jobs, setJobs] = useState<QueueJob[]>([]);
  const [startPos, setStartPos] = useState(1);
  const [onlyFull, setOnlyFull] = useState(false);
  const [showPrice, setShowPrice] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{ allocations: { id: string; qty: number }[]; start: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reprint, setReprint] = useState<{ job: QueueJob; pos: number } | null>(null);

  const reload = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    try {
      const r = await loadQueue(storeId, format);
      setItems(r.items); setNextPos(r.nextPos);
    } catch (e: any) { toast.error("Erro ao ler a fila: " + e.message); }
    finally { setLoading(false); }
  }, [storeId, format]);
  useEffect(() => { void reload(); }, [reload, refreshKey]);

  const pending = items.reduce((a, i) => a + i.qty, 0);
  const products = new Set(items.map((i) => i.variant_id || i.variant_code)).size;
  const fill = queueFill(pending, nextPos, sheet.perSheet);
  const plan = useMemo(() => planQueuePrint(pending, startPos, sheet.perSheet, onlyFull), [pending, startPos, sheet.perSheet, onlyFull]);

  function openPrint() { setStartPos(nextPos); setOnlyFull(false); setPrintOpen(true); }

  function doPrint() {
    if (!plan.count) { toast.error(onlyFull ? "Ainda não fecha uma folha completa." : "Fila vazia."); return; }
    const allocations = allocateQueue(items, plan.count);
    const ok = printLabelList(expandQueue(items, allocations), { title: "Fila de etiquetas", startPos, layout: layoutFor(sheet), sheet, showPrice });
    if (ok) setPendingConfirm({ allocations, start: startPos });
  }

  async function confirmPrinted(yes: boolean) {
    if (!pendingConfirm) return;
    if (!yes) { setPendingConfirm(null); toast.info("Nada foi marcado. A fila continua igual."); return; }
    setBusy(true);
    try {
      const r = await markQueuePrinted(storeId, format, pendingConfirm.start, pendingConfirm.allocations, senderName || undefined);
      toast.success(`${r.total} etiqueta(s) marcadas como impressas. Próxima folha começa na posição ${r.next_pos}.`);
      setPendingConfirm(null); setPrintOpen(false);
      await reload();
    } catch (e: any) { toast.error(e.message); await reload(); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    try { await removeQueueItem(id); setItems((c) => c.filter((i) => i.id !== id)); }
    catch (e: any) { toast.error(e.message); }
  }

  async function openHistory() {
    setHistOpen(true);
    try { setJobs(await loadQueueJobs(storeId, format)); } catch (e: any) { toast.error(e.message); }
  }

  async function doReprint() {
    if (!reprint) return;
    try {
      const labels = await loadJobLabels(reprint.job.id);
      printLabelList(labels, { title: "Reimpressão da fila", startPos: reprint.pos, layout: layoutFor(sheet), sheet, showPrice });
      setReprint(null);
    } catch (e: any) { toast.error(e.message); }
  }

  return (
    <div className={`rounded-md border-2 p-3 ${fill.complete ? "border-primary bg-primary/10" : "border-foreground/20"}`}>
      <div className="flex flex-wrap items-center gap-2">
        {!fixedStore && (
          <Select value={ownStore} onValueChange={setOwnStore}>
            <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>{STOCK_LABEL_STORES.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {!fixedFormat && (
          <Select value={ownFormat} onValueChange={(v) => setOwnFormat(v as SheetId)}>
            <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="letter30">Carta – 30</SelectItem>
              <SelectItem value="a4">A4 – 27</SelectItem>
            </SelectContent>
          </Select>
        )}
        <span className="text-base font-semibold text-foreground">
          {loading ? <Loader2 className="inline h-4 w-4 animate-spin" /> : <>Fila: {fill.inSheet} de {sheet.perSheet} etiquetas · {products} produto(s)</>}
          {pending > 0 && <span className="ml-1 text-sm font-normal text-muted-foreground">({pending} na fila, começando na posição {nextPos})</span>}
        </span>
        {fill.complete && <span className="rounded bg-primary px-2 py-0.5 text-sm font-bold text-primary-foreground">Folha completa — pode imprimir</span>}
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setView(true)}><ListOrdered className="mr-1 h-4 w-4" />Ver fila</Button>
          <Button size="sm" variant="outline" onClick={() => void openHistory()}><History className="mr-1 h-4 w-4" />Impressões</Button>
          <Button size="sm" onClick={openPrint} disabled={!pending}><Printer className="mr-1 h-4 w-4" />Imprimir fila</Button>
        </div>
      </div>

      <Dialog open={view} onOpenChange={setView}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Fila de impressão</DialogTitle></DialogHeader>
          {!items.length ? <p className="py-8 text-center text-muted-foreground">Fila vazia.</p> : (
            <ul className="space-y-2">
              {items.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2 rounded border p-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{i.product_name}</div>
                    <div className="text-sm text-muted-foreground"><span className="font-mono">{i.variant_code}</span> · {i.variant_label || "—"} · por {i.created_by_name || "—"}</div>
                  </div>
                  <span className="font-bold">{i.qty}</span>
                  <Button size="icon" variant="ghost" aria-label="Remover da fila" onClick={() => void remove(i.id)}><Trash2 className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={printOpen} onOpenChange={(v) => { if (!busy) { setPrintOpen(v); if (!v) setPendingConfirm(null); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{pendingConfirm ? "Imprimiu certo?" : "Imprimir fila"}</DialogTitle>
            <DialogDescription>{pending} etiqueta(s) na fila · folha {sheet.id === "a4" ? "A4" : "Carta"}</DialogDescription>
          </DialogHeader>
          {pendingConfirm ? (
            <p className="text-base">Se as etiquetas saíram certas, confirme para tirar da fila. Se não, nada é marcado e você pode imprimir de novo.</p>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>Começar na posição</Label>
                <Input type="number" min={1} max={sheet.perSheet} value={startPos}
                  onChange={(e) => setStartPos(Math.min(sheet.perSheet, Math.max(1, parseInt(e.target.value) || 1)))} />
              </div>
              <Select value={onlyFull ? "full" : "all"} onValueChange={(v) => setOnlyFull(v === "full")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Tudo (última folha parcial)</SelectItem>
                  <SelectItem value="full">Só folhas completas</SelectItem>
                </SelectContent>
              </Select>
              <label className="flex items-center gap-2"><Checkbox checked={showPrice} onCheckedChange={(v) => setShowPrice(!!v)} /> Mostrar preço</label>
              <p className="text-sm">Vai imprimir <b>{plan.count}</b> etiqueta(s) em <b>{plan.sheets}</b> folha(s){plan.remaining ? `; ${plan.remaining} ficam na fila` : ""}. Próxima começa na posição {plan.nextPos}.</p>
            </div>
          )}
          <DialogFooter className="gap-2">
            {pendingConfirm ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => void confirmPrinted(false)}>Não</Button>
                <Button disabled={busy} onClick={() => void confirmPrinted(true)}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Sim</Button>
              </>
            ) : <Button onClick={doPrint} disabled={!plan.count}><Printer className="mr-1 h-4 w-4" />Imprimir</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={histOpen} onOpenChange={(v) => { setHistOpen(v); if (!v) setReprint(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Impressões da fila</DialogTitle></DialogHeader>
          {!jobs.length ? <p className="py-8 text-center text-muted-foreground">Nenhuma impressão ainda.</p> : (
            <ul className="space-y-2">
              {jobs.map((j) => (
                <li key={j.id} className="flex items-center justify-between gap-2 rounded border p-2 text-sm">
                  <span>{dt(j.created_at)} · {j.total_labels} etiqueta(s) · posições {j.start_pos}→{j.end_pos} · {j.created_by_name || "—"}</span>
                  {reprint?.job.id === j.id ? (
                    <span className="flex items-center gap-1">
                      <Input className="h-8 w-16" type="number" min={1} max={sheet.perSheet} value={reprint.pos} aria-label="Começar na posição"
                        onChange={(e) => setReprint({ job: j, pos: Math.min(sheet.perSheet, Math.max(1, parseInt(e.target.value) || 1)) })} />
                      <Button size="sm" onClick={() => void doReprint()}>OK</Button>
                    </span>
                  ) : <Button size="sm" variant="outline" onClick={() => setReprint({ job: j, pos: 1 })}>Reimprimir</Button>}
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
