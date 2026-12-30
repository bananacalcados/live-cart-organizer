import { useEffect, useState } from "react";
import { AlertTriangle, Clock, Loader2, Palette, Search, Target } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { LivePace } from "@/hooks/useLivePace";
import { colorSizesWithPair, colorsForSize, fewSizesWarning, mismatchMessage, modelSizes, paceModelName, type PaceModel } from "@/lib/livePace";

/**
 * Faixa fina no topo do painel da apresentadora: modelo no ar, há quanto tempo, cores, pedidos, números da cor marcada
 * e o aviso de troca (amarelo/vermelho). Some sozinho quando chega pedido ou quando ela troca de modelo.
 */
export function LivePaceBanner({ eventId, pace }: { eventId: string; pace: LivePace }) {
  const [open, setOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const { status, session, model, currentColor, config, mismatch } = pace;
  const markWanted = async () => {
    if (!mismatch || marking) return;
    setMarking(true);
    const error = await pace.markOnAir(mismatch.code);
    setMarking(false);
    if (error) toast.error("Não foi possível marcar: " + error);
    else toast.success(`${mismatch.code} no ar`);
  };
  const level = status?.level || "none";
  const few = fewSizesWarning(currentColor, config.min_sizes);
  const sizes = colorSizesWithPair(currentColor);

  return (
    <>
      {/* Aviso flutuante: fica à vista mesmo com a tela rolada nos comentários, sem cobrir a leitura (faixa fina no topo). */}
      {/* Marcação errada: estão pedindo outro produto. Enquanto aparece, o amarelo/vermelho do modelo marcado fica escondido. */}
      {mismatch && (
        <div role="alert" className="fixed left-1/2 top-2 z-40 flex w-[min(96vw,56rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-md border border-foreground bg-foreground px-3 py-2 text-background shadow-lg">
          <Target className="h-5 w-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 text-base font-extrabold md:text-lg">{mismatchMessage(mismatch)}</span>
          <span className="shrink-0 text-sm">{mismatch.count} {mismatch.count === 1 ? "pedido" : "pedidos"}</span>
          {mismatch.can_mark && (
            <Button type="button" size="sm" variant="secondary" className="h-9 shrink-0 font-bold" disabled={marking} onClick={markWanted}>
              {marking && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Marcar {mismatch.code} no ar
            </Button>
          )}
        </div>
      )}
      {!mismatch && status?.message && (
        <div role="alert" className={cn("pointer-events-none fixed left-1/2 top-2 z-40 flex w-[min(96vw,56rem)] -translate-x-1/2 items-center gap-2 rounded-md border px-3 py-2 shadow-lg",
          level === "vermelho" ? "border-destructive bg-destructive text-destructive-foreground" : "border-amber-500 bg-amber-400 text-black")}>
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 text-base font-extrabold md:text-lg">{status.message}</span>
          <span className="shrink-0 text-sm">{session?.codes.length} {session?.codes.length === 1 ? "cor" : "cores"} · {status.orders} {status.orders === 1 ? "pedido" : "pedidos"}</span>
        </div>
      )}
      <div
        role="status"
        aria-label="Ritmo da apresentação"
        className={cn("mb-4 rounded-md border px-3 py-2 shadow-sm",
          level === "vermelho" ? "border-destructive bg-destructive text-destructive-foreground"
            : level === "amarelo" ? "border-amber-500 bg-amber-400 text-black"
              : "border-border bg-card text-foreground")}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {session && model && status ? (
            <>
              <span className="min-w-0 flex-1 truncate text-sm font-bold">No ar: {pace.modelName}</span>
              <span className="flex shrink-0 items-center gap-1 text-sm tabular-nums"><Clock className="h-4 w-4" aria-hidden /> há {Math.floor(status.onModelMinutes)} min</span>
              <span className="shrink-0 text-sm">{session.codes.length} {session.codes.length === 1 ? "cor" : "cores"}</span>
              <span className="shrink-0 text-sm">{status.orders} {status.orders === 1 ? "pedido" : "pedidos"}</span>
            </>
          ) : (
            <span className="min-w-0 flex-1 text-sm text-muted-foreground">Nenhum produto no ar.</span>
          )}
          <Button type="button" size="sm" variant="secondary" className="h-8 shrink-0 gap-1" onClick={() => setOpen(true)}>
            <Palette className="h-4 w-4" /> Cores no número
          </Button>
        </div>
        {currentColor && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-extrabold">{currentColor.code}</span>
            <span>{currentColor.color || "sem cor"}</span>
            {sizes.length > 0 && <span>· números com par: <strong>{sizes.join(" ")}</strong></span>}
            {few && <span className={cn("rounded px-1.5 py-0.5 font-bold", level === "none" ? "bg-amber-400 text-black" : "bg-black/20")}>{few}</span>}
          </p>
        )}
      </div>
      {open && <ColorsBySizeDialog eventId={eventId} current={model} onClose={() => setOpen(false)} />}
    </>
  );
}

/** "Qual seu número?" → toca no número e vê só as cores que têm par, com o código de cada uma. */
function ColorsBySizeDialog({ eventId, current, onClose }: { eventId: string; current: PaceModel | null; onClose: () => void }) {
  const [model, setModel] = useState<PaceModel | null>(current);
  const [size, setSize] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => { setModel(current); }, [current]);

  const search = async () => {
    const term = q.trim();
    if (term.length < 2) return;
    setSearching(true);
    setNotFound(false);
    const { data } = await (supabase as any).rpc("live_model_lookup", { p_event_id: eventId, p_query: term });
    setSearching(false);
    if (!data) { setNotFound(true); return; }
    setModel(data as PaceModel);
    setSize(null);
  };

  const sizes = modelSizes(model);
  const colors = size ? colorsForSize(model, size) : [];
  const other = !!model && model.master_id !== current?.master_id;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cores no número</DialogTitle>
          <DialogDescription>{model ? paceModelName(model.name) : "Busque um modelo pelo código da cor ou pelo nome."}</DialogDescription>
        </DialogHeader>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
          <Input aria-label="Outro modelo ou código" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Outro modelo ou código (ex.: T280)" />
          <Button type="submit" variant="outline" disabled={searching || q.trim().length < 2} aria-label="Buscar modelo">
            {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          </Button>
        </form>
        {notFound && <p className="text-sm text-destructive">Não achei esse modelo.</p>}
        {other && current && (
          <Button type="button" variant="link" className="h-auto justify-start p-0" onClick={() => { setModel(current); setSize(null); }}>
            Voltar para o modelo no ar ({paceModelName(current.name)})
          </Button>
        )}
        {model && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Número da cliente">
              {sizes.map((s) => {
                const count = colorsForSize(model, s).length;
                return (
                  <Button key={s} type="button" variant={size === s ? "default" : "outline"} aria-pressed={size === s} disabled={count === 0}
                    className="h-14 min-w-14 flex-col gap-0 text-xl font-extrabold" onClick={() => setSize(s)} aria-label={`Número ${s}: ${count} ${count === 1 ? "cor" : "cores"}`}>
                    {s}<span className="text-[10px] font-medium">{count} {count === 1 ? "cor" : "cores"}</span>
                  </Button>
                );
              })}
            </div>
            {size ? (
              colors.length ? (
                <ul className="space-y-2" aria-label={`Cores no número ${size}`}>
                  {colors.map((c) => (
                    <li key={c.code} className="flex items-center gap-3 rounded-md border bg-card p-3">
                      <span className="w-20 shrink-0 text-2xl font-extrabold">{c.code}</span>
                      <span className="min-w-0 flex-1 truncate text-lg font-bold uppercase">{c.color || "sem cor"}</span>
                      <span className="shrink-0 text-sm text-muted-foreground">{c.stock} {c.stock === 1 ? "par" : "pares"}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">Nenhuma cor com par no {size}.</p>
            ) : <p className="text-sm text-muted-foreground">Toque no número da cliente.</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
