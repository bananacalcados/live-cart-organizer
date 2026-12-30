import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, Copy, History, Loader2, Pencil, Plus, Send, Trash2, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EmbeddedDialog, EmbeddedDialogContent } from "@/components/chat/EmbeddedDialog";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConversationInstance } from "@/hooks/useConversationInstance";
import { sendTrackingWhatsApp } from "@/lib/pos/trackingSend";
import {
  BR_STATES,
  DELIVERY_ATTEMPT_REASONS,
  MANUAL_NOTE_MAX,
  MANUAL_UPDATE_TYPES,
  SHIPPED_METHODS,
  type DeliveryAttemptReason,
  type ManualUpdate,
  type ManualUpdateForm,
  type ManualUpdateType,
  type ShipmentManualState,
  availableManualTypes,
  getShipmentTracking,
  incidentInputToIso,
  manualFormProblem,
  manualPlace,
  manualUpdatePreview,
  publicTrackingUrl,
  shipmentManualAction,
  toIncidentInputValue,
} from "@/lib/shipmentTracking";

interface Props {
  saleId: string;
  customerName?: string | null;
  customerPhone?: string | null;
}

type View = "list" | "form" | "history";

const fmt = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";

const LOG_VERB: Record<string, string> = { criou: "lançou", editou: "editou", apagou: "apagou", confirmou_saida: "confirmou que o pedido saiu" };

const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60";

const emptyForm = (type: ManualUpdateType): ManualUpdateForm => ({ type, at: toIncidentInputValue(), city: "", state: "", reason: "", note: "" });

/**
 * Link de acompanhamento do pedido dentro do modal do cliente (chat do PDV):
 * copiar, enviar no WhatsApp da conversa e lançar atualizações que a cliente vê.
 * Uma consulta ao abrir o pedido; toda gravação passa pela função única do servidor.
 */
export function OrderTrackingLinkActions({ saleId, customerName, customerPhone }: Props) {
  const [state, setState] = useState<ShipmentManualState | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("list");
  const [form, setForm] = useState<ManualUpdateForm>(emptyForm("atraso_separacao"));
  const [editing, setEditing] = useState<ManualUpdate | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [leftStore, setLeftStore] = useState(false);
  const [method, setMethod] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const { effectiveNumberId } = useConversationInstance(customerPhone || null);

  useEffect(() => {
    let alive = true;
    shipmentManualAction(saleId, "get")
      .then((next) => {
        if (alive) setState(next);
      })
      .catch(async () => {
        // Sem acesso à função (ou falha): mantém o link para copiar e enviar, sem edição.
        const info = await getShipmentTracking(saleId).catch(() => null);
        if (!alive || !info) return;
        setReadOnly(true);
        setState({
          shipment_id: "", tracking_code: info.trackingCode, real_tracking_code: info.realTrackingCode, fulfillment: info.fulfillment,
          has_code: !!info.realTrackingCode, cancelled: false, confirmed: false, released: !!info.realTrackingCode, block_reason: null,
          shipped_confirmation: null, updates: info.incidents as ManualUpdate[], cities: [], log: [],
        });
      });
    return () => {
      alive = false;
    };
  }, [saleId]);

  const updates = useMemo(() => state?.updates ?? [], [state]);
  const released = !!state?.released;
  const types = useMemo(() => availableManualTypes(released, editing?.type), [released, editing]);
  const def = MANUAL_UPDATE_TYPES[form.type];
  const showPlace = !!def && def.group === "saiu" && released;
  const problem = manualFormProblem(form, released, new Date(), editing?.type);
  const preview = manualUpdatePreview(form, showPlace);
  const noteLength = String(form.note || "").length;

  if (!state?.tracking_code) return null;

  const code = state.tracking_code;
  const realCode = state.real_tracking_code;
  const url = publicTrackingUrl(code);
  const latest = updates[updates.length - 1];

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

  const run = async (action: "add" | "edit" | "delete" | "confirm_shipped", payload: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try {
      const next = await shipmentManualAction(saleId, action, payload);
      if (next) setState(next);
      toast.success(ok);
      return true;
    } catch (e: any) {
      toast.error(e?.message || "Não foi possível salvar", { duration: 8000 });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openNew = () => {
    setEditing(null);
    setForm(emptyForm("atraso_separacao"));
    setLeftStore(false);
    setView("form");
    setOpen(true);
  };

  const openList = () => {
    setConfirmDelete(null);
    setView("list");
    setOpen(true);
  };

  const openEdit = (item: ManualUpdate) => {
    setEditing(item);
    setForm({
      id: item.id, type: item.type, at: toIncidentInputValue(item.at), city: item.city || "", state: item.state || "",
      reason: (item.reason as DeliveryAttemptReason) || "", note: item.note || "",
    });
    setView("form");
  };

  const save = async () => {
    if (problem) return toast.error(problem);
    let at: string;
    try {
      at = incidentInputToIso(form.at);
    } catch (e: any) {
      return toast.error(e?.message || "Data inválida");
    }
    const payload = {
      id: editing?.id, type: form.type, at,
      city: showPlace ? String(form.city || "").trim() : "",
      state: showPlace ? form.state || "" : "",
      reason: form.type === "tentativa_entrega" ? form.reason : "",
      note: String(form.note || "").trim(),
    };
    const done = await run(editing ? "edit" : "add", payload, editing ? "Atualização corrigida" : "Atualização publicada no acompanhamento");
    if (done) {
      setEditing(null);
      setView("list");
    }
  };

  const remove = async (id: string) => {
    const done = await run("delete", { id }, "Atualização apagada");
    if (done) setConfirmDelete(null);
  };

  const confirmShipped = async () => {
    if (!method) return toast.error("Escolha como o pedido foi enviado");
    await run("confirm_shipped", { method }, "Saída da loja confirmada");
  };

  const pickCity = (value: string) => {
    const hit = state.cities.find((c) => c.city.toLowerCase() === value.trim().toLowerCase());
    setForm((f) => ({ ...f, city: value, state: hit?.state || f.state }));
  };

  const btn =
    "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-bold uppercase tracking-wide transition-colors";

  const placeOf = (item: ManualUpdate) => manualPlace(item.city, item.state);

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

      {latest ? (
        <button
          type="button"
          onClick={openList}
          className={`${btn} max-w-full border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-300`}
          title="Ver, corrigir ou apagar as atualizações que a cliente vê"
          aria-label={`Atualizações do acompanhamento: ${updates.length}`}
        >
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span className="truncate">{MANUAL_UPDATE_TYPES[latest.type]?.label}</span>
          <span className="shrink-0 font-normal normal-case">· {fmt(latest.at)}</span>
          {updates.length > 1 ? <span className="shrink-0 rounded bg-amber-600/20 px-1">+{updates.length - 1}</span> : null}
        </button>
      ) : null}

      {!readOnly ? (
        <button
          type="button"
          onClick={openNew}
          className={`${btn} border-amber-400/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300`}
          title="Lançar uma atualização no acompanhamento que a cliente vê"
        >
          <Plus className="h-3 w-3" /> Atualização
        </button>
      ) : null}

      <EmbeddedDialog open={open} onOpenChange={setOpen}>
        <EmbeddedDialogContent className="flex max-h-[90vh] flex-col gap-3 sm:max-w-lg">
          {view === "list" && (
            <>
              <DialogHeader>
                <DialogTitle>Atualizações do acompanhamento</DialogTitle>
                <DialogDescription>A cliente vê cada uma destas linhas no link do pedido, na ordem da data.</DialogDescription>
              </DialogHeader>
              <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1" aria-label="Atualizações lançadas">
                {updates.length === 0 && <li className="text-sm text-muted-foreground">Nenhuma atualização lançada.</li>}
                {[...updates].reverse().map((item) => (
                  <li key={item.id} className="rounded-md border bg-card p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-foreground">{MANUAL_UPDATE_TYPES[item.type]?.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {[placeOf(item), fmt(item.at)].filter(Boolean).join(" — ")}
                          {item.reason ? ` · ${DELIVERY_ATTEMPT_REASONS[item.reason]?.label}` : ""}
                        </p>
                        {item.note ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{item.note}</p> : null}
                        {item.created_by_name || item.updated_by_name ? (
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            {item.created_by_name ? `Lançada por ${item.created_by_name} em ${fmt(item.created_at)}` : "Aviso antigo"}
                            {item.updated_by_name ? ` · corrigida por ${item.updated_by_name} em ${fmt(item.updated_at)}` : ""}
                          </p>
                        ) : null}
                      </div>
                      {!readOnly && (
                        <div className="flex shrink-0 gap-1">
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={() => openEdit(item)} aria-label={`Editar ${MANUAL_UPDATE_TYPES[item.type]?.label} de ${fmt(item.at)}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive" onClick={() => setConfirmDelete(item.id)} aria-label={`Apagar ${MANUAL_UPDATE_TYPES[item.type]?.label} de ${fmt(item.at)}`}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                    {confirmDelete === item.id && (
                      <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t pt-2">
                        <span className="mr-auto text-xs text-muted-foreground">Apagar? A cliente deixa de ver esta linha.</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => setConfirmDelete(null)} disabled={busy}>Não</Button>
                        <Button type="button" size="sm" variant="destructive" onClick={() => remove(item.id)} disabled={busy}>
                          {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null} Apagar
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <DialogFooter className="gap-2 sm:justify-between">
                <Button type="button" variant="ghost" onClick={() => setView("history")}>
                  <History className="mr-2 h-4 w-4" /> Histórico
                </Button>
                {!readOnly && (
                  <Button type="button" onClick={openNew}>
                    <Plus className="mr-2 h-4 w-4" /> Nova atualização
                  </Button>
                )}
              </DialogFooter>
            </>
          )}

          {view === "history" && (
            <>
              <DialogHeader>
                <DialogTitle>Histórico das atualizações</DialogTitle>
                <DialogDescription>Quem lançou, corrigiu e apagou. Só a equipe vê; a cliente nunca vê nomes.</DialogDescription>
              </DialogHeader>
              <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1 text-sm">
                {state.log.length === 0 && <li className="text-muted-foreground">Nada registrado ainda.</li>}
                {state.log.map((l) => (
                  <li key={l.id} className="border-b py-1.5 last:border-0">
                    <span className="font-semibold">{l.actor_name}</span> {LOG_VERB[l.action] || l.action}
                    {l.action === "confirmou_saida"
                      ? ` (${SHIPPED_METHODS[l.method || ""] || l.method})`
                      : ` “${MANUAL_UPDATE_TYPES[l.type as ManualUpdateType]?.label || l.type}”${l.city ? ` em ${l.city}` : ""}`}
                    <span className="text-xs text-muted-foreground"> · {fmt(l.at)}</span>
                  </li>
                ))}
              </ul>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setView("list")}>
                  <ArrowLeft className="mr-2 h-4 w-4" /> Voltar
                </Button>
              </DialogFooter>
            </>
          )}

          {view === "form" && (
            <>
              <DialogHeader>
                <DialogTitle>{editing ? "Corrigir atualização" : "Nova atualização"}</DialogTitle>
                <DialogDescription>Aparece no link de acompanhamento que a cliente abre. Não muda etapa, entrega nem o rastreio.</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                {!released && (
                  <div className="space-y-2 rounded-md border border-amber-400/50 bg-amber-500/10 p-3 text-sm">
                    {state.block_reason === "cancelada" ? (
                      <p>Venda cancelada e sem código de rastreio: só dá para lançar avisos gerais.</p>
                    ) : (
                      <>
                        <p>Este pedido não tem código de rastreio, então só aparecem os avisos de antes do envio.</p>
                        <label className="flex items-center gap-2 font-medium">
                          <input type="checkbox" className="h-4 w-4" checked={leftStore} onChange={(e) => setLeftStore(e.target.checked)} disabled={busy} />
                          Este pedido já saiu da loja
                        </label>
                        {leftStore && (
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <select className={selectClass} value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Como foi enviado" disabled={busy}>
                              <option value="">Como foi enviado?</option>
                              {Object.entries(SHIPPED_METHODS).map(([value, label]) => (
                                <option key={value} value={value}>{label}</option>
                              ))}
                            </select>
                            <Button type="button" onClick={confirmShipped} disabled={busy || !method}>
                              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Confirmar saída
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                {released && !state.has_code && state.shipped_confirmation && (
                  <p className="text-xs text-muted-foreground">
                    Saída confirmada por {state.shipped_confirmation.by_name} em {fmt(state.shipped_confirmation.at)} ({SHIPPED_METHODS[state.shipped_confirmation.method] || state.shipped_confirmation.method}).
                  </p>
                )}

                <div className="space-y-1">
                  <Label htmlFor={`upd-type-${saleId}`}>O que aconteceu</Label>
                  <select
                    id={`upd-type-${saleId}`}
                    className={selectClass}
                    value={form.type}
                    disabled={busy}
                    onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as ManualUpdateType }))}
                  >
                    {types.some((t) => MANUAL_UPDATE_TYPES[t].group === "saiu") && (
                      <optgroup label="Pedido já saiu da loja">
                        {types.filter((t) => MANUAL_UPDATE_TYPES[t].group === "saiu").map((t) => (
                          <option key={t} value={t}>{MANUAL_UPDATE_TYPES[t].label}</option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Qualquer situação">
                      {types.filter((t) => MANUAL_UPDATE_TYPES[t].group === "geral").map((t) => (
                        <option key={t} value={t}>{MANUAL_UPDATE_TYPES[t].label}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {form.type === "tentativa_entrega" && (
                  <div className="space-y-1">
                    <Label htmlFor={`upd-reason-${saleId}`}>Motivo</Label>
                    <select id={`upd-reason-${saleId}`} className={selectClass} value={form.reason || ""} disabled={busy}
                      onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value as DeliveryAttemptReason }))}>
                      <option value="">Escolha o motivo</option>
                      {Object.entries(DELIVERY_ATTEMPT_REASONS).map(([value, r]) => (
                        <option key={value} value={value}>{r.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                {showPlace && (
                  <div className="grid grid-cols-[1fr_5.5rem] gap-2">
                    <div className="space-y-1">
                      <Label htmlFor={`upd-city-${saleId}`}>Cidade{def.cityRequired ? "" : " (opcional)"}</Label>
                      <Input id={`upd-city-${saleId}`} list={`upd-cities-${saleId}`} value={form.city || ""} maxLength={80} disabled={busy}
                        onChange={(e) => pickCity(e.target.value)} placeholder="Digite ou escolha" autoComplete="off" />
                      <datalist id={`upd-cities-${saleId}`}>
                        {state.cities.map((c) => (
                          <option key={`${c.city}-${c.state || ""}`} value={c.city}>{c.state || ""}</option>
                        ))}
                      </datalist>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`upd-uf-${saleId}`}>UF</Label>
                      <select id={`upd-uf-${saleId}`} className={selectClass} value={form.state || ""} disabled={busy}
                        onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))}>
                        <option value="">—</option>
                        {BR_STATES.map((uf) => (
                          <option key={uf} value={uf}>{uf}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <Label htmlFor={`upd-date-${saleId}`}>Data e hora</Label>
                  <Input id={`upd-date-${saleId}`} type="datetime-local" value={form.at} max={toIncidentInputValue()} disabled={busy}
                    onChange={(e) => setForm((f) => ({ ...f, at: e.target.value }))} />
                  <p className="text-xs text-muted-foreground">Pode ser uma data que já passou. Data futura não é aceita.</p>
                </div>

                <div className="space-y-1">
                  <Label htmlFor={`upd-note-${saleId}`}>Observação (opcional)</Label>
                  <Textarea id={`upd-note-${saleId}`} value={form.note || ""} maxLength={MANUAL_NOTE_MAX} rows={3} disabled={busy}
                    onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
                  <p className="flex justify-between gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                    <span>Atenção: a CLIENTE VÊ este texto no link do pedido.</span>
                    <span className="shrink-0 font-normal text-muted-foreground">{noteLength}/{MANUAL_NOTE_MAX}</span>
                  </p>
                </div>

                {preview && (
                  <div className="rounded-md border bg-muted/40 p-3" aria-label="Como a cliente vai ver">
                    <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Como a cliente vai ver</p>
                    <p className="text-sm font-semibold text-primary">{preview.title}</p>
                    <p className="text-sm text-muted-foreground">{preview.detail}</p>
                    {preview.note ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{preview.note}</p> : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {[manualPlace(preview.city, preview.state), fmt(preview.at)].filter(Boolean).join(" — ")} · Atualizado pela loja
                    </p>
                  </div>
                )}
              </div>
              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" onClick={() => (updates.length ? setView("list") : setOpen(false))} disabled={busy}>
                  {updates.length ? "Voltar" : "Cancelar"}
                </Button>
                <Button type="button" onClick={save} disabled={busy || !!problem} title={problem || undefined}>
                  {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  {editing ? "Salvar correção" : "Publicar atualização"}
                </Button>
              </DialogFooter>
              {problem ? <p className="text-right text-xs text-destructive">{problem}</p> : null}
            </>
          )}
        </EmbeddedDialogContent>
      </EmbeddedDialog>
    </>
  );
}
