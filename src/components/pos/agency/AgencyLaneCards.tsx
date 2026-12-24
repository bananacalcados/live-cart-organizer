import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { agencyAlertName, agencyElapsedLabel, type AgencyAlert } from "@/lib/pos/agencyAlerts";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";
import { AgencyResolveDialog } from "./AgencyResolveDialog";

/**
 * Cards fixos no topo da linha de Suporte: cliente na agência com o código da reversa recusado.
 * Lê só o estado compartilhado dos alertas (nenhuma consulta própria); some quando alguém marca "Resolvido".
 */
export function AgencyLaneCards({ onOpen }: { onOpen: (alert: AgencyAlert) => void }) {
  const init = useAgencyAlertStore((s) => s.init);
  const alerts = useAgencyAlertStore((s) => s.alerts);
  const claim = useAgencyAlertStore((s) => s.claim);
  const [now, setNow] = useState(() => Date.now());
  const [resolving, setResolving] = useState<AgencyAlert | null>(null);

  useEffect(() => init(), [init]);
  useEffect(() => {
    if (!alerts.length) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(id);
  }, [alerts.length]);

  if (!alerts.length) return null;

  const assume = async (a: AgencyAlert) => {
    const r = await claim(a.id);
    if (r.error) toast.error(`Não foi possível registrar: ${r.error}`);
    else if (!r.ok) toast.info(r.by ? `${r.by} já assumiu.` : "Esse alerta já foi assumido.");
    else toast.success("Registrado: você assumiu.");
  };

  return (
    <div className="mb-1.5 flex snap-x gap-2 overflow-x-auto pb-1" aria-label="Clientes na agência agora">
      {alerts.map((a) => (
        <div
          key={a.id}
          data-testid="agency-alert-card"
          className="w-[250px] shrink-0 snap-start rounded-lg border-2 border-red-700 bg-red-600 p-2 text-white shadow-md"
        >
          <button type="button" className="block w-full text-left" onClick={() => onOpen(a)} title="Abrir a conversa">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-red-700">
                <AlertTriangle className="h-3 w-3" /> NA AGÊNCIA AGORA
              </span>
              <span className="text-[11px] font-bold tabular-nums">{agencyElapsedLabel(a.detected_at, now)}</span>
            </div>
            <p className="mt-1 truncate text-sm font-bold">{agencyAlertName(a)}</p>
            {a.instance_label && <p className="truncate text-[10px] opacity-90">{a.instance_label}</p>}
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug opacity-95">{a.last_message || a.excerpt}</p>
          </button>
          <div className="mt-1.5 flex items-center gap-1.5">
            {a.status === "aberto" ? (
              <Button size="sm" variant="secondary" className="h-7 flex-1 text-[11px] font-bold" onClick={() => assume(a)}>Assumi</Button>
            ) : (
              <span className="flex-1 truncate text-[10px] font-semibold">Com {a.assumido_por_nome || "a equipe"}</span>
            )}
            <Button size="sm" className="h-7 flex-1 bg-white text-[11px] font-bold text-red-700 hover:bg-white/90" onClick={() => setResolving(a)}>Resolvido</Button>
          </div>
        </div>
      ))}
      {resolving && <AgencyResolveDialog alert={resolving} onClose={() => setResolving(null)} />}
    </div>
  );
}
