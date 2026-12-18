import { Button } from "@/components/ui/button";
import { EXTRA_LABEL, type ExtraKind } from "@/lib/pos/expeditionExtras";

type GapOrder = { items: unknown[]; load_gaps?: ("items" | "delivery")[] };

/** Quantidade de itens do cartão. Quando a leitura falhou diz isso e oferece tentar de novo: nunca mostra zero por falha. */
export function ItemsCount({ order, onRetry }: { order: GapOrder; onRetry: () => void }) {
  if (order.load_gaps?.includes("items")) {
    return (
      <button type="button" className="rounded font-black text-destructive underline underline-offset-2" onClick={(e) => { e.stopPropagation(); onRetry(); }}>
        Itens não carregados — tentar de novo
      </button>
    );
  }
  return <span>{order.items.length} item(ns)</span>;
}

/** O que não carregou nesta lista, em palavras simples. */
export function loadGapLabels(orders: GapOrder[], failed: ExtraKind[]): string[] {
  const out: string[] = [];
  if (orders.some((o) => o.load_gaps?.includes("items"))) out.push("itens de alguns pedidos");
  if (orders.some((o) => o.load_gaps?.includes("delivery"))) out.push("forma de entrega de alguns pedidos");
  for (const kind of failed) out.push(EXTRA_LABEL[kind]);
  return out;
}

export function LoadGapsBanner({ orders, failed, onRetry }: { orders: GapOrder[]; failed: ExtraKind[]; onRetry: () => void }) {
  const labels = loadGapLabels(orders, failed);
  if (!labels.length) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-destructive bg-destructive/10 px-4 py-2 text-base font-bold text-pos-text">
      <span className="min-w-0 flex-1">
        Não carregou: {labels.join(", ")}. Nada foi zerado nem liberado por causa disso
        {failed.includes("locks") ? " — o botão EXCLUIR fica travado até a trava de troca carregar" : ""}.
      </span>
      <Button size="sm" variant="outline" className="font-black" onClick={onRetry}>Tentar de novo</Button>
    </div>
  );
}

/** Texto da lista vazia: diz qual campo procurou o quê, para quem digitou cliente no campo de produto (ou o contrário). */
export function emptyListMessage(stage: string, search: string, product: string): string {
  if (stage === "concluido" && product.trim()) return "Nenhum produto com esse nome — para buscar cliente use o campo ao lado";
  if (stage === "concluido" && search.trim()) return "Nenhum cliente, telefone ou rastreio com esse texto — para buscar produto use o campo “Produto / SKU”";
  return "Nenhum pedido nesta etapa";
}
