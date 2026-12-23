import { Truck } from "lucide-react";
import { toast } from "sonner";
import { type ShipmentPackage, nextPackageLabel, packageDay, packageItemsText, packagesForOrder, remainingFromPackages } from "@/lib/pos/salePackages";

/** Widget pequeno, usado pelo chat do computador, da live e do celular: a regra dos pacotes fica em lib/pos/salePackages. */
export interface ShipmentOrderItem { id?: string; name: string; variant?: string; size?: string; quantity?: number }

/** Rastreio do pedido: um código só, ou um por pacote quando o pedido saiu em mais de um envio. */
export function OrderShipments({ items = [], trackingCode, packages, failed }: { items?: ShipmentOrderItem[]; trackingCode?: string | null; packages: ShipmentPackage[]; failed: boolean }) {
  const ids = items.map((item) => item.id).filter(Boolean) as string[];
  const own = packagesForOrder(packages, ids);
  const copy = (code: string) => void navigator.clipboard.writeText(code).then(() => toast.success("Código copiado"));
  if (!own.length) {
    if (!trackingCode && !failed) return null;
    return (
      <div className="space-y-0.5 text-xs text-muted-foreground">
        {trackingCode ? <p className="flex items-center gap-1"><Truck className="h-3 w-3" />{trackingCode}</p> : null}
        {failed ? <p className="font-semibold text-amber-700 dark:text-amber-400">Não deu para conferir se este pedido tem mais de um pacote. Feche e abra de novo.</p> : null}
      </div>
    );
  }
  const remaining = ids.length
    ? remainingFromPackages(items.filter((item) => item.id).map((item) => ({ id: item.id as string, product_name: item.name, size: item.size, quantity: item.quantity ?? 1 })), own)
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
