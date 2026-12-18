import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Loader2, PackageCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ARRIVED_PAGE, loadArrivedQueue, type ArrivedRow } from "@/lib/pos/reverseArrival";
import { ArrivedReverseList } from "./ArrivedReverseList";

interface Props { open: boolean; onClose: () => void; /** Abre a finalização manual da troca/devolução escolhida. */ onFinalize: (row: ArrivedRow) => void }

/** PDV → Trocas/Devolução → "Chegaram e não foram finalizadas". Uma leitura por página; nada é alterado aqui. */
export function ExchangeArrivedQueue({ open, onClose, onFinalize }: Props) {
  const [pages, setPages] = useState(1);
  const q = useQuery({
    queryKey: ["exchange-arrived-queue", pages], enabled: open,
    queryFn: async () => {
      let rows: ArrivedRow[] = []; let total = 0;
      for (let i = 0; i < pages; i++) { const p = await loadArrivedQueue(i * ARRIVED_PAGE); rows = rows.concat(p.rows); total = p.total || total; if (p.rows.length < ARRIVED_PAGE) break; }
      return { rows, total };
    },
  });
  const rows = q.data?.rows || [];
  const total = q.data?.total ?? 0;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl border-emerald-500/40 bg-pos-black">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl text-pos-white"><PackageCheck className="h-5 w-5 text-emerald-400" /> Chegaram e não foram finalizadas{q.data ? ` (${total})` : ""}</DialogTitle>
          <DialogDescription className="text-pos-white/60">O par devolvido já foi entregue na loja e a troca ou devolução continua aberta. A mais antiga aparece primeiro. Toque para conferir o par e finalizar.</DialogDescription>
        </DialogHeader>
        <ScrollArea className="h-[60vh] pr-2">
          {q.isLoading ? <div className="flex items-center justify-center py-10 text-pos-white/50"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Carregando...</div>
            : q.isError ? <p className="py-10 text-center text-sm text-red-300">Não consegui carregar a fila. <button type="button" className="underline" onClick={() => q.refetch()}>Tentar de novo</button></p>
            : !rows.length ? <p className="py-10 text-center text-sm text-pos-white/50">Nenhuma reversa entregue esperando finalização.</p>
            : <>
                <ArrivedReverseList rows={rows} dark onOpen={onFinalize} />
                {rows.length < total && <Button variant="ghost" className="mt-2 w-full text-emerald-300" disabled={q.isFetching} onClick={() => setPages((p) => p + 1)}>Carregar mais</Button>}
              </>}
        </ScrollArea>
        <div className="flex justify-end"><Button variant="ghost" className="text-pos-white/70" onClick={onClose}>Fechar</Button></div>
      </DialogContent>
    </Dialog>
  );
}
