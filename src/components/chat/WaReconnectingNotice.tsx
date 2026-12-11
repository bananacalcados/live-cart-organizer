import { useWaChannelReconnecting } from "@/lib/chat/waListSync";
import { cn } from "@/lib/utils";

/** Aviso discreto quando o canal de mensagens caiu (só no modo por evento). */
export function WaReconnectingNotice({ active, className }: { active: boolean; className?: string }) {
  const down = useWaChannelReconnecting(active);
  if (!down) return null;
  return (
    <span role="status" className={cn("inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600", className)}>
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
      Reconectando…
    </span>
  );
}
