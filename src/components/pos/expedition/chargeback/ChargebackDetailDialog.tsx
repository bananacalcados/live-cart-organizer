import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Download, Loader2, MessageCircle, RefreshCw, Search, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { POSTaskWhatsAppDialog } from "@/components/pos/POSTaskWhatsAppDialog";
import { ChargebackDisputeSection } from "./ChargebackDisputeSection";
import {
  base64ToBlob, brl, CB_EVENT_LABEL, cbPanelApi, dateBr, deadlineInfo, saveBlob, situationText,
  type CbDetail, type CbDocKind, type CbSaleHit,
} from "@/lib/chargebacks";

const Section = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <section className="rounded-lg border border-border bg-card p-3">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-black uppercase text-foreground">{title}</h3>
      {action}
    </div>
    {children}
  </section>
);
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-[11px] uppercase text-muted-foreground">{label}</dt>
    <dd className="break-words text-sm font-medium text-foreground">{children || "—"}</dd>
  </div>
);
const cpf = (v?: string | null) => {
  const d = String(v || "").replace(/\D/g, "");
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : v || "—";
};
const DEADLINE_CLASS = { late: "text-destructive", urgent: "text-destructive", soon: "text-amber-600 dark:text-amber-400", ok: "text-foreground" } as const;

interface Props {
  id: string; open: boolean; onOpenChange: (open: boolean) => void; storeId?: string;
  onChanged?: () => void;
  /** Quando o vínculo une este registro a um lançamento que já existia, a tela passa a mostrar o que ficou. */
  onReplaced?: (id: string) => void;
}

/** Detalhe do chargeback: tudo é carregado só ao abrir (uma chamada ao servidor). */
export function ChargebackDetailDialog({ id, open, onOpenChange, storeId, onChanged, onReplaced }: Props) {
  const [d, setD] = useState<CbDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [caseInput, setCaseInput] = useState("");
  const [proofNote, setProofNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { setD(await cbPanelApi.detail(id)); } catch (e: any) { setError(e?.message || "Erro ao carregar o chargeback"); }
  }, [id]);
  useEffect(() => { setD(null); setProofNote(null); setCaseInput(""); void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try { await fn(); } catch (e: any) { toast.error(e?.message || "Não foi possível concluir."); } finally { setBusy(null); }
  };
  const download = (kind: CbDocKind) => run(kind, async () => {
    try {
      const f = await cbPanelApi.document(id, kind);
      saveBlob(base64ToBlob(f.base64, f.content_type), f.filename);
      if (f.note) toast.message(f.note);
    } catch (e: any) {
      if (kind === "proof") { setProofNote(e?.message || "Os Correios não devolveram comprovante."); return; }
      throw e;
    }
  });
  const refresh = () => run("refresh", async () => {
    const r = await cbPanelApi.refresh(id);
    toast.success(r.changed ? "Situação atualizada pelo Mercado Pago." : "Nada mudou no Mercado Pago.");
    await load(); onChanged?.();
  });
  const saveCase = () => run("case", async () => {
    await cbPanelApi.setCase(id, caseInput.trim());
    toast.success("Número do caso salvo; prazo e situação atualizados.");
    await load(); onChanged?.();
  });

  const cb = d?.chargeback;
  const deadline = cb && cb.situation === "acao" ? deadlineInfo(cb.documentation_deadline) : null;
  const linked = !!(cb?.pos_sale_id || cb?.order_id);
  const phone = d?.order.customer.phone || cb?.customer_phone || "";

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[92vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-border p-4">
            <DialogTitle className="flex flex-wrap items-center gap-2 text-lg">
              {cb ? cb.customer_name : "Chargeback"}
              {cb?.blocked && (
                <span className="inline-flex items-center gap-1 rounded bg-destructive px-1.5 py-0.5 text-[10px] font-black uppercase text-destructive-foreground">
                  <ShieldAlert className="h-3 w-3" /> Bloqueado
                </span>
              )}
            </DialogTitle>
            <DialogDescription>
              {cb ? `${brl(cb.amount)} · ${dateBr(cb.chargeback_date)} · ${situationText(cb)}` : "Carregando os dados do caso"}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
            {!d && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
            {d && cb && (
              <>
                <Section title="Mercado Pago" action={
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void refresh()}>
                    {busy === "refresh" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}Atualizar agora
                  </Button>
                }>
                  <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <Field label="Situação">{situationText(cb)}</Field>
                    <Field label="Prazo dos documentos">
                      {deadline ? <span className={`font-bold ${DEADLINE_CLASS[deadline.tone]}`}>{deadline.label}</span> : cb.documentation_deadline ? dateBr(cb.documentation_deadline, true) : "não informado"}
                    </Field>
                    <Field label="Nº do caso">{cb.mp_case_id || "não informado"}</Field>
                    <Field label="Nº do pagamento">{cb.mp_payment_id}</Field>
                    <Field label="Motivo informado">{cb.mp_reason || cb.reason}</Field>
                    <Field label="Cobertura do Mercado Pago">{cb.coverage_applied === true ? "Aplicada (valor devolvido)" : cb.coverage_applied === false ? "Não aplicada" : cb.coverage_eligible === true ? "Pode ter cobertura" : cb.coverage_eligible === false ? "Sem cobertura" : "não informado"}</Field>
                    <Field label="Conta">{d.account?.name}</Field>
                    <Field label="Última consulta">{cb.mp_last_synced_at ? dateBr(cb.mp_last_synced_at, true) : "—"}</Field>
                  </dl>
                  {!cb.mp_case_id && (
                    <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
                      <label htmlFor="cb-case" className="text-sm font-bold text-foreground">Nº do caso no Mercado Pago</label>
                      <p className="mb-2 text-xs text-muted-foreground">Sem o número do caso não dá para ver o prazo nem enviar a contestação. Ele aparece no painel do Mercado Pago, em Contestações.</p>
                      <div className="flex flex-wrap gap-2">
                        <Input id="cb-case" inputMode="numeric" value={caseInput} onChange={(e) => setCaseInput(e.target.value.replace(/\D/g, ""))} placeholder="Ex.: 234000062890459000" className="h-10 w-72" />
                        <Button disabled={!!busy || caseInput.trim().length < 5} onClick={() => void saveCase()}>
                          {busy === "case" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salvar e consultar
                        </Button>
                      </div>
                    </div>
                  )}
                </Section>

                {!linked ? (
                  <LinkSale id={id} onLinked={(newId, msg) => { toast.success(msg); onChanged?.(); if (newId !== id) onReplaced?.(newId); else void load(); }} />
                ) : (
                  <Section title="Venda" action={phone ? (
                    <Button size="sm" variant="outline" onClick={() => setChatOpen(true)}><MessageCircle className="mr-2 h-4 w-4" />Abrir conversa</Button>
                  ) : undefined}>
                    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
                      <Field label="Pedido">{d.order.number}</Field>
                      <Field label="Data da compra">{dateBr(d.order.date, true)}</Field>
                      <Field label="Origem">{d.order.origin}</Field>
                      <Field label="Vendedora">{d.order.seller}</Field>
                      <Field label="Valor">{brl(d.order.total)}</Field>
                      <Field label="Forma de pagamento">{[d.order.payment.method, d.order.payment.card_last4 ? `final ${d.order.payment.card_last4}` : ""].filter(Boolean).join(" · ")}</Field>
                      <Field label="CPF">{cpf(d.order.customer.cpf)}</Field>
                      <Field label="Telefone">{d.order.customer.phone}</Field>
                      <div className="col-span-2 md:col-span-4"><Field label="Endereço de entrega">{d.order.address_line}</Field></div>
                    </dl>
                    {d.order.items.length > 0 && (
                      <ul className="mt-3 divide-y divide-border rounded-md border border-border text-sm">
                        {d.order.items.map((it, i) => (
                          <li key={i} className="flex flex-wrap justify-between gap-2 px-3 py-1.5">
                            <span>{it.quantity}x {it.name}{it.variant ? ` — ${it.variant}` : ""}</span>
                            <b>{brl(it.total)}</b>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Section>
                )}

                {linked && (
                  <Section title="Documentos para o Mercado Pago">
                    <div className="flex flex-wrap gap-2">
                      <DocButton label="Pedido do cliente (PDF)" busy={busy === "order"} disabled={!!busy} onClick={() => void download("order")} />
                      <DocButton label={d.invoices.length ? `Nota fiscal nº ${d.invoices[0].numero} (PDF)` : "Nota fiscal"} busy={busy === "danfe"} disabled={!!busy || d.invoices.length === 0} onClick={() => void download("danfe")} />
                      <DocButton label="Rastreio (PDF)" busy={busy === "tracking"} disabled={!!busy || !d.shipment} onClick={() => void download("tracking")} />
                      {d.shipment?.correios_native && (
                        <DocButton label="Comprovante de recebimento" busy={busy === "proof"} disabled={!!busy} onClick={() => void download("proof")} />
                      )}
                    </div>
                    {d.invoices.length === 0 && <p className="mt-2 text-xs text-muted-foreground">Esta venda não tem nota fiscal autorizada no sistema.</p>}
                    {d.shipment ? (
                      <p className="mt-2 text-sm">
                        {d.shipment.pickup ? "Retirada na loja" : `${d.shipment.carrier || "Transportadora"} · ${d.shipment.code || "sem código"}`}
                        {" · "}
                        {d.shipment.delivered_at
                          ? <b className="text-emerald-600 dark:text-emerald-400">Entregue em {dateBr(d.shipment.delivered_at, true)}{d.shipment.delivered_location ? ` — ${d.shipment.delivered_location}` : ""}</b>
                          : <span className="text-muted-foreground">entrega ainda não registrada pela transportadora</span>}
                      </p>
                    ) : <p className="mt-2 text-xs text-muted-foreground">Esta venda não tem envio registrado no sistema.</p>}
                    {d.shipment && !d.shipment.pickup && !d.shipment.correios_native && (
                      <p className="mt-1 text-xs text-muted-foreground">Comprovante assinado só existe para envios pelo contrato dos Correios da loja. Use o PDF de rastreio, que destaca o evento de entrega.</p>
                    )}
                    {proofNote && (
                      <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-foreground">
                        Os Correios não fornecem comprovante assinado pela API para este envio ({proofNote}) Use o PDF de rastreio, que destaca o evento de entrega.
                      </p>
                    )}
                  </Section>
                )}

                {linked && (cb.mp_case_id || cb.mp_payment_id) && (
                  <ChargebackDisputeSection key={`${id}:${d.dispute.status}:${cb.mp_case_id}`} id={id} detail={d} onReload={load} onChanged={onChanged} />
                )}

                <Section title="Bloqueio">
                  {cb.blocked ? (
                    <p className="text-sm">
                      <b className="text-destructive">Cliente bloqueada para novas compras.</b>{" "}
                      {d.ban?.reason ? d.ban.reason : "Bloqueio marcado no lançamento do chargeback."}
                      {d.ban?.banned_at ? ` (${d.ban.banned_by_name || "Sistema"}, ${dateBr(d.ban.banned_at, true)})` : ""}
                    </p>
                  ) : (
                    <p className="text-sm text-muted-foreground">{linked ? "Cliente não está bloqueada por este chargeback." : "Sem venda vinculada, ninguém é bloqueado: o cartão pode ser de outra pessoa."}</p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">Desbloquear continua sendo feito só por administrador, na ficha da cliente.</p>
                </Section>

                <Section title="Histórico do caso">
                  {d.events.length === 0 ? <p className="text-sm text-muted-foreground">Sem registros.</p> : (
                    <ul className="space-y-1.5 text-sm">
                      {d.events.map((e) => (
                        <li key={e.id} className="flex flex-wrap gap-x-2">
                          <span className="text-muted-foreground">{dateBr(e.created_at, true)}</span>
                          <b>{CB_EVENT_LABEL[e.action] || e.action}</b>
                          {(e.from_value || e.to_value) && e.action === "status_changed" && <span className="text-muted-foreground">{e.from_value || "—"} → {e.to_value || "—"}</span>}
                          {e.note && <span>{e.note}</span>}
                          {e.actor_name && <span className="text-muted-foreground">por {e.actor_name}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {chatOpen && storeId && (
        <POSTaskWhatsAppDialog open onOpenChange={setChatOpen} storeId={storeId} customerPhone={phone} />
      )}
    </>
  );
}

function DocButton({ label, busy, disabled, onClick }: { label: string; busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="outline" disabled={disabled} onClick={onClick}>
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}{label}
    </Button>
  );
}

/** Chargeback sem venda: busca no servidor e vincula (aplica o bloqueio automático pela regra da Parte 1). */
function LinkSale({ id, onLinked }: { id: string; onLinked: (id: string, message: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<CbSaleHit[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<CbSaleHit | null>(null);
  const search = async () => {
    setBusy("search"); setConfirm(null);
    try { setRows((await cbPanelApi.searchSales(q.trim())).rows); } catch (e: any) { toast.error(e?.message || "Erro na busca"); } finally { setBusy(null); }
  };
  const link = async (sale: CbSaleHit) => {
    setBusy(sale.id);
    try {
      const r = await cbPanelApi.linkSale(id, sale.id);
      onLinked(r.id, r.merged ? "Venda vinculada. Este registro foi unido ao lançamento que já existia para a venda."
        : r.banned ? "Venda vinculada e cliente bloqueada para novas compras." : "Venda vinculada.");
    } catch (e: any) { toast.error(e?.message || "Não foi possível vincular"); } finally { setBusy(null); }
  };
  return (
    <Section title="Vincular venda">
      <p className="mb-2 text-sm text-muted-foreground">O Mercado Pago não informou de qual venda é este pagamento. Procure a venda por nome, telefone, CPF ou número do pedido.</p>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 3) void search(); }}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome, telefone, CPF ou nº do pedido" aria-label="Buscar venda" className="h-10 w-80" />
        <Button type="submit" disabled={!!busy || q.trim().length < 3}>
          {busy === "search" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}Buscar
        </Button>
      </form>
      {rows && rows.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Nenhuma venda encontrada.</p>}
      {rows && rows.length > 0 && (
        <ul className="mt-3 divide-y divide-border rounded-md border border-border">
          {rows.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0">
                <b>{s.customer_name || "Cliente"}</b> · {brl(s.total)} · {dateBr(s.created_at, true)}
                <span className="block text-xs text-muted-foreground">{[s.payment_method, s.tracking_code, s.customer_phone].filter(Boolean).join(" · ")}</span>
              </span>
              {confirm?.id === s.id ? (
                <span className="flex items-center gap-2">
                  <span className="text-xs font-bold text-destructive">Vincular e bloquear a cliente?</span>
                  <Button size="sm" variant="destructive" disabled={!!busy} onClick={() => void link(s)}>
                    {busy === s.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Confirmar
                  </Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirm(null)}>Cancelar</Button>
                </span>
              ) : (
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setConfirm(s)}>Vincular</Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
