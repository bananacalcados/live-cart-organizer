import { finishExpeditionGuarded } from "@/lib/pos/expeditionActions";
import { deliveryReceiptFromOrder, deliveryReceiptKind, printDeliveryReceipt } from "@/lib/pos/deliveryReceipt";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { clearStockMissing, createScannerGuard, friendlyScanError, loadBoxScanPending, logRejectedScan, markStockMissing, playWrongProductAlarm, registerBoxScan, releaseBoxScan, type BoxScanPending } from "@/lib/pos/boxScan";
import { ProductLabelPrintDialog } from "@/components/inventory/ProductLabelPrintDialog";
import { useTeamIdentity } from "@/hooks/chat/useTeamIdentity";
import { Textarea } from "@/components/ui/textarea";
import { useItemPhotos } from "@/hooks/useItemPhotos";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CheckCircle2, Loader2, ScanBarcode, FileText, Truck, Send, AlertTriangle, Printer, ShieldCheck, PackageX, Pencil, Copy, Download, FileCode2 } from "lucide-react";
import { openFiscalDocument } from "@/lib/openFiscalDocument";

import { ExpOrder, brl, isCarrierWithTracking, isMototaxi, isPickup, trackingLink } from "./expeditionTypes";
import { ExpShippingFields, ShippingFieldsValue } from "./ExpShippingFields";
import { ExpFreightQuotePanel } from "./ExpFreightQuotePanel";
import { ExpCorreiosShipmentPanel } from "./ExpCorreiosShipmentPanel";
import { PackageHistory } from "./PackageHistory";
import { ShippingNotesBlock, useShippingAlertGate } from "./ShippingNotes";
import type { ShippingNote } from "@/lib/pos/shippingAlert";
import { type ShipmentPackage, loadShipmentPackages, nextPackageLabel, packageLabel, packageWithCode, remainingItems, withPackagesNote } from "@/lib/pos/salePackages";
import { correiosTrackingUrl } from "@/lib/correiosTracking";
import { ExpOrderEditDialog } from "./ExpOrderEditDialog";
import { ExpTrackingTemplateEditor, TrackingTemplate } from "./ExpTrackingTemplateEditor";
import { saveExpeditionShippingCost } from "./shippingCost";
import { extractEdgeError } from "@/lib/edgeFunctionError";
import { isValidCpf, formatCpf, onlyDigitsCpf } from "@/lib/cpfUtils";
import { hydrateSaleCustomer } from "./customerHydrate";

import { variantColorLabel, sizeDisplayLabel } from "@/lib/pos/expeditionVariantDisplay";
import { sendTrackingWhatsApp } from "@/lib/pos/trackingSend";
import { trackingCarrierFor } from "@/lib/logistics/trackingInput";
import { attachRealTracking, getPublicTrackingCode, publicTrackingUrl } from "@/lib/shipmentTracking";
import { TrackingVarValues, formatShippingAddress, renderTrackingMessage } from "@/lib/pos/trackingMessage";


interface Props {
  order: ExpOrder;
  storeId?: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onFinished: () => void;
  /** Recarrega o pedido no pai (após edições de dados/itens). */
  onRefresh?: () => void;
  /** Observações do envio de todos os pedidos deste cartão (aviso de atenção vira faixa e pede confirmação). */
  notes?: ShippingNote[];
}

interface CheckState {
  scanned: boolean;
  feet_ok: boolean;
  has_defect: boolean;
}

interface UazapiNumberOption {
  id: string;
  label: string | null;
  phone_display: string | null;
}

export function ExpConferenceDialog({ order, storeId, open, onOpenChange, onFinished, onRefresh, notes = [] }: Props) {
  const alertGate = useShippingAlertGate();
  // Envio unificado: o card representa vários pedidos do mesmo cliente.
  const groupIds = useMemo(
    () => (order.group_order_ids?.length ? order.group_order_ids : [order.id]),
    [order],
  );
  const isUnified = groupIds.length > 1;
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const photos = useItemPhotos(open && order ? order.items.map(itemPhotoKey) : []);
  const [scanInput, setScanInput] = useState("");
  const [tracking, setTracking] = useState(order.tracking_code || "");
  const [trackingUrl, setTrackingUrl] = useState<string>((order as any).tracking_url || "");
  const [freightRefresh, setFreightRefresh] = useState(0);
  const [deliveryDays, setDeliveryDays] = useState<string>((order as any).delivery_days || "");
  const [shipping, setShipping] = useState<ShippingFieldsValue>({
    carrier: order.shipping_carrier || order.delivery_method || "",
    courier: order.courier_name || "",
    courierProviderId: "",
    cost: order.shipping_cost != null ? String(order.shipping_cost) : "",
  });
  const carrier = shipping.carrier;
  const courier = shipping.courier;
  const [nfeStatus, setNfeStatus] = useState<string | null>(null);
  const [nfeReject, setNfeReject] = useState<string | null>(null);
  const [nfeDoc, setNfeDoc] = useState<any | null>(null);
  const emissionLock = useRef(false);
  const [backfilling, setBackfilling] = useState(false);
  // Código público do acompanhamento (o cliente nunca vê o código real da transportadora).
  const [publicCode, setPublicCode] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    getPublicTrackingCode(order.id).then((c) => { if (alive) setPublicCode(c); });
    return () => { alive = false; };
  }, [open, order.id]);

  // Busca o último documento fiscal do pedido para exibir status e o MOTIVO REAL da rejeição.
  const loadNfeStatus = async () => {
    const { data } = await supabase
      .from("fiscal_documents")
      .select("id, status, numero, serie, chave_acesso, danfe_url, xml_url, xml_content, rejection_code, rejection_message, companies(cnpj, legal_name)")
      .eq("pos_sale_id", order.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    setNfeDoc(data || null);
    setNfeStatus(data ? `${data.status}${data.numero ? ` nº ${data.numero}` : ""}` : null);
    const msg = (data as any)?.rejection_message || null;
    const code = (data as any)?.rejection_code || null;
    setNfeReject(
      data && data.status === "rejected" && (msg || code)
        ? [code ? `Rejeição ${code}` : null, msg].filter(Boolean).join(": ")
        : null,
    );
    return data as any;
  };

  const isAuthorized = ["authorized", "autorizada", "autorizado"].includes(String(nfeDoc?.status || ""));

  const copyChave = async () => {
    if (!nfeDoc?.chave_acesso) return;
    try {
      await navigator.clipboard.writeText(nfeDoc.chave_acesso);
      toast.success("Chave de acesso copiada");
    } catch {
      toast.error("Não foi possível copiar");
    }
  };

  const downloadXml = async () => {
    let xml = nfeDoc?.xml_content as string | undefined;
    if (!xml) {
      setBackfilling(true);
      try {
        await supabase.functions.invoke("fiscal-backfill-danfe", { body: { document_id: nfeDoc?.id } });
        const fresh = await loadNfeStatus();
        xml = fresh?.xml_content;
      } finally {
        setBackfilling(false);
      }
    }
    if (!xml) return toast.error("XML ainda não disponível para esta NF-e");
    const blob = new Blob([xml], { type: "application/xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NFe-${nfeDoc?.chave_acesso || nfeDoc?.numero}.xml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openDanfe = async () => {
    let url = nfeDoc?.danfe_url as string | undefined;
    if (!url) {
      setBackfilling(true);
      try {
        await supabase.functions.invoke("fiscal-backfill-danfe", { body: { document_id: nfeDoc?.id } });
        const fresh = await loadNfeStatus();
        url = fresh?.danfe_url;
      } finally {
        setBackfilling(false);
      }
    }
    if (!url) return toast.error("DANFE ainda não disponível para esta NF-e");
    try {
      await openFiscalDocument(url, { autoPrint: true });
    } catch (e: any) {
      toast.error(e?.message || "Erro ao abrir DANFE");
    }
  };


  const [emitting, setEmitting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  // Pacotes que já saíram deste envio (envio parcial): o restante sai sem rastreio herdado e precisa de etiqueta nova.
  const [packages, setPackages] = useState<ShipmentPackage[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // Uma leitura só: o servidor já inclui os pacotes dos outros pedidos do mesmo envio unificado.
    loadShipmentPackages([order.id]).then((map) => {
      if (!alive) return;
      const list = map[order.id] || [];
      setPackages(list);
      // O campo não começa com o código de um pacote que já saiu.
      if (list.length) setTracking((current) => {
        if (!packageWithCode(list, current)) return current;
        setTrackingUrl("");
        return "";
      });
    }).catch(() => { if (alive) setPackages([]); });
    return () => { alive = false; };
  }, [open, order.id]);
  const finishLock = useRef(false); // trava imediata: o estado só desabilita o botão no próximo render
  const [sendingWa, setSendingWa] = useState(false);
  const [numbers, setNumbers] = useState<UazapiNumberOption[]>([]);
  const [numberId, setNumberId] = useState<string>("");
  const [showEdit, setShowEdit] = useState(false);
  // Bipagem obrigatória da caixa: contagem vem do servidor, nunca de clique.
  const { senderName: operatorName } = useTeamIdentity();
  const scanGuard = useRef(createScannerGuard());
  const [scanCounts, setScanCounts] = useState<Record<string, BoxScanPending["items"][number]>>({});
  const [stockMissing, setStockMissing] = useState<boolean>(!!order.expedition_stock_missing);
  const [wrongAlert, setWrongAlert] = useState<{ read: string; expected: string } | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [releaseItem, setReleaseItem] = useState<ExpOrder["items"][number] | null>(null);
  const [releasePwd, setReleasePwd] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [stockItem, setStockItem] = useState<ExpOrder["items"][number] | null>(null);
  const [stockNote, setStockNote] = useState("");
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveNote, setResolveNote] = useState("");
  const [labelItem, setLabelItem] = useState<ExpOrder["items"][number] | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [templates, setTemplates] = useState<TrackingTemplate[]>([]);
  const [templateId, setTemplateId] = useState<string>("");
  const [showTplEditor, setShowTplEditor] = useState(false);

  const loadTemplates = async (focusId?: string) => {
    const { data } = await supabase
      .from("pos_tracking_templates" as any)
      .select("id, name, body, is_default")
      .order("is_default", { ascending: false })
      .order("name");
    const list = ((data as any[]) || []) as TrackingTemplate[];
    setTemplates(list);
    setTemplateId((prev) => focusId || prev || list[0]?.id || "");
  };

  useEffect(() => {
    const init: Record<string, CheckState> = {};
    for (const it of order.items) init[it.id] = { scanned: false, feet_ok: false, has_defect: false };
    setChecks(init);

    void loadNfeStatus();
    void loadTemplates();


    supabase
      .from("whatsapp_numbers_safe")
      .select("id, label, phone_display")
      .eq("is_active", true)
      .eq("provider", "uazapi")
      .not("label", "ilike", "%carol%")
      .order("is_default", { ascending: false })
      .order("label")
      .then(({ data }) => {
        const list = (data || []) as UazapiNumberOption[];
        setNumbers(list);
        const boundId = order.wa_number_id;
        setNumberId(boundId && list.some((number) => number.id === boundId) ? boundId : list[0]?.id || "");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);


  const allScanned = useMemo(
    () => order.items.every((it) => checks[it.id]?.scanned),
    [order.items, checks],
  );
  const allChecked = useMemo(
    () => order.items.every((it) => checks[it.id]?.feet_ok),
    [order.items, checks],
  );
  const hasDefect = useMemo(
    () => order.items.some((it) => checks[it.id]?.has_defect),
    [order.items, checks],
  );

  const refreshScanCounts = async () => {
    try {
      const pending = await loadBoxScanPending(groupIds);
      const map = Object.fromEntries(pending.items.map((i) => [i.id, i]));
      setScanCounts(map);
      setStockMissing(pending.stock_missing);
      setChecks((p) => {
        const next = { ...p };
        for (const it of order.items) {
          const c = map[it.id];
          if (next[it.id]) next[it.id] = { ...next[it.id], scanned: !!c && Number(c.valid) >= Number(c.needed) };
        }
        return next;
      });
    } catch (e: any) {
      toast.error(e.message || "Não consegui carregar a bipagem");
    }
  };

  useEffect(() => {
    if (open) void refreshScanCounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.id]);

  const handleScan = async (inputKind: "leitor" | "camera" = "leitor", raw?: string) => {
    const code = (raw ?? scanInput).replace(/\s/g, "");
    setScanInput("");
    if (!code || scanBusy) return;
    setScanBusy(true);
    try {
      const r = await registerBoxScan(groupIds, code, inputKind, operatorName);
      if (r.status === "ok") {
        setWrongAlert(null);
        if (r.equivalent) toast.warning(`Aceito: mesmo produto, cadastro duplicado (código ${code}) — ${r.product_name} (${r.valid}/${r.needed})`);
        else toast.success(`Caixa conferida: ${r.product_name} (${r.valid}/${r.needed})`);
      } else if (r.status === "repetido") {
        toast.error("Essa caixa já foi bipada — todas as unidades desse produto já estão conferidas");
      } else {
        playWrongProductAlarm();
        setWrongAlert({
          read: r.status === "desconhecido" ? `Código ${code} não cadastrado` : `${r.read_name || "Outro produto"} (código ${code})`,
          expected: r.expected || "—",
        });
      }
      await refreshScanCounts();
    } catch (e: any) {
      toast.error(friendlyScanError(e));
    } finally {
      setScanBusy(false);
    }
  };

  const confirmRelease = async () => {
    if (!releaseItem) return;
    if (releaseReason.trim().length < 5) return toast.error("Informe o motivo da liberação");
    setActionBusy(true);
    try {
      await releaseBoxScan(releaseItem.id, releasePwd, releaseReason.trim(), operatorName);
      toast.success("Unidade liberada sem bipar — registrado");
      setReleaseItem(null); setReleasePwd(""); setReleaseReason("");
      await refreshScanCounts();
    } catch (e: any) {
      toast.error(e.message || "Não foi possível liberar");
    } finally { setActionBusy(false); }
  };

  const confirmStockMissing = async () => {
    if (!stockItem) return;
    setActionBusy(true);
    try {
      await markStockMissing(stockItem.sale_id || order.id, stockItem.id, stockNote.trim(), operatorName);
      toast.warning("Pedido travado por falta de estoque. A equipe precisa falar com a cliente.");
      setStockItem(null); setStockNote("");
      await refreshScanCounts();
      onRefresh?.();
    } catch (e: any) {
      toast.error(e.message || "Não foi possível marcar a falta");
    } finally { setActionBusy(false); }
  };

  const confirmResolve = async () => {
    if (resolveNote.trim().length < 5) return toast.error("Conte o que foi combinado com a cliente");
    setActionBusy(true);
    try {
      for (const sid of groupIds) await clearStockMissing(sid, resolveNote.trim(), operatorName);
      toast.success("Falta de estoque resolvida");
      setResolveOpen(false); setResolveNote("");
      await refreshScanCounts();
      onRefresh?.();
    } catch (e: any) {
      toast.error(e.message || "Não foi possível destravar");
    } finally { setActionBusy(false); }
  };

  const emitNfe = async () => {
    if (emissionLock.current) return;
    emissionLock.current = true;
    setEmitting(true);
    try {
      // Retomada usa o snapshot fiscal, sem alterar dados da venda/ficha.
      if (nfeDoc?.status !== "pending_sefaz") {
        // Pré-validação local: evita rejeição 237 (CPF do destinatário inválido) na SEFAZ.
        // Se a venda não tem CPF/e-mail, puxamos da ficha do cliente e persistimos.
        const { cpf } = await hydrateSaleCustomer(order, groupIds);
        if (cpf) order.customer_cpf = cpf;
        if (!isValidCpf(cpf || "")) {
          const msg = onlyDigitsCpf(cpf || "")
            ? `CPF do cliente inválido (${formatCpf(cpf || "")}) — dígito verificador não confere. Corrija em "Editar dados do pedido / NF-e".`
            : 'Pedido sem CPF do destinatário. Informe em "Editar dados do pedido / NF-e".';
          setNfeReject(msg);
          toast.error(msg, { duration: 12000 });
          return;
        }
      }
      let data: any = null;
      let error: any = null;
      // Envio unificado: cada venda tem a sua própria NF-e — emitimos uma a uma.
      for (const sid of groupIds) {
        const res = await supabase.functions.invoke("nfe-emitir", { body: { sale_id: sid,
          ...(sid === order.id && nfeDoc?.status === "pending_sefaz" ? { retry_document_id: nfeDoc.id } : {}) } });
        data = res.data;
        error = res.error;
        if (error || (res.data as any)?.error || (res.data as any)?.contingencia) break;
      }
      if (error) {
        const msg = await extractEdgeError(error, "Erro ao emitir NF-e");
        setNfeReject(msg);
        toast.error(msg, { duration: 12000 });
        await loadNfeStatus();
        return;
      }
      if ((data as any)?.error) {
        setNfeReject((data as any).error);
        toast.error((data as any).error, { duration: 12000 });
        await loadNfeStatus();
        return;
      }
      if (data?.contingencia || !data?.ok) {
        toast.warning(data?.message || "Emissão pendente. Use Tentar novamente para consultar e retomar a mesma nota.", { duration: 12000 });
        await loadNfeStatus();
        return;
      }
      setNfeReject(null);
      setNfeStatus(`authorized${(data as any)?.numero ? ` nº ${(data as any).numero}` : ""}`);
      await loadNfeStatus();
      toast.success("NF-e autorizada");
    } catch (e: any) {
      const msg = await extractEdgeError(e, "Erro ao emitir NF-e");
      setNfeReject(msg);
      toast.error(msg, { duration: 12000 });
      await loadNfeStatus();
    } finally {
      emissionLock.current = false;
      setEmitting(false);
    }
  };


  /** Valores reais do pedido para preencher as variáveis da mensagem. */
  const trackingValues: TrackingVarValues = useMemo(() => {
    const full = String(order.customer_name || "").trim();
    const addr = order.shipping_address || {};
    return {
      nome: full,
      primeiro_nome: full.split(" ")[0] || "",
      transportadora: carrier || courier || "",
      prazo_entrega: deliveryDays || "",
      // O cliente recebe SEMPRE o nosso código/link de acompanhamento.
      codigo_rastreio: publicCode || tracking.trim(),
      link_rastreio: publicCode
        ? publicTrackingUrl(publicCode)
        : trackingUrl.trim() || (tracking.trim() ? trackingLink(tracking.trim()) : ""),
      valor_pedido: brl(order.total || 0),
      endereco: formatShippingAddress(addr),
      cidade: (addr as any)?.city || (addr as any)?.cidade || "",
      estado: (addr as any)?.state || (addr as any)?.uf || "",
      cep: (addr as any)?.zip_code || (addr as any)?.cep || "",
      pedido_numero: String(order.id).slice(0, 8).toUpperCase(),
      itens: order.items
        .map((i) => `${i.quantity}x ${[i.product_name, i.variant_name, i.size && `Tam ${i.size}`].filter(Boolean).join(" ")}`)
        .join("\n"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, carrier, courier, deliveryDays, tracking, trackingUrl, publicCode]);

  const sendTrackingWa = async () => {
    const phone = (order.resolved_phone || order.customer_phone || "").replace(/\D/g, "");
    if (!phone) return toast.error("Cliente sem WhatsApp");
    if (!numberId) return toast.error("Selecione a instância de WhatsApp");
    if (!tracking.trim()) return toast.error("Informe o código de rastreio");
    const tpl = templates.find((t) => t.id === templateId) || templates[0];
    if (!tpl) return toast.error("Nenhuma mensagem de rastreio cadastrada");
    setSendingWa(true);
    try {
      // Pedido em mais de um pacote: a cliente recebe os códigos de todos, nunca só o último.
      const message = withPackagesNote(renderTrackingMessage(tpl.body, trackingValues).trim(), packages, tracking);
      // Grava antes de enviar: se o código já estiver em outro envio, o banco recusa e a cliente não recebe código errado.
      const { error: saveError } = await supabase
        .from("pos_sales")
        .update({
          tracking_code: tracking.trim() || null,
          tracking_url: trackingUrl.trim() || null,
          tracking_carrier: trackingCarrierFor(trackingUrl, tracking, carrier),
          delivery_days: deliveryDays.trim() || null,
        } as any)
        .in("id", groupIds);
      if (saveError) throw saveError;
      // Rota por provider real + x-force-instance (a expedidora escolhe a instância
      // conscientemente; sem isso o instance-guard devolvia 409 e nada era enviado).
      const messageId = await sendTrackingWhatsApp({ phone, message, numberId });
      if (!messageId) throw new Error("O provedor não confirmou o envio da mensagem");
      await attachRealTracking({ saleIds: groupIds, realCode: tracking.trim(), carrier: trackingCarrierFor(trackingUrl, tracking, carrier) });
      toast.success("Rastreio enviado no WhatsApp");

    } catch (e: any) {
      toast.error(e?.message || "Erro ao enviar rastreio", { duration: 10000 });
    } finally {
      setSendingWa(false);
    }
  };

  const finish = async () => {
    if (stockMissing) return toast.error("Pedido travado por falta de estoque: fale com a cliente antes");
    if (!allScanned) return toast.error("Bipe a caixa de todos os pares antes de finalizar");
    if (!allChecked) return toast.error("Confirme o checklist de todos os itens");
    if (!carrier) return toast.error("Selecione a forma de envio");
    if (isCarrierWithTracking(carrier) && !tracking.trim())
      return toast.error("Informe o código de rastreio");
    if (isMototaxi(carrier) && !courier.trim()) return toast.error("Informe o entregador");
    if (!isPickup(carrier) && !(Number(shipping.cost) >= 0))
      return toast.error("Informe o valor do envio");

    if (finishLock.current) return;
    if (!(await alertGate.ask(notes, "concluir este envio"))) return;
    if (finishLock.current) return;
    finishLock.current = true;
    setFinishing(true);
    try {
      const result = await finishExpeditionGuarded(order, checks, {
        carrier, tracking, trackingUrl, deliveryDays, courier, cost: Number(shipping.cost) || 0,
        courierProviderId: shipping.courierProviderId, storeId: storeId || order.store_id,
      }, confirm);
      if (!result) return;
      const { allCompleted } = result;

      toast.success(allCompleted
        ? "Expedição concluída — pedido liberado na aba PEDIDOS"
        : "Envio parcial registrado; o restante continua em Aguardando, sem rastreio");
      // Retirada na loja e mototaxista: sai o comprovante para a cliente assinar.
      const receiptKind = deliveryReceiptKind(order, carrier);
      if (receiptKind) {
        try { printDeliveryReceipt(deliveryReceiptFromOrder(order, receiptKind, { courierName: courier, deliveryDate: new Date().toISOString() })); }
        catch { toast.error("Pedido concluído, mas o comprovante não abriu — imprima pela aba Concluídos"); }
      }
      onFinished();
    } catch (e: any) {
      toast.error(e.message || "Erro ao concluir expedição");
      onRefresh?.();
    } finally {
      finishLock.current = false;
      setFinishing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-2xl font-black flex items-center gap-2">
            <ScanBarcode className="h-7 w-7 text-exp-check" />
            Conferência — {order.customer_name || "Cliente"}
            {isUnified && (
              <Badge className="bg-exp-check text-white text-sm font-black">
                ENVIO UNIFICADO · {groupIds.length} pedidos
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          {alertGate.dialog}
          <ShippingNotesBlock notes={notes} />
          {packages.length > 0 && <PackageHistory packages={packages} remaining={remainingItems(order.items)} remainingReady />}
          {/* Bipagem */}
          <div className="rounded-xl border-2 border-exp-check/40 p-4">
            <p className="text-lg font-black mb-2">1. Bipagem dos itens</p>
            <div className="flex gap-2">
              <Input
                autoFocus
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onPaste={(e) => { e.preventDefault(); toast.error("Não dá para colar: bipe a caixa com o leitor"); }}
                onDrop={(e) => e.preventDefault()}
                autoComplete="off"
                onKeyDown={(e) => {
                  scanGuard.current.keyDown(e.key);
                  // Alguns leitores terminam com Tab em vez de Enter.
                  if (e.key === "Enter" || (e.key === "Tab" && (e.currentTarget.value || "").trim().length >= 4)) {
                    e.preventDefault();
                    // Lê do campo: o estado pode ainda não ter o último caractere do leitor.
                    const code = (e.currentTarget.value || scanInput).replace(/\s/g, "");
                    const { ok, timing } = scanGuard.current.check(code);
                    if (!ok) {
                      setScanInput("");
                      if (code) void logRejectedScan(groupIds, code, timing, operatorName);
                      toast.error(`Leitura recusada: parece digitação (${timing.length} caracteres, média ${timing.avg_ms ?? "-"} ms, maior pausa ${timing.max_ms ?? "-"} ms). Bipe a etiqueta da caixa com o leitor.`, { duration: 10000 });
                      return;
                    }
                    void handleScan("leitor", code);
                  }
                }}
                placeholder="Bipe a etiqueta da caixa com o leitor..."
                className="h-12 text-lg font-bold"
                disabled={scanBusy}
              />
            </div>
            <p className="mt-1 text-sm font-semibold text-pos-muted-text">Só vale a leitura do leitor. Digitar ou colar o código não conta.</p>
            {stockMissing && (
              <div className="mt-3 rounded-lg border-4 border-destructive bg-destructive/10 p-3">
                <p className="text-lg font-black text-destructive flex items-center gap-2"><PackageX className="h-6 w-6" /> FALTA DE ESTOQUE — PEDIDO TRAVADO</p>
                <p className="text-sm font-semibold">Fale com a cliente. É proibido mandar outro modelo no lugar.{order.expedition_stock_missing_note ? ` (${order.expedition_stock_missing_note})` : ""}</p>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => setResolveOpen(true)}>Resolver falta de estoque</Button>
              </div>
            )}

            <div className="mt-3 space-y-2">
              {order.items.map((it) => {
                const c = checks[it.id];
                return (
                  <div
                    key={it.id}
                    className={`rounded-lg p-3 border-2 ${c?.scanned ? "border-exp-done bg-exp-done/10" : "border-pos-border"}`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      {photos.enabled && <ItemPhotoThumb photo={photos.get(itemPhotoKey(it))} size={56} alt={it.product_name || ""} />}
                      <div className="min-w-0 flex-1">
                        <p className="text-lg font-bold">{it.product_name}</p>
                        <p className="text-sm font-semibold text-pos-muted-text">
                          SKU {it.sku || "não cadastrado"}{it.barcode ? ` · Código ${it.barcode}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-black">{it.quantity}x {brl(it.unit_price)}</span>
                        {(() => {
                          const sc = scanCounts[it.id];
                          const needed = sc ? Number(sc.needed) : Number(it.quantity) || 0;
                          const valid = sc ? Math.min(Number(sc.valid), needed) : 0;
                          return c?.scanned ? (
                            <Badge className="bg-exp-done text-white text-sm font-bold">CAIXA BIPADA {valid}/{needed}</Badge>
                          ) : (
                            <Badge variant="outline" className="text-sm font-bold border-destructive text-destructive">FALTA BIPAR {valid}/{needed}</Badge>
                          );
                        })()}
                      </div>
                    </div>
                    {!c?.scanned && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {scanCounts[it.id] && !scanCounts[it.id].has_real_code && (
                          <Badge variant="destructive" className="text-xs">Sem código real cadastrado — imprima a etiqueta</Badge>
                        )}
                        <Button size="sm" variant="outline" onClick={() => setLabelItem(it)} disabled={!it.sku}>
                          <Printer className="h-4 w-4 mr-1" /> Imprimir etiqueta
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setStockItem(it)}>
                          <PackageX className="h-4 w-4 mr-1" /> Falta de estoque
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setReleaseItem(it)}>
                          <ShieldCheck className="h-4 w-4 mr-1" /> Liberar sem bipar (admin)
                        </Button>
                      </div>
                    )}
                    {/* Cor e tamanho em destaque: é aqui que o envio sai errado. */}
                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3">
                      <div className="rounded-lg border-4 border-exp-check bg-exp-check/10 px-4 py-2 min-w-0">
                        <p className="text-[11px] font-black uppercase tracking-widest text-pos-muted-text">
                          Cor
                        </p>
                        <p className="text-3xl font-black leading-tight text-pos-text break-words">
                          {variantColorLabel(it.variant_name, it.size) || "SEM COR"}
                        </p>
                      </div>
                      <div className="rounded-lg border-4 border-exp-check bg-exp-check/10 px-6 py-2 text-center">
                        <p className="text-[11px] font-black uppercase tracking-widest text-pos-muted-text">
                          Tamanho
                        </p>
                        <p className="text-5xl font-black leading-tight text-pos-text">
                          {sizeDisplayLabel(it.size)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-2 flex items-center gap-5">
                      <label className="flex items-center gap-2 text-base font-semibold">
                        <Checkbox
                          checked={!!c?.feet_ok}
                          onCheckedChange={(v) =>
                            setChecks((p) => ({ ...p, [it.id]: { ...p[it.id], feet_ok: !!v } }))
                          }
                        />
                        Pés iguais / par correto
                      </label>
                      <label className="flex items-center gap-2 text-base font-semibold">
                        <Checkbox
                          checked={!!c?.has_defect}
                          onCheckedChange={(v) =>
                            setChecks((p) => ({ ...p, [it.id]: { ...p[it.id], has_defect: !!v } }))
                          }
                        />
                        Possui defeito
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
            {hasDefect && (
              <p className="mt-2 text-base font-bold text-destructive">
                Atenção: item marcado com defeito — troque a peça antes de finalizar.
              </p>
            )}
          </div>

          {/* NF-e */}
          <div className="rounded-xl border-2 border-exp-prep/40 p-4">
            <p className="text-lg font-black mb-2 flex items-center gap-2">
              <FileText className="h-5 w-5 text-exp-prep" /> 2. Nota fiscal
            </p>
            <div className="flex items-center gap-3 flex-wrap">
              <Badge variant="outline" className="text-base font-bold">
                {nfeStatus ? `NF-e: ${nfeStatus}` : "NF-e não emitida"}
              </Badge>
              <Button onClick={emitNfe} disabled={emitting} className="bg-exp-prep hover:bg-exp-prep/90 text-white font-bold">
                {emitting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <FileText className="h-4 w-4 mr-1" />}
                {nfeDoc?.status === "pending_sefaz" ? "Tentar novamente" : isAuthorized ? "Reemitir NF-e" : "Emitir NF-e"}
              </Button>
              <Button variant="outline" className="font-bold" onClick={() => setShowEdit(true)}>
                <Pencil className="h-4 w-4 mr-1" /> Editar dados do pedido / NF-e
              </Button>
            </div>

            {nfeDoc?.status === "pending_sefaz" && (
              <p className="mt-2 text-sm text-muted-foreground">
                {nfeDoc.rejection_message || "Emissão pendente."} Use Tentar novamente para consultar e retomar a mesma nota. Não há reenvio automático de NF-e.
              </p>
            )}
            {isAuthorized && (
              <div className="mt-3 rounded-lg border-2 border-exp-prep/30 bg-exp-prep/5 p-3 space-y-2">
                <div>
                  <p className="text-xs font-black uppercase text-pos-muted-text">Chave de acesso (44 dígitos)</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <code className="text-sm font-bold break-all">{nfeDoc?.chave_acesso || "—"}</code>
                    {nfeDoc?.chave_acesso && (
                      <Button size="sm" variant="outline" className="font-bold" onClick={copyChave}>
                        <Copy className="h-3.5 w-3.5 mr-1" /> Copiar
                      </Button>
                    )}
                  </div>
                  <p className="text-xs font-semibold text-pos-muted-text mt-1">
                    NF-e nº {nfeDoc?.numero ?? "—"} • Série {nfeDoc?.serie ?? "—"} • CNPJ {nfeDoc?.companies?.cnpj || "—"}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Button size="sm" variant="outline" className="font-bold" onClick={openDanfe} disabled={backfilling}>
                    {backfilling ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Download className="h-3.5 w-3.5 mr-1" />}
                    Baixar / imprimir DANFE (PDF)
                  </Button>
                  <Button size="sm" variant="outline" className="font-bold" onClick={downloadXml} disabled={backfilling}>
                    {backfilling ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <FileCode2 className="h-3.5 w-3.5 mr-1" />}
                    Baixar XML
                  </Button>
                </div>
              </div>
            )}

            {nfeReject ? (
              <div className="mt-2 rounded-lg border-2 border-destructive/50 bg-destructive/10 p-3">
                <p className="text-sm font-black text-destructive">Motivo da rejeição</p>
                <p className="text-sm font-semibold text-destructive break-words">{nfeReject}</p>
                <p className="mt-1 text-xs font-semibold text-pos-muted-text">
                  Corrija em "Editar dados do pedido / NF-e" e emita novamente.
                </p>
              </div>
            ) : (
              <p className="mt-2 text-sm font-semibold text-pos-muted-text">
                Deu rejeição? O motivo exato aparece aqui — corrija os dados e emita novamente.
              </p>
            )}

          </div>

          {/* Envio */}
          <div className="rounded-xl border-2 border-exp-pick/40 p-4 space-y-3">
            <p className="text-lg font-black flex items-center gap-2">
              <Truck className="h-5 w-5 text-exp-pick" /> 3. Envio e rastreio
            </p>
            <ExpShippingFields value={shipping} onChange={setShipping} />
            {!order.is_store_pickup && !isMototaxi(carrier) && !isPickup(carrier) && !/mototaxi|retirada|pickup/i.test(order.shipping_type || "") && (
              <>
              <ExpFreightQuotePanel saleId={order.id} open={open} onQuoted={onRefresh} autoQuote={/^\d{8}$/.test(String(order.shipping_address?.zip_code || order.shipping_address?.zip || order.shipping_address?.cep || "").replace(/\D/g, ""))} onSelected={(option) => {
                setShipping((current) => ({ ...current, carrier: option.shipping_carrier, cost: String(option.price), courier: "", courierProviderId: "" }));
                setDeliveryDays(option.delivery_days != null ? String(option.delivery_days) : "");
                setFreightRefresh((n) => n + 1);
                onRefresh?.();
              }} />
              {open && <ExpCorreiosShipmentPanel saleId={order.id} refreshKey={freightRefresh} packagesSent={packages.length ? packages[packages.length - 1].seq : 0} guard={(action) => alertGate.ask(notes, action)} onTracking={(code) => { setTracking(code); setTrackingUrl(code ? correiosTrackingUrl(code) : ""); onRefresh?.(); }} />}
              </>
            )}
            {!isMototaxi(carrier) && !isPickup(carrier) && (
              <div className="grid md:grid-cols-2 gap-3">
                <div>
                  <Label className="text-base font-bold">{packages.length ? `Código de rastreio do ${packageLabel(packages[packages.length - 1].seq + 1)}` : "Código de rastreio"}</Label>
                  <Input value={tracking} onChange={(e) => setTracking(e.target.value)} className="h-12 text-base" placeholder="Ex: AA123456789BR" />
                  {packages.length > 0 && (packageWithCode(packages, tracking)
                    ? <p role="alert" className="mt-1 text-sm font-semibold text-destructive">Este é o código do {packageWithCode(packages, tracking)!.label}, que já saiu. O {nextPackageLabel(packages[packages.length - 1].seq)} precisa de código novo.</p>
                    : <p className="mt-1 text-sm text-muted-foreground">Código novo, da etiqueta deste pacote. O do pacote que já saiu não é aceito.</p>)}
                </div>
                <div>
                  <Label className="text-base font-bold">Prazo de entrega (dias úteis)</Label>
                  <Input
                    value={deliveryDays}
                    onChange={(e) => setDeliveryDays(e.target.value)}
                    className="h-12 text-base"
                    placeholder="Ex: 5 a 8"
                  />
                </div>
                <div className="md:col-span-2">
                  <Label className="text-base font-bold">Link de rastreio</Label>
                  <Input
                    value={trackingUrl}
                    onChange={(e) => setTrackingUrl(e.target.value)}
                    className="h-12 text-base"
                    placeholder={tracking.trim() ? trackingLink(tracking.trim()) : "https://..."}
                  />
                </div>
              </div>
            )}


            {isCarrierWithTracking(carrier) && (
              <div className="space-y-3">
                <div className="flex items-end gap-2 flex-wrap">
                  <div className="min-w-[240px] flex-1">
                    <Label className="text-base font-bold">Mensagem de rastreio</Label>
                    <Select value={templateId} onValueChange={setTemplateId}>
                      <SelectTrigger className="h-12 text-base"><SelectValue placeholder="Selecione a mensagem" /></SelectTrigger>
                      <SelectContent>
                        {templates.map((t) => (
                          <SelectItem key={t.id} value={t.id} className="text-base">
                            {t.name}{t.is_default ? " (padrão)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button variant="outline" className="h-12 font-bold" onClick={() => setShowTplEditor(true)}>
                    <Pencil className="h-4 w-4 mr-1" /> Editar / criar mensagem
                  </Button>
                </div>
                <div className="flex items-end gap-2 flex-wrap">
                  <div className="min-w-[220px]">
                    <Label className="text-base font-bold">Instância WhatsApp</Label>
                    <Select value={numberId} onValueChange={setNumberId}>
                      <SelectTrigger className="h-12 text-base"><SelectValue placeholder="Selecione" /></SelectTrigger>
                      <SelectContent>
                        {numbers.map((n) => (
                          <SelectItem key={n.id} value={n.id} className="text-base">
                            {n.label || n.phone_display}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button onClick={sendTrackingWa} disabled={sendingWa} variant="outline" className="h-12 font-bold">
                    {sendingWa ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
                    Enviar rastreio no WhatsApp
                  </Button>
                </div>
              </div>
            )}

          </div>

          <Button
            size="lg"
            className="w-full h-14 text-xl font-black bg-exp-done hover:bg-exp-done/90 text-white"
            onClick={finish}
            disabled={finishing}
          >
            {finishing ? <Loader2 className="h-6 w-6 animate-spin mr-2" /> : <CheckCircle2 className="h-6 w-6 mr-2" />}
            CONCLUIR EXPEDIÇÃO
          </Button>
        </div>

        {/* Produto errado: alerta vermelho grande, a leitura não conta. */}
        <Dialog open={!!wrongAlert} onOpenChange={(v) => !v && setWrongAlert(null)}>
          <DialogContent className="max-w-xl border-8 border-destructive bg-destructive text-destructive-foreground">
            <DialogHeader>
              <DialogTitle className="text-3xl font-black flex items-center gap-3">
                <AlertTriangle className="h-10 w-10" /> PRODUTO ERRADO — não confere com o pedido
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2 text-lg font-bold">
              <p>Lido: {wrongAlert?.read}</p>
              <p>O pedido espera: {wrongAlert?.expected}</p>
              <p className="text-base">Essa leitura não contou e ficou registrada como divergência. Separe o produto certo.</p>
            </div>
            <Button size="lg" variant="secondary" className="font-black" onClick={() => setWrongAlert(null)}>Entendi</Button>
          </DialogContent>
        </Dialog>

        <Dialog open={!!releaseItem} onOpenChange={(v) => { if (!v) { setReleaseItem(null); setReleasePwd(""); setReleaseReason(""); } }}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle className="text-xl font-black">Liberar sem bipar — {releaseItem?.product_name}</DialogTitle></DialogHeader>
            <p className="text-sm font-semibold text-pos-muted-text">Só para quem tem permissão (padrão: admin). Libera 1 unidade e fica registrado com o motivo.</p>
            <div className="space-y-2">
              <Label>Senha de liberação da Expedição</Label>
              <Input type="password" autoComplete="off" value={releasePwd} onChange={(e) => setReleasePwd(e.target.value)} />
              <Label>Motivo (obrigatório)</Label>
              <Textarea value={releaseReason} onChange={(e) => setReleaseReason(e.target.value)} placeholder="Ex.: caixa sem etiqueta e produto conferido visualmente pelo admin" />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setReleaseItem(null)}>Cancelar</Button>
              <Button onClick={confirmRelease} disabled={actionBusy || !releasePwd || releaseReason.trim().length < 5}>
                {actionBusy && <Loader2 className="h-4 w-4 animate-spin mr-1" />} Liberar 1 unidade
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={!!stockItem} onOpenChange={(v) => { if (!v) { setStockItem(null); setStockNote(""); } }}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle className="text-xl font-black">Falta de estoque — {stockItem?.product_name}</DialogTitle></DialogHeader>
            <p className="text-sm font-semibold">O pedido fica travado e aparece um alerta para a equipe falar com a cliente. Não mande outro modelo no lugar.</p>
            <Textarea value={stockNote} onChange={(e) => setStockNote(e.target.value)} placeholder="Observação (opcional): onde procurou, tamanho que faltou..." />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setStockItem(null)}>Cancelar</Button>
              <Button variant="destructive" onClick={confirmStockMissing} disabled={actionBusy}>Travar por falta de estoque</Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={resolveOpen} onOpenChange={setResolveOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle className="text-xl font-black">Resolver falta de estoque</DialogTitle></DialogHeader>
            <Textarea value={resolveNote} onChange={(e) => setResolveNote(e.target.value)} placeholder="O que foi combinado com a cliente? (ex.: aceitou esperar a reposição)" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setResolveOpen(false)}>Cancelar</Button>
              <Button onClick={confirmResolve} disabled={actionBusy || resolveNote.trim().length < 5}>Destravar pedido</Button>
            </div>
          </DialogContent>
        </Dialog>

        {confirmDialog}
        {labelItem && (
          <ProductLabelPrintDialog
            masterSku={String(labelItem.sku || "").split("-")[0] || labelItem.sku || null}
            productName={labelItem.product_name || undefined}
            open={!!labelItem}
            onOpenChange={(v) => { if (!v) { setLabelItem(null); void refreshScanCounts(); } }}
          />
        )}

        {showEdit && (
          <ExpOrderEditDialog
            order={order}
            storeId={storeId || order.store_id}
            open={showEdit}
            onOpenChange={setShowEdit}
            onSaved={() => {
              setShowEdit(false);
              // Recarrega o pedido para que a conferência/NF-e usem os dados corrigidos.
              onRefresh?.();
              void loadNfeStatus();
            }}
          />
        )}

        <ExpTrackingTemplateEditor
          open={showTplEditor}
          onOpenChange={setShowTplEditor}
          previewValues={trackingValues}
          selectedId={templateId}
          onSaved={(list, activeId) => {
            setTemplates(list);
            setTemplateId(activeId);
          }}
        />

      </DialogContent>
    </Dialog>
  );

}
