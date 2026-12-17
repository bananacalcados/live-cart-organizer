import { AlertTriangle } from "lucide-react";
import type { StockException } from "@/lib/liveNoRestock";

/** Selo do item vendido por exceção de produto "sem reposição". Quem abriu e a hora aparecem ao passar o mouse. */
export function StockExceptionBadge({ exception }: { exception?: StockException | null }) {
  if (!exception?.confirmed) return null;
  const when = exception.at ? new Date(exception.at) : null;
  const hour = when && !Number.isNaN(when.getTime())
    ? when.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : null;
  const tip = `Exceção de estoque aberta por ${exception.name || "equipe"}${hour ? ` em ${hour}` : ""}`;
  return (
    <span title={tip} aria-label={tip}
      className="inline-flex items-center gap-0.5 rounded border border-destructive/50 bg-destructive/10 px-1 py-px text-[10px] font-semibold leading-tight text-destructive">
      <AlertTriangle className="h-2.5 w-2.5" aria-hidden /> Exceção de estoque
    </span>
  );
}
