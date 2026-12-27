import { useRef, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { reauthWithPassword, refundApi, type RefundListRow, type RefundPreview } from "@/lib/refunds";
import {ManualRefundDialog} from './ManualRefundDialog';
import {RefundWindowNotice} from './RefundWindowNotice';
import { useToast } from "@/hooks/use-toast";
import { RefundFiscalNotice } from "./RefundFiscalNotice";
import type { RefundFiscalCheck } from "@/lib/refunds";

/** Aprovar / Recusar (só admin). Os dois exigem a senha do sistema; recusar exige motivo. */
export function RefundDecisionButtons({ refundId, row, onDone, mobile = false }: { refundId: string; row?:RefundListRow; onDone?: () => void; mobile?: boolean }) {
  const { toast } = useToast();
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const mobileLock = useRef(false);
  const [decisionError, setDecisionError] = useState("");
  const [preview,setPreview]=useState<RefundPreview|null>(null);
  const [windowLoading,setWindowLoading]=useState(false);
  const [windowError,setWindowError]=useState('');
  const [fiscal, setFiscal] = useState<RefundFiscalCheck | null>(null);
  const [force, setForce] = useState(false);
  const [justification, setJustification] = useState("");
  const startApprove=async()=>{
    if (mobile && (mobileLock.current || windowLoading)) return;
    setDecisionError("");
    setMode('approve');setPreview(null);setWindowError('');
    setFiscal(null); setForce(false); setJustification("");
    if (mobile) {
      if (!row) { setWindowError("Não foi possível identificar a venda. Atualize a lista."); return; }
      setWindowLoading(true);
      try {
        const [check, payment] = await Promise.all([
          refundApi.fiscalCheck(row.source, row.source_id, row.reason),
          refundApi.preview(row.source, row.source_id),
        ]);
        setFiscal(check); setPreview(payment);
        if (!payment.ok || !payment.payment || !payment.source) setWindowError(payment.error || "Não foi possível confirmar os dados do pagamento.");
      } catch (e) { setWindowError(e instanceof Error ? e.message : "Conferência indisponível."); }
      finally { setWindowLoading(false); }
      return;
    }
    if (row) {
      try { setFiscal(await refundApi.fiscalCheck(row.source, row.source_id, row.reason)); }
      catch (e) { setWindowError(e instanceof Error ? e.message : "Conferência indisponível."); return; }
    }
    if(row?.gateway!=='austpay')return;
    setWindowLoading(true);
    try{setPreview(await refundApi.preview(row.source,row.source_id));}catch(e){setWindowError(e instanceof Error?e.message:'Consulta indisponível.');}finally{setWindowLoading(false);}
  };

  const close = () => { if (mobile && mobileLock.current) return; setMode(null); setPassword(""); setReason(""); setDecisionError(""); };

  const confirm = async () => {
    if (!mode) return;
    if (mobile && (mobileLock.current || !password || (mode === "approve" && (windowLoading || !!windowError || !preview?.payment || !fiscal || (!fiscal.allowed && !(force && justification.trim().length >= 3)) || preview.gateway_window_open === false)))) return;
    if (mode === "reject" && !reason.trim()) return;
    if (mobile) mobileLock.current = true;
    setDecisionError("");
    setBusy(true);
    try {
      await reauthWithPassword(password);
      const res = mode === "approve" ? await refundApi.approve(refundId, force, justification) : await refundApi.reject(refundId, reason.trim());
      toast({ title: res.message || (mode === "approve" ? "Estorno aprovado" : "Estorno recusado") });
      setMode(null); setPassword(""); setReason("");
      onDone?.();
    } catch (e: any) {
      if (mobile) setDecisionError(e?.message || "Não foi possível concluir o estorno. Atualize a lista antes de tentar novamente.");
      toast({ title: "Não foi feito", description: e?.message, variant: "destructive" });
      onDone?.();
    } finally { mobileLock.current = false; setBusy(false); }
  };

  if (row?.status === "falhou") return <ManualRefundDialog mobile={mobile} knownAdmin={mobile ? true : undefined} source={row.source} sourceId={row.source_id} gateway={row.gateway} maxAmount={row.amount} onDone={onDone} />;

  return (
    <>
      {mobile ? <div className="flex w-full gap-2">
        <Button className="h-12 flex-1" disabled={busy || windowLoading} onClick={() => void startApprove()}><Check className="mr-2 h-4 w-4" />Aprovar</Button>
        <Button variant="destructive" className="h-12 flex-1" disabled={busy || windowLoading} onClick={() => { setDecisionError(""); setMode("reject"); }}><X className="mr-2 h-4 w-4" />Recusar</Button>
      </div> : <div className="flex gap-1.5">
        <button onClick={() => void startApprove()} className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-bold text-primary-foreground hover:bg-primary/90">
          <Check className="h-3 w-3" /> Aprovar
        </button>
        <button onClick={() => setMode("reject")} className="inline-flex items-center gap-1 rounded-md bg-destructive px-2.5 py-1.5 text-xs font-bold text-destructive-foreground hover:bg-destructive/90">
          <X className="h-3 w-3" /> Recusar
        </button>
      </div>}
      {row && <ManualRefundDialog mobile={mobile} knownAdmin={mobile ? true : undefined} source={row.source} sourceId={row.source_id} gateway={row.gateway} maxAmount={row.amount} onDone={onDone}/>}
      <Dialog open={!!mode} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className={mobile ? "mobile-refund-dialog max-w-md max-h-[85dvh] overflow-y-auto" : "max-w-sm"}>
          <DialogHeader><DialogTitle>{mode === "approve" ? "Aprovar estorno" : "Recusar estorno"}</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            {mobile && row && <div className="space-y-1 border-l-4 border-primary pl-3 break-words">
              <p className="text-xl font-bold">{Number(row.amount).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</p>
              <p>Cliente: <b>{preview?.source?.customerName || row.customer_name || "Cliente"}</b></p>
              <p>Pedido/venda: <b>{row.source_label}</b></p>
              <p>Gateway: <b>{preview?.gateway || row.gateway}</b></p>
              {preview?.payment && <p>Pagamento: <b>{preview.payment.method === "pix" || preview.payment.type === "bank_transfer" ? "Pix" : `${preview.payment.type === "debit_card" ? "Débito" : "Cartão"} ${preview.payment.method || ""}${preview.payment.cardLast4 ? ` •••• ${preview.payment.cardLast4}` : ""}${preview.payment.installments ? ` · ${preview.payment.installments}x` : ""}`}</b></p>}
              {row.mp_account_name && <p>Conta: {row.mp_account_name}</p>}
            </div>}
            {mobile && decisionError && <p role="alert" className="break-words text-destructive">{decisionError}</p>}
            {mode==='approve' && <><RefundWindowNotice closesAt={preview?.gateway_window_closes_at} open={preview?.gateway_window_open} note={preview?.gateway_window_note}/>{windowLoading&&<p>{mobile ? "Conferindo pagamento e devolução…" : "Conferindo janela da AustPay…"}</p>}{windowError&&<p className="text-destructive">{windowError}</p>}{row && preview?.gateway_window_open===false && <ManualRefundDialog mobile={mobile} knownAdmin={mobile ? true : undefined} source={row.source} sourceId={row.source_id} gateway={row.gateway} maxAmount={row.amount} onDone={()=>{close();onDone?.();}}/>}</>}
            {mode === "reject" && (
              <div>
                <label className="text-xs text-muted-foreground">Motivo da recusa (obrigatório)</label>
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} />
              </div>
            )}
            {mode === "approve" && <p className="text-muted-foreground">Ao aprovar, o estorno é enviado à operadora na hora, se estiver dentro da janela.</p>}
            {mode === "approve" && <RefundFiscalNotice check={fiscal} isAdmin force={force} justification={justification} onForce={setForce} onJustification={setJustification} onRegistered={() => { if (row) void refundApi.fiscalCheck(row.source, row.source_id, row.reason).then(setFiscal); }} />}
            <div>
              <label className="text-xs text-muted-foreground">Confirme sua senha do sistema</label>
              <Input aria-label="Confirme sua senha do sistema" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </div>
            <div className="flex justify-end gap-2">
              {mobile ? <>
                <Button variant="outline" className="h-12 flex-1" disabled={busy} onClick={close}>Cancelar</Button>
                <Button variant={mode === "approve" ? "default" : "destructive"} className="h-12 flex-1" onClick={() => void confirm()} disabled={busy || !password || (mode === "reject" && !reason.trim()) || (mode === "approve" && (windowLoading || !!windowError || !preview?.payment || !fiscal || preview.gateway_window_open === false || (!fiscal.allowed && !(force && justification.trim().length >= 3))))}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === "approve" ? "Confirmar estorno" : "Confirmar recusa"}
                </Button>
              </> : <><button onClick={close} className="rounded-md border border-border px-3 py-2 hover:bg-muted">Cancelar</button>
              <button
                onClick={() => void confirm()}
                disabled={busy || !password || (mode === "reject" && !reason.trim()) || (mode==='approve' && (windowLoading || !!windowError || preview?.gateway_window_open===false || (!!fiscal && !fiscal.allowed && !(force && justification.trim().length >= 3))))}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-2 font-bold disabled:opacity-50 ${mode === "approve" ? "bg-primary text-primary-foreground" : "bg-destructive text-destructive-foreground"}`}
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Confirmar
              </button></>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
