import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, Copy, Loader2, Send, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  EmbeddedDialog,
  EmbeddedDialogContent,
} from "@/components/chat/EmbeddedDialog";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConversationInstance } from "@/hooks/useConversationInstance";
import { sendTrackingWhatsApp } from "@/lib/pos/trackingSend";
import {
  INCIDENT_OPTIONS,
  type IncidentType,
  type ShipmentIncident,
  getShipmentTracking,
  incidentInputToIso,
  publicTrackingUrl,
  saveShipmentIncidents,
  toIncidentInputValue,
} from "@/lib/shipmentTracking";

interface Props {
  saleId: string;
  customerName?: string | null;
  customerPhone?: string | null;
}

/**
 * Link de acompanhamento do pedido dentro do modal do cliente (chat do PDV):
 * copiar, enviar no WhatsApp da conversa e marcar avisos (extraviado, atraso...).
 */
export function OrderTrackingLinkActions({ saleId, customerName, customerPhone }: Props) {
  const [code, setCode] = useState<string | null>(null);
  const [realCode, setRealCode] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<ShipmentIncident[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [incidentDate, setIncidentDate] = useState("");
  const [dateDialogOpen, setDateDialogOpen] = useState(false);
  const [savingDate, setSavingDate] = useState(false);
  const [sending, setSending] = useState(false);
  const { effectiveNumberId } = useConversationInstance(customerPhone || null);

  useEffect(() => {
    let alive = true;
    getShipmentTracking(saleId)
      .then((info) => {
        if (!alive || !info) return;
        setCode(info.trackingCode);
        setRealCode(info.realTrackingCode);
        setIncidents(info.incidents);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [saleId]);

  if (!code) return null;

  const url = publicTrackingUrl(code);
  const labelOf = (type: IncidentType) => INCIDENT_OPTIONS.find((o) => o.value === type)?.label || type;
  const editing = incidents.find((i) => i.id === editingId) || null;
  const incidentLabel = editing ? labelOf(editing.type) : undefined;
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  const copy = async () => {
    await navigator.clipboard.writeText(url);
    toast.success("Link de acompanhamento copiado");
  };

  const copyRealCode = async () => {
    if (!realCode) return;
    await navigator.clipboard.writeText(realCode);
    toast.success("Código real copiado");
  };

  const send = async () => {
    if (!customerPhone) return toast.error("Cliente sem WhatsApp");
    if (!effectiveNumberId) return toast.error("Nenhuma instância de WhatsApp disponível");
    setSending(true);
    try {
      const first = String(customerName || "").trim().split(/\s+/)[0];
      const message = `${first ? `Oi, ${first}! ` : ""}Acompanhe o preparo e o envio do seu pedido por aqui:\n\n${url}`;
      const id = await sendTrackingWhatsApp({ phone: customerPhone, message, numberId: effectiveNumberId });
      if (!id) throw new Error("O provedor não confirmou o envio");
      toast.success("Link enviado no WhatsApp");
    } catch (e: any) {
      toast.error(e?.message || "Erro ao enviar o link", { duration: 8000 });
    } finally {
      setSending(false);
    }
  };

  const persist = async (next: ShipmentIncident[], ok: string) => {
    const saved = await saveShipmentIncidents(saleId, next);
    setIncidents(saved);
    toast.success(ok);
  };

  const add = async (type: IncidentType) => {
    try {
      const id = globalThis.crypto?.randomUUID?.() ?? `${type}-${Date.now()}`;
      await persist([...incidents, { id, type, at: new Date().toISOString() }], "Aviso publicado no acompanhamento");
    } catch (e: any) {
      toast.error(e?.message || "Erro ao salvar o aviso");
    }
  };

  const remove = async (id: string) => {
    try {
      await persist(incidents.filter((i) => i.id !== id), "Aviso removido");
    } catch (e: any) {
      toast.error(e?.message || "Erro ao remover o aviso");
    }
  };

  const openDateEditor = (item: ShipmentIncident) => {
    setEditingId(item.id);
    setIncidentDate(toIncidentInputValue(item.at));
    setDateDialogOpen(true);
  };

  const saveIncidentDate = async () => {
    if (!editing) return;
    setSavingDate(true);
    try {
      const at = incidentInputToIso(incidentDate);
      await persist(
        incidents.map((i) => (i.id === editing.id ? { ...i, at } : i)),
        "Data do aviso atualizada; o rastreio continua ativo",
      );
      setDateDialogOpen(false);
    } catch (e: any) {
      toast.error(e?.message || "Erro ao salvar a data do aviso");
    } finally {
      setSavingDate(false);
    }
  };

  const btn =
    "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-bold uppercase tracking-wide transition-colors";

  return (
    <>
      <span className="inline-flex items-center gap-1 rounded-md border border-sky-400/50 bg-sky-500/10 px-2 py-1 font-mono text-[11px] font-bold text-sky-700 dark:text-sky-300">
        <Truck className="h-3 w-3" /> {code}
      </span>

      {realCode ? (
        <button
          type="button"
          onClick={copyRealCode}
          className={`${btn} border-border bg-muted/60 text-foreground hover:bg-muted`}
          title="Código real interno — não enviar ao cliente"
        >
          <Copy className="h-3 w-3" /> Rastreio real: <span className="font-mono">{realCode}</span>
        </button>
      ) : null}

      <button type="button" onClick={copy} className={`${btn} border-sky-400/50 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300`} title="Copiar o link de acompanhamento">
        <Copy className="h-3 w-3" /> Copiar link
      </button>

      <button type="button" onClick={send} disabled={sending} className={`${btn} border-emerald-400/50 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-60 dark:text-emerald-300`} title="Enviar o link no WhatsApp da conversa">
        {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />} Enviar link
      </button>

      {incidents.map((item) => (
        <DropdownMenu key={item.id}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={`${btn} border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-300`}
              title={`Aviso no acompanhamento desde ${fmt(item.at)}`}
            >
              <AlertTriangle className="h-3 w-3" /> {labelOf(item.type)}
              <span className="font-normal normal-case">· {fmt(item.at)}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="z-[100]">
            <DropdownMenuLabel>{labelOf(item.type)}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => openDateEditor(item)}>
              <CalendarClock className="mr-2 h-4 w-4" /> Alterar data do aviso
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => remove(item.id)}>Remover aviso</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ))}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`${btn} border-amber-400/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300`}
            title="Adicionar um aviso no acompanhamento do cliente"
          >
            <AlertTriangle className="h-3 w-3" /> {incidents.length ? "+ Aviso" : "Aviso"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="z-[100]">
          <DropdownMenuLabel>Adicionar no acompanhamento</DropdownMenuLabel>
          {INCIDENT_OPTIONS.map((o) => (
            <DropdownMenuItem key={o.value} onSelect={() => add(o.value)}>
              {o.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <EmbeddedDialog open={dateDialogOpen} onOpenChange={setDateDialogOpen}>
        <EmbeddedDialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Alterar data do aviso</DialogTitle>
            <DialogDescription>
              Escolha quando “{incidentLabel || "aviso de envio"}” aconteceu. O rastreio dos Correios continua sendo atualizado normalmente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`incident-date-${saleId}`}>Data e hora do problema</Label>
            <Input
              id={`incident-date-${saleId}`}
              type="datetime-local"
              value={incidentDate}
              max={toIncidentInputValue()}
              onChange={(event) => setIncidentDate(event.target.value)}
              disabled={savingDate}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              Pode escolher uma data passada. Eventos mais recentes da transportadora continuam aparecendo depois do aviso.
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDateDialogOpen(false)} disabled={savingDate}>
              Cancelar
            </Button>
            <Button type="button" onClick={saveIncidentDate} disabled={savingDate || !incidentDate}>
              {savingDate ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Salvar data
            </Button>
          </DialogFooter>
        </EmbeddedDialogContent>
      </EmbeddedDialog>
    </>
  );
}
