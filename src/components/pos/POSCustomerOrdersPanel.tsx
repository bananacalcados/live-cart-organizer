import { toast } from "sonner";
import { useSaleExchanges } from "@/hooks/useSaleExchanges";
import { exchangeBadgeLabel, isOpenExchange, replacementShipmentLine, reverseTrackingLine, type SaleExchange } from "@/lib/chat/saleExchanges";
import { publicTrackingUrl } from "@/lib/shipmentTracking";
import { type ShipmentPackage, loadShipmentPackages, nextPackageLabel, packageDay, packageItemsText, packagesForOrder, remainingFromPackages } from "@/lib/pos/salePackages";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchRefundBadges, type RefundBadge } from "@/lib/refunds";
import { RefundSourceBadges } from "@/components/refunds/RefundSourceBadges";
import { POSVoucherPanel } from "@/components/pos/POSVoucherPanel";
import { POSCashbackPanel } from "@/components/pos/POSCashbackPanel";
import type { VoucherWriteResult } from "@/lib/vouchers";
import { useCanRefund } from "@/hooks/useCanRefund";
import { AlertTriangle, Coins, CreditCard, Mail, MapPin, Package, Phone, ShoppingBag, Truck, User } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface POSCustomerOrder {
  id: string;
  orderName?: string;
  status?: string;
  trackingCode?: string;
  issuerCnpj?: string;
  totalPrice?: number;
  createdAt?: string;
  storeName?: string;
  channelLabel?: string;
  modality?: "Presencial" | "Online";
  kind?: "pos_sale" | "expedition";
  /** "paid" = pagamento confirmado, "unpaid" = sem pagamento (checkout/pedido em aberto) */
  paymentState?: "paid" | "unpaid" | "refunded" | "unknown";
  /** Tem pagamento do Mercado Pago vinculado (habilita o botão Estorno). */
  hasMpPayment?: boolean;
  mpPaymentError?: string;
  shipped?: boolean;
  items?: { id?: string; name: string; variant?: string; size?: string; quantity?: number }[];
}

export interface POSCustomerPanelData {
  name?: string;
  instagram?: string;
  tags?: string[];
  cpf?: string;
  address?: string;
  email?: string;
  cashback?: {
    totalAvailable: number;
    count: number;
    couponCode: string;
    amount: number;
    minPurchase: number;
    generatedAt: string;
    expiresAt: string;
  };
  orders: POSCustomerOrder[];
}

interface Props {
  phone: string;
  customerName?: string;
  photoUrl?: string;
  data: POSCustomerPanelData | null;
  statusLabels: Record<string, string>;
  riskBadges?: ReactNode;
  liveOrderPanel?: ReactNode;
  renderOrderActions: (order: POSCustomerOrder) => ReactNode;
  /** Ações extras para pedidos ainda não pagos (ex.: pré-selecionar parcelas do link). */
  renderUnpaidActions?: (order: POSCustomerOrder) => ReactNode;
  onVoucherChanged?: (saleId: string, result: VoucherWriteResult) => void;
  /** Conversa do Instagram ligada a cliente que já comprou (pelo @). */
  igLink?: {
    chosen: { phone: string; name?: string; confirmed: boolean } | null;
    candidates: { phone: string; name?: string; instagram?: string; confirmed: boolean }[];
    onConfirm: (phone: string) => void;
    onReject: (phone: string) => void;
    onOpenWhatsApp: (phone: string) => void;
  };
}

const initials = (name?: string) =>
  name ? name.split(" ").map((word) => word[0]).join("").slice(0, 2).toUpperCase() : "?";

export function POSCustomerOrdersPanel({
  phone,
  customerName,
  photoUrl,
  data,
  statusLabels,
  riskBadges,
  liveOrderPanel,
  renderOrderActions,
  renderUnpaidActions,
  onVoucherChanged,
  igLink,
}: Props) {
  const paidOrders = (data?.orders || []).filter((order) => order.paymentState === "paid");
  const refundedOrders = (data?.orders || []).filter((order) => order.paymentState === "refunded");
  const unpaidOrders = (data?.orders || []).filter((order) => order.paymentState === "unpaid");
  const unpaidCount = unpaidOrders.length;
  const canRefund = useCanRefund();
  // Trocas/devoluções dos pedidos exibidos: 1 leitura ao abrir (rastreio reverso sob demanda, cache 30 min).
  const saleExchanges = useSaleExchanges((data?.orders || []).filter((o) => o.kind === "pos_sale").map((o) => o.id));
  // Selos de estorno: UMA chamada em lote para os ids exibidos (pedido↔venda vinculados inclusos).
  const idsKey = useMemo(() => (data?.orders || []).map((o) => o.id).sort().join(","), [data?.orders]);
  const [refundBadges, setRefundBadges] = useState<RefundBadge[]>([]);
  useEffect(() => {
    let alive = true;
    if (!idsKey) { setRefundBadges((p) => (p.length ? [] : p)); return; }
    void fetchRefundBadges(idsKey.split(",")).then((rows) => { if (alive) setRefundBadges(rows); });
    return () => { alive = false; };
  }, [idsKey]);
  const badgesFor = (id: string) => refundBadges.filter((b) => b.display_id === id);
  // Pacotes de cada venda (envio em mais de um pacote): UMA chamada para todas as vendas exibidas.
  const saleIdsKey = useMemo(() => (data?.orders || []).filter((o) => o.kind === "pos_sale").map((o) => o.id).sort().join(","), [data?.orders]);
  const [shipments, setShipments] = useState<{ bySale: Record<string, ShipmentPackage[]>; failed: boolean }>({ bySale: {}, failed: false });
  useEffect(() => {
    let alive = true;
    if (!saleIdsKey) { setShipments((p) => (Object.keys(p.bySale).length || p.failed ? { bySale: {}, failed: false } : p)); return; }
    loadShipmentPackages(saleIdsKey.split(","))
      .then((bySale) => { if (alive) setShipments({ bySale, failed: false }); })
      .catch(() => { if (alive) setShipments({ bySale: {}, failed: true }); });
    return () => { alive = false; };
  }, [saleIdsKey]);
  const shipmentProps = (order: POSCustomerOrder) => ({ packages: shipments.bySale[order.id], packagesFailed: shipments.failed && order.kind === "pos_sale" });

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="shrink-0 border-b bg-primary/5 px-4 py-3">
        <div className="flex items-center gap-3">
          <Avatar className="h-10 w-10">
            {photoUrl ? <AvatarImage src={photoUrl} /> : null}
            <AvatarFallback className="bg-primary/15 font-bold text-primary">
              {initials(customerName || data?.name || phone)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold">{customerName || data?.name || "Cliente"}</p>
            <p className="truncate text-xs text-muted-foreground">{data?.instagram ? `@${data.instagram}` : phone}</p>
          </div>
          {riskBadges}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {liveOrderPanel}

        {igLink ? (
          <div className="rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
            {igLink.chosen ? (
              <>
                <p className="font-bold text-primary">Cliente da live{igLink.chosen.confirmed ? " · vínculo confirmado" : ""}</p>
                <p className="mt-0.5">{igLink.chosen.name || "Cliente"} · WhatsApp {igLink.chosen.phone}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => igLink.onOpenWhatsApp(igLink.chosen!.phone)}>Abrir conversa no WhatsApp</Button>
                  {!igLink.chosen.confirmed ? <Button size="sm" variant="outline" onClick={() => igLink.onConfirm(igLink.chosen!.phone)}>Confirmar</Button> : null}
                  <Button size="sm" variant="ghost" onClick={() => igLink.onReject(igLink.chosen!.phone)}>Não é essa pessoa</Button>
                </div>
              </>
            ) : (
              <>
                <p className="font-bold text-primary">Mais de um cliente com este @ — escolha:</p>
                <div className="mt-2 space-y-1.5">
                  {igLink.candidates.map((c) => (
                    <div key={c.phone} className="flex items-center justify-between gap-2">
                      <span className="truncate">{c.name || "Cliente"} · {c.phone}</span>
                      <span className="flex gap-1">
                        <Button size="sm" variant="outline" onClick={() => igLink.onConfirm(c.phone)}>É esta</Button>
                        <Button size="sm" variant="ghost" onClick={() => igLink.onReject(c.phone)}>Não</Button>
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Info icon={<Phone className="h-4 w-4" />} label="WhatsApp" value={igLink?.chosen?.phone || phone} />
          <Info icon={<CreditCard className="h-4 w-4" />} label="CPF" value={data?.cpf || "Não informado"} />
          {data?.email ? <Info icon={<Mail className="h-4 w-4" />} label="E-mail" value={data.email} /> : null}
          <Info className="sm:col-span-2" icon={<MapPin className="h-4 w-4" />} label="Endereço" value={data?.address || "Não informado"} />
        </div>

        {data?.cashback && data.cashback.totalAvailable > 0 ? (
          <div className="rounded-lg border border-emerald-400/40 bg-emerald-500/10 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-700 dark:text-emerald-400">
                <Coins className="h-4 w-4" /> Cashback disponível
              </div>
              <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                R$ {data.cashback.totalAvailable.toFixed(2).replace(".", ",")}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Detail label="Código" value={data.cashback.couponCode} mono />
              <Detail label="Compra mínima" value={`R$ ${data.cashback.minPurchase.toFixed(2).replace(".", ",")}`} />
              <Detail label="Gerado em" value={new Date(data.cashback.generatedAt).toLocaleDateString("pt-BR")} />
              <Detail label="Válido até" value={new Date(data.cashback.expiresAt).toLocaleDateString("pt-BR")} />
            </div>
          </div>
        ) : null}

        <POSCashbackPanel
          phone={igLink?.chosen?.phone || phone}
          sales={unpaidOrders.filter((order) => order.kind === "pos_sale").map((order) => ({
            id: order.id,
            label: `${order.orderName || "Venda"}${order.createdAt ? ` · ${new Date(order.createdAt).toLocaleDateString("pt-BR")}` : ""}`,
            total: Number(order.totalPrice || 0),
          }))}
          onChanged={(saleId, r) => onVoucherChanged?.(saleId, { voucher_id: null, voucher_amount: 0, discount_type: "fixed", discount_value: 0, total: r.total })}
        />

        <POSVoucherPanel
          phone={igLink?.chosen?.phone || phone}
          sales={unpaidOrders.filter((order) => order.kind === "pos_sale").map((order) => ({
            id: order.id,
            label: `${order.orderName || "Venda"}${order.createdAt ? ` · ${new Date(order.createdAt).toLocaleDateString("pt-BR")}` : ""}`,
            total: Number(order.totalPrice || 0),
          }))}
          onChanged={onVoucherChanged}
        />

        {data?.tags?.length ? (
          <div className="flex flex-wrap gap-1.5">
            {data.tags.map((tag) => <Badge key={tag} variant="secondary">{tag}</Badge>)}
          </div>
        ) : null}

        <section>
          <div className="mb-3 flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-pos-orange" />
            <h3 className="text-sm font-bold">Pedidos pagos {paidOrders.length ? `(${paidOrders.length})` : ""}</h3>
          </div>
          {unpaidCount > 0 ? (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-bold text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {unpaidCount === 1
                ? "1 pedido sem pagamento confirmado"
                : `${unpaidCount} pedido(s) não pago(s) estão listados abaixo e não entram nas ações`}
            </div>
          ) : null}
          {paidOrders.length ? (
            <div className="space-y-2">
              {paidOrders.map((order) => (
                <OrderCard key={order.id} order={order} statusLabels={statusLabels} renderOrderActions={renderOrderActions} refundBadges={badgesFor(order.id)} exchanges={saleExchanges.bySale.get(order.id)} canRefund={canRefund} {...shipmentProps(order)} />
              ))}
            </div>
          ) : refundedOrders.length ? null : (
            <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">Nenhum pedido pago encontrado para este cliente.</p>
          )}

          {refundedOrders.length ? (
            <div className="mt-2 space-y-2">
              {refundedOrders.map((order) => (
                <OrderCard key={order.id} order={order} statusLabels={statusLabels} renderOrderActions={renderOrderActions} renderUnpaidActions={renderUnpaidActions} refundBadges={badgesFor(order.id)} exchanges={saleExchanges.bySale.get(order.id)} canRefund={canRefund} {...shipmentProps(order)} />
              ))}
            </div>
          ) : null}

          {unpaidCount > 0 ? (
            <div className="mt-6">
              <div className="mb-3 flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                <h3 className="text-sm font-bold text-muted-foreground">Não pagos / checkout em aberto {unpaidOrders.length ? `(${unpaidOrders.length})` : ""}</h3>
              </div>
              <div className="space-y-2 opacity-90">
                {unpaidOrders.map((order) => (
                  <OrderCard key={order.id} order={order} statusLabels={statusLabels} renderOrderActions={renderOrderActions} renderUnpaidActions={renderUnpaidActions} refundBadges={badgesFor(order.id)} exchanges={saleExchanges.bySale.get(order.id)} canRefund={canRefund} {...shipmentProps(order)} />
                ))}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function ExchangeLine({ e }: { e: SaleExchange }) {
  const tracking = reverseTrackingLine(e);
  const replacement = replacementShipmentLine(e);
  const copy = (text: string, ok: string) => void navigator.clipboard.writeText(text).then(() => toast.success(ok));
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p>
        <span className="font-semibold text-foreground">{e.codigo || "Troca"}</span> · {exchangeBadgeLabel(e)}
        {e.reverse_code ? <> · postagem da cliente <button type="button" className="font-mono underline" onClick={() => copy(e.reverse_code || "", "Código copiado")}>{e.reverse_code}</button>{e.valid_until ? ` (válido até ${e.valid_until.split("-").reverse().join("/")})` : ""}</> : null}
        {tracking ? <> · <strong>{tracking}</strong></> : null}
      </p>
      {replacement ? (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <strong className={e.replacement_shipped_at ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>{replacement}</strong>
          {e.replacement_public_code ? (
            <button type="button" className="rounded border border-sky-400/50 bg-sky-500/10 px-1.5 py-0.5 font-mono font-bold text-sky-700 dark:text-sky-300" title="Copiar o link de acompanhamento do novo par" onClick={() => copy(publicTrackingUrl(e.replacement_public_code || ""), "Link de acompanhamento do novo par copiado")}>
              {e.replacement_public_code} · copiar link
            </button>
          ) : null}
          {e.replacement_real_code ? (
            <button type="button" className="rounded border bg-muted/60 px-1.5 py-0.5 text-foreground" title="Código real interno — não enviar ao cliente" onClick={() => copy(e.replacement_real_code || "", "Código real copiado")}>
              rastreio real{e.replacement_carrier ? ` (${e.replacement_carrier})` : ""}: <span className="font-mono">{e.replacement_real_code}</span>
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function OrderCard({
  order,
  statusLabels,
  renderOrderActions,
  renderUnpaidActions,
  refundBadges = [],
  exchanges = [],
  canRefund = false,
  packages = [],
  packagesFailed = false,
}: {
  /** Pacotes do envio desta venda (vazio = saiu de uma vez ou ainda não saiu). */
  packages?: ShipmentPackage[];
  packagesFailed?: boolean;
  exchanges?: SaleExchange[];
  refundBadges?: RefundBadge[];
  canRefund?: boolean;
  order: POSCustomerOrder;
  statusLabels: Record<string, string>;
  renderOrderActions: (order: POSCustomerOrder) => ReactNode;
  renderUnpaidActions?: (order: POSCustomerOrder) => ReactNode;
}) {
  return (
    <div
      className={`rounded-lg border bg-card p-3 shadow-sm ${order.paymentState === "unpaid" ? "border-destructive/40 bg-destructive/5" : order.paymentState === "refunded" ? "border-2 border-yellow-500 bg-yellow-100 dark:bg-yellow-900/40" : ""}`}
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-pos-orange/15 text-pos-orange">
          <Package className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-bold">{order.orderName || "—"}</span>
            {order.paymentState === "unpaid" ? (
              <Badge className="bg-destructive text-[10px] font-bold text-destructive-foreground hover:bg-destructive">NÃO PAGO</Badge>
            ) : order.paymentState === "refunded" ? (
              <Badge className="bg-yellow-500 text-[10px] font-bold text-black hover:bg-yellow-500">PAGO · CANCELADO - ESTORNO</Badge>
            ) : order.paymentState === "paid" ? (
              <Badge className="bg-emerald-600 text-[10px] font-bold text-white hover:bg-emerald-600">PAGO</Badge>
            ) : null}
            <Badge variant="outline" className="text-[10px]">{statusLabels[order.status || ""] || order.status}</Badge>
            {order.modality ? <Badge variant="secondary" className="text-[10px]">{order.modality}</Badge> : null}
            {exchanges.filter(isOpenExchange).map((e) => <Badge key={e.id} className="bg-violet-600 text-[10px] font-bold text-white hover:bg-violet-600">{exchangeBadgeLabel(e)}</Badge>)}
            {order.paymentState === "unpaid" ? (
              <Badge variant="outline" className="border-destructive/40 text-[10px] text-destructive">
                {order.shipped ? "Enviado sem pagamento" : "Não enviado"}
              </Badge>
            ) : null}
          </div>
          {exchanges.map((e) => <ExchangeLine key={e.id} e={e} />)}
          {order.createdAt ? <p className="text-xs text-muted-foreground">{new Date(order.createdAt).toLocaleString("pt-BR")}{order.storeName ? ` · ${order.storeName}` : ""}</p> : null}
          {order.issuerCnpj ? <p className="text-xs text-muted-foreground">CNPJ emissor: <span className="font-mono">{order.issuerCnpj}</span></p> : null}
          {order.items?.length ? (
            <ul className="space-y-0.5">
              {order.items.map((item, index) => (
                <li key={index} className="flex items-start gap-1 text-xs text-foreground/80">
                  <span className="text-pos-orange">•</span>
                  <span>{item.quantity && item.quantity > 1 ? `${item.quantity}x ` : ""}{item.name}{item.variant ? ` — ${item.variant}` : ""}{item.size ? ` (${item.size})` : ""}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <RefundSourceBadges badges={refundBadges} canRefund={canRefund} />
          <OrderShipments order={order} packages={packages} failed={packagesFailed} />
          {order.paymentState === "unpaid" ? (
            <p className="text-[11px] font-semibold text-destructive">
              Sem pagamento confirmado — trocas, devoluções e chargeback indisponíveis.
            </p>
          ) : null}
          {order.paymentState === "unpaid" || order.paymentState === "refunded" ? (
            renderUnpaidActions?.(order) ?? null
          ) : (
            renderOrderActions(order)
          )}
        </div>
        {order.totalPrice != null ? (
          <span className={`whitespace-nowrap font-bold ${order.paymentState === "unpaid" ? "text-muted-foreground line-through" : order.paymentState === "refunded" ? "text-yellow-800 dark:text-yellow-200 line-through" : "text-emerald-600"}`}>
            R$ {order.totalPrice.toFixed(2)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Rastreio do pedido: um código só, ou um por pacote quando o pedido saiu em mais de um envio. */
function OrderShipments({ order, packages, failed }: { order: POSCustomerOrder; packages: ShipmentPackage[]; failed: boolean }) {
  const ids = (order.items || []).map((item) => item.id).filter(Boolean) as string[];
  const own = packagesForOrder(packages, ids);
  const copy = (code: string) => void navigator.clipboard.writeText(code).then(() => toast.success("Código copiado"));
  if (!own.length) {
    if (!order.trackingCode && !failed) return null;
    return (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        {order.trackingCode ? <p className="flex items-center gap-1"><Truck className="h-3 w-3" />{order.trackingCode}</p> : null}
        {failed ? <p className="font-semibold text-amber-700 dark:text-amber-400">Não deu para conferir se este pedido tem mais de um pacote. Feche e abra de novo.</p> : null}
      </div>
    );
  }
  const remaining = ids.length
    ? remainingFromPackages((order.items || []).filter((item) => item.id).map((item) => ({ id: item.id as string, product_name: item.name, size: item.size, quantity: item.quantity ?? 1 })), own)
    : [];
  return (
    <section aria-label="Pacotes deste pedido" className="space-y-1 rounded-md border border-sky-400/40 bg-sky-500/5 p-2 text-xs">
      <p className="flex items-center gap-1 font-bold text-foreground"><Truck className="h-3 w-3" />{own.length > 1 || remaining.length ? "Pedido em mais de um pacote — cada um com seu rastreio" : "Pacote deste pedido"}</p>
      {own.map((pkg) => (
        <div key={pkg.seq} className="space-y-0.5">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <strong className="text-foreground">{pkg.label}</strong>
            <span className="text-muted-foreground">· enviado em {packageDay(pkg.shippedAt)}{pkg.carrier ? ` · ${pkg.carrier}` : ""}</span>
            {pkg.code ? (
              <button type="button" className="rounded border bg-muted/60 px-1.5 py-0.5 font-mono font-bold text-foreground" title="Copiar o código de rastreio deste pacote" onClick={() => copy(pkg.code || "")}>{pkg.code}</button>
            ) : <span className="text-muted-foreground">sem código de rastreio</span>}
          </p>
          <p className="text-muted-foreground">{packageItemsText(pkg.items)}</p>
        </div>
      ))}
      {remaining.length ? (
        <div className="space-y-0.5">
          <p><strong className="text-amber-700 dark:text-amber-400">{nextPackageLabel(own[own.length - 1].seq)}</strong> <span className="text-muted-foreground">· ainda não enviado, terá outro código</span></p>
          <p className="text-muted-foreground">{packageItemsText(remaining)}</p>
        </div>
      ) : null}
    </section>
  );
}

function Info({ icon, label, value, className }: { icon: ReactNode; label: string; value: string; className?: string }) {
  return (
    <div className={`flex items-start gap-3 rounded-lg border bg-muted/30 p-3 ${className || ""}`}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">{icon}</span>
      <div className="min-w-0"><p className="text-[10px] font-semibold uppercase text-muted-foreground">{label}</p><p className="break-words text-sm font-semibold">{value}</p></div>
    </div>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return <div><p className="text-[10px] font-semibold uppercase text-muted-foreground">{label}</p><p className={mono ? "break-all font-mono font-bold" : "font-semibold"}>{value}</p></div>;
}