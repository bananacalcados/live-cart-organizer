import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";

/** Faixa no topo do PDV: 2+ clientes com código recusado em 60 min. Fica até alguém clicar em "Normalizado". */
export function AgencyContractBanner() {
  const init = useAgencyAlertStore((s) => s.init);
  const incident = useAgencyAlertStore((s) => s.incident);
  const normalize = useAgencyAlertStore((s) => s.normalize);
  const [busy, setBusy] = useState(false);

  useEffect(() => init(), [init]);
  if (!incident) return null;

  const done = async () => {
    if (busy) return;
    setBusy(true);
    const r = await normalize();
    setBusy(false);
    if (!r.ok) toast.error(`Não foi possível salvar: ${r.error || "tente de novo"}`);
  };

  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-400 px-3 py-1.5 text-center text-sm font-semibold text-black">
      <span>⚠️ Possível problema no contrato dos Correios: códigos sendo recusados. Use a Frenet até normalizar.</span>
      <Button size="sm" variant="secondary" className="h-7 bg-black text-white hover:bg-black/80" disabled={busy} onClick={done}>Normalizado</Button>
    </div>
  );
}
