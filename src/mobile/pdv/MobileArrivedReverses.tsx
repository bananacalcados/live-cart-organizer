import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ArrivedReverseList } from "@/components/pos/ArrivedReverseList";
import { loadArrivedQueue } from "@/lib/pos/reverseArrival";

/** Aba Trocas do celular: fila das reversas que já chegaram na loja. Só consulta; a finalização é feita no computador. */
export function MobileArrivedReverses() {
  const q = useQuery({ queryKey: ["mobile-arrived-reverses"], queryFn: () => loadArrivedQueue(0) });
  const rows = q.data?.rows || [];
  return (
    <section className="space-y-3" aria-label="Chegaram e não foram finalizadas">
      <div>
        <h2 className="text-lg font-bold">Chegaram e não foram finalizadas{q.data ? ` (${q.data.total})` : ""}</h2>
        <p className="text-sm text-muted-foreground">O par devolvido já foi entregue na loja. Confira o par e finalize pelo computador, em PDV → Trocas/Devolução.</p>
      </div>
      {q.isLoading ? <Loader2 className="mx-auto h-6 w-6 animate-spin" />
        : q.isError ? <div className="space-y-2 rounded-lg border p-3 text-sm"><p>Não consegui carregar a fila.</p><Button variant="outline" className="h-11 w-full" onClick={() => q.refetch()}>Tentar de novo</Button></div>
        : !rows.length ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">Nenhuma reversa entregue esperando finalização.</p>
        : <>
            <ArrivedReverseList rows={rows} />
            {rows.length < (q.data?.total ?? 0) && <p className="text-sm text-muted-foreground">Mostrando as {rows.length} mais antigas de {q.data?.total}.</p>}
          </>}
    </section>
  );
}
