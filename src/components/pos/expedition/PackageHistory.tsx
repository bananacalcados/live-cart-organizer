import { CheckCircle2, Clock, Copy, PackageCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type PackageItem, type ShipmentPackage, nextPackageLabel, packageDay } from "@/lib/pos/salePackages";

function ItemLines({ items }: { items: PackageItem[] }) {
  return (
    <ul className="mt-2 space-y-1">
      {items.map((item, index) => (
        <li key={`${item.id || index}`} className="break-words text-sm">
          <span className="font-bold">{item.qty}x</span> {item.name || "Produto"}
          {(item.variant || item.size) && <span> · {[item.variant, item.size && `Tam ${item.size}`].filter(Boolean).join(" · ")}</span>}
          {item.sku && <span className="text-muted-foreground"> · SKU {item.sku}</span>}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  packages: ShipmentPackage[];
  /** Produtos que ainda não saíram. Vazio = pedido todo enviado. */
  remaining?: PackageItem[];
  /** Texto do bloco do restante quando os produtos já estão na conferência (padrão: aguardando produto). */
  remainingReady?: boolean;
}

/** Histórico do envio em mais de um pacote: uma linha por pacote que saiu e o bloco do que falta enviar. */
export function PackageHistory({ packages, remaining = [], remainingReady = false }: Props) {
  if (!packages.length) return null;
  return (
    <section aria-label="Pacotes deste pedido" className="space-y-2">
      <p className="flex items-center gap-2 text-base font-black"><PackageCheck className="h-5 w-5" />Este pedido está indo em mais de um pacote</p>
      {packages.map((pkg) => (
        <div key={pkg.seq} className="rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-black">{pkg.label}</span>
            <Badge className="bg-exp-done text-white"><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Enviado em {packageDay(pkg.shippedAt)}</Badge>
            {pkg.shippedBy && <span className="text-sm text-muted-foreground">por {pkg.shippedBy}</span>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{pkg.carrier || "Sem transportadora"}</span>
            {pkg.code ? (
              <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => { void navigator.clipboard.writeText(pkg.code || ""); toast.success("Código copiado"); }}>
                <Copy className="mr-1 h-3.5 w-3.5" />{pkg.code}
              </Button>
            ) : <span className="text-muted-foreground">sem código de rastreio</span>}
          </div>
          <ItemLines items={pkg.items} />
        </div>
      ))}
      {remaining.length > 0 && (
        <div className="rounded-lg border-2 border-dashed border-amber-500 bg-amber-500/10 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-black">{nextPackageLabel(packages[packages.length - 1].seq)}</span>
            <Badge className="bg-amber-500 text-white"><Clock className="mr-1 h-3.5 w-3.5" />{remainingReady ? "Pronto para enviar" : "Aguardando produto"}</Badge>
          </div>
          <p className="mt-1 text-sm font-semibold">Precisa de etiqueta e código de rastreio novos. O código do pacote que já saiu não é aceito.</p>
          <ItemLines items={remaining} />
        </div>
      )}
    </section>
  );
}
