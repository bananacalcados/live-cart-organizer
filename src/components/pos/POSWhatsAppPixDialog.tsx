import { useState, useEffect, useRef } from "react";
import { QrCode, Loader2, Copy, Check, Send } from "lucide-react";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { posSendText, posSendMedia, posSendButtons, type PosSendProvider } from "@/lib/pos/posWhatsappSend";
import { toast } from "sonner";
import { parseChargebackBlock, chargebackBlockMessage } from "@/lib/chargebackBlock";
import { EmbeddedDialog, EmbeddedDialogContent } from "@/components/chat/EmbeddedDialog";
import {
  sendPixMessages,
  getPixIncludeQrPref,
  setPixIncludeQrPref,
  getPixCopyButtonPref,
  setPixCopyButtonPref,
  type PixSendChannel,
} from "@/lib/pix/sendPixMessages";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  phone: string;
  customerName?: string;
  /** Provider real da instância selecionada (meta | zapi | uazapi | wasender). */
  sendVia: PosSendProvider;
  selectedNumberId: string | null;
  embedded?: boolean;
}

export function POSWhatsAppPixDialog({
  open, onOpenChange, storeId, phone, customerName, sendVia, selectedNumberId, embedded = false,
}: Props) {
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [generating, setGenerating] = useState(false);
  const [pixCode, setPixCode] = useState("");
  const [pixQrBase64, setPixQrBase64] = useState("");
  const [pixPaymentId, setPixPaymentId] = useState<string | null>(null);
  const [saleId, setSaleId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [paid, setPaid] = useState(false);
  const [includeQr, setIncludeQr] = useState<boolean>(() => getPixIncludeQrPref());
  const [withCopyButton, setWithCopyButton] = useState<boolean>(() => getPixCopyButtonPref());
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Poll for payment
  useEffect(() => {
    if (!pixPaymentId || !saleId || paid) return;
    const check = async () => {
      try {
        const { data } = await supabase.functions.invoke("mercadopago-check-payment", {
          body: { paymentId: pixPaymentId, orderId: saleId },
        });
        if (data?.status === "approved") {
          setPaid(true);
          if (pollingRef.current) clearInterval(pollingRef.current);
          // Mark as paid with expedition_status so it shows in Shipments tab
          await supabase.from("pos_sales").update({ 
            status: "paid", 
            expedition_status: "pending" 
          } as any).eq("id", saleId);
          // Remove from awaiting payment
          await supabase.from("chat_awaiting_payment").delete().eq("phone", phone);
          // Deactivate followup
          await supabase.from("chat_payment_followups")
            .update({ is_active: false, completed_at: new Date().toISOString() } as any)
            .eq("phone", phone)
            .eq("is_active", true);
          toast.success("PIX confirmado! 🎉");
        }
      } catch {}
    };
    pollingRef.current = setInterval(check, 5000);
    check();
    return () => { if (pollingRef.current) clearInterval(pollingRef.current); };
  }, [pixPaymentId, saleId, paid]);

  useEffect(() => {
    if (!open && pollingRef.current) clearInterval(pollingRef.current);
  }, [open]);

  // Trava síncrona + chave por tentativa: dois cliques (ou um reenvio) não criam duas vendas.
  const generateLock = useRef(false);
  const creationKey = useRef<string>(crypto.randomUUID());
  // Cada abertura é uma tentativa nova (o diálogo fica montado enquanto fechado).
  useEffect(() => { if (open) creationKey.current = crypto.randomUUID(); }, [open]);
  const handleGenerate = async () => {
    if (generateLock.current) return;
    generateLock.current = true;
    try { await runGenerate(); } finally { generateLock.current = false; }
  };
  const runGenerate = async () => {
    const amountNum = parseFloat(amount);
    if (!amountNum || amountNum <= 0) { toast.error("Informe um valor válido"); return; }
    setGenerating(true);
    try {
      const { data: sale, error: saleErr } = await supabase.from("pos_sales").insert({
        store_id: storeId,
        subtotal: amountNum,
        discount: 0,
        total: amountNum,
        status: "online_pending",
        sale_type: "online",
        payment_gateway: "pix",
        // Colunas diretas: garantem match de identidade (Meta CAPI/CRM) mesmo
        // antes de a Expedição completar o cadastro do cliente.
        customer_name: customerName || null,
        customer_phone: (phone || "").replace(/\D/g, "") || null,
        payment_details: {
          customer_name: customerName || null,
          customer_phone: phone,
          description: description || "PIX WhatsApp",
          is_avulso: true,
          link_origin: "whatsapp_chat",
          // Instância onde o link foi gerado: a confirmação de pagamento sai por ela.
          whatsapp_number_id: selectedNumberId || null,
        },
        creation_key: creationKey.current,
      } as any).select("id").single();
      if (saleErr?.code === "23505" && /creation_key/.test(saleErr.message || "")) throw new Error("Este Pix já foi gerado. Feche e abra de novo para criar outro.");
      // Venda igual criada há instantes: mostra o aviso do servidor em vez de um erro genérico.
      if (saleErr?.hint === "sale_duplicate") throw new Error(saleErr.message);
      if (saleErr || !sale) throw new Error("Erro ao criar registro");
      creationKey.current = crypto.randomUUID();

      await supabase.from("pos_sale_items").insert({
        sale_id: sale.id,
        product_name: description || "Pagamento PIX",
        unit_price: amountNum,
        quantity: 1,
        total_price: amountNum,
      } as any);

      setSaleId(sale.id);

      const { data, error } = await supabase.functions.invoke("mercadopago-create-pix", {
        body: { orderId: sale.id },
      });
      const blocked = await parseChargebackBlock(error, data);
      if (blocked) throw new Error(chargebackBlockMessage(blocked));
      if (error || !data?.qrCode) throw new Error("Erro ao gerar PIX");
      setPixCode(data.qrCode);
      setPixQrBase64(data.qrCodeBase64 || "");
      if (data.paymentId) setPixPaymentId(String(data.paymentId));

      // Add to awaiting payment (scoped to store + instance for the tabs bar)
      await supabase.from("chat_awaiting_payment").upsert({
        phone,
        sale_id: sale.id,
        type: 'pix',
        store_id: storeId,
        whatsapp_number_id: selectedNumberId,
      } as any, { onConflict: 'phone' });

      // Create follow-up timer (first reminder in 30 min)
      const nextReminder = new Date();
      nextReminder.setMinutes(nextReminder.getMinutes() + 30);
      await supabase.from("chat_payment_followups").insert({
        phone,
        sale_id: sale.id,
        type: 'pix',
        next_reminder_at: nextReminder.toISOString(),
        whatsapp_number_id: sendVia === "meta" ? selectedNumberId : null,
      } as any);

      toast.success("PIX gerado!");
    } catch (e: any) {
      toast.error(e.message || "Erro ao gerar PIX");
    } finally {
      setGenerating(false);
    }
  };

  const handleSendPix = async () => {
    if (!pixCode) return;
    setSending(true);
    try {
      const channel: PixSendChannel = {
        provider: sendVia,
        sendText: (message) => posSendText({ provider: sendVia, phone, message, numberId: selectedNumberId }),
        sendImage: (mediaUrl, caption) =>
          posSendMedia({ provider: sendVia, phone, mediaUrl, mediaType: "image", caption, numberId: selectedNumberId }),
        sendCopyButton: sendVia === "uazapi"
          ? (message, title, code) =>
              posSendButtons({
                provider: sendVia,
                phone,
                message,
                buttons: [{ id: "copy_pix", title, copyCode: code }],
                numberId: selectedNumberId,
              })
          : undefined,
        persist: async (row) => {
          await supabase.from("whatsapp_messages").insert({
            phone,
            message: row.message,
            direction: "outgoing",
            status: "sent",
            media_type: row.media_type || null,
            media_url: row.media_url || null,
            message_id: row.message_id || null,
            whatsapp_number_id: selectedNumberId || null,
          });
        },
      };
      const res = await sendPixMessages({
        channel,
        code: pixCode,
        amount: parseFloat(amount),
        description,
        includeQr,
        qrBase64: pixQrBase64,
        qrKey: saleId || "pix",
        withCopyButton,
      });
      toast.success(
        res.usedCopyButton
          ? `PIX enviado com botão Copiar${res.sentQr ? " + QR code" : ""}!`
          : `PIX enviado${res.sentQr ? " com QR code" : ""} (código isolado p/ copiar).`,
      );
    } catch (e: any) {
      toast.error(e?.message || "Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  const toggleQr = (v: boolean) => {
    setIncludeQr(v);
    setPixIncludeQrPref(v);
  };

  const toggleCopyButton = (v: boolean) => {
    setWithCopyButton(v);
    setPixCopyButtonPref(v);
  };


  const handleReset = () => {
    if (pollingRef.current) clearInterval(pollingRef.current);
    setPixCode("");
    setPixQrBase64("");
    setPixPaymentId(null);
    setSaleId(null);
    setPaid(false);
    setAmount("");
    setDescription("");
  };

  return (
    <EmbeddedDialog embedded={embedded} open={open} onOpenChange={(v) => { if (!v) handleReset(); onOpenChange(v); }}>
      <EmbeddedDialogContent embedded={embedded} className={embedded ? "h-full overflow-y-auto p-4" : "max-w-sm"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-emerald-500" />
            Gerar PIX
          </DialogTitle>
        </DialogHeader>

        {paid ? (
          <div className="text-center space-y-4 py-6">
            <div className="h-16 w-16 rounded-full bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center mx-auto animate-pulse">
              <Check className="h-8 w-8 text-emerald-500" />
            </div>
            <div>
              <p className="text-lg font-bold text-emerald-600">PIX Confirmado!</p>
              <p className="text-sm text-muted-foreground">R$ {parseFloat(amount).toFixed(2)}</p>
            </div>
            <Button onClick={() => { handleReset(); onOpenChange(false); }} className="w-full">Fechar</Button>
          </div>
        ) : pixCode ? (
          <div className="space-y-4">
            <div className="flex items-center justify-center gap-2 p-3 bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-800">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              <span className="text-sm font-medium text-amber-700 dark:text-amber-400">Aguardando pagamento...</span>
            </div>
            {pixQrBase64 && (
              <div className="flex justify-center">
                <img src={`data:image/png;base64,${pixQrBase64}`} alt="QR Code PIX" className="w-48 h-48 rounded-lg border" />
              </div>
            )}
            <div>
              <div className="p-3 bg-muted/50 rounded-lg text-xs font-mono break-all max-h-20 overflow-y-auto">{pixCode}</div>
              <div className="flex items-center justify-between gap-3 mt-2 rounded-md border px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium">Enviar também o QR code</p>
                  <p className="text-[11px] text-muted-foreground">
                    {sendVia === "uazapi" ? "Sem isso vai o botão Copiar + a chave." : "Sem isso vai a instrução + a chave."}
                  </p>
                </div>
                <Switch checked={includeQr} onCheckedChange={toggleQr} disabled={!pixQrBase64} />
              </div>
              {sendVia === "uazapi" && (
                <div className="flex items-center justify-between gap-3 mt-2 rounded-md border px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium">Enviar com botão "Copiar código PIX"</p>
                    <p className="text-[11px] text-muted-foreground">
                      Se a cliente relatar que o botão veio vazio, desligue e reenvie sem botão.
                    </p>
                  </div>
                  <Switch checked={withCopyButton} onCheckedChange={toggleCopyButton} />
                </div>
              )}
              <div className="flex gap-2 mt-2">
                <Button variant="outline" size="sm" className="flex-1" onClick={async () => {
                  await navigator.clipboard.writeText(pixCode.trim());
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}>
                  {copied ? <Check className="h-3 w-3 mr-1" /> : <Copy className="h-3 w-3 mr-1" />}
                  {copied ? "Copiado!" : "Copiar"}
                </Button>
                <Button size="sm" className="flex-1 bg-[#00a884] hover:bg-[#008c6f]" onClick={handleSendPix} disabled={sending}>
                  {sending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <Send className="h-3 w-3 mr-1" />}
                  Enviar
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground text-center">
              Valor: <span className="font-bold">R$ {parseFloat(amount).toFixed(2)}</span>
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label className="text-sm">Valor (R$) *</Label>
              <Input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0,00"
                type="number"
                step="0.01"
                className="h-12 text-lg font-bold text-center"
                autoFocus
              />
            </div>
            <div>
              <Label className="text-sm">Descrição (opcional)</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Tamanco Cléo 36"
                className="h-9"
              />
            </div>
            {customerName && (
              <p className="text-xs text-muted-foreground">
                Cliente: <span className="font-medium">{customerName}</span>
              </p>
            )}
            <Button onClick={handleGenerate} disabled={generating || !amount} className="w-full h-12 text-lg bg-emerald-600 hover:bg-emerald-700">
              {generating ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <QrCode className="h-5 w-5 mr-2" />}
              Gerar PIX
            </Button>
          </div>
        )}
      </EmbeddedDialogContent>
    </EmbeddedDialog>
  );
}
