// Espelha a trava do servidor (guard_exchange_replacement_sale) para a tela da Expedição.
import { reverseSituation, type ReverseKind, type ReverseStateRow, type ReverseTone } from "./reverseArrival";

/** Os campos da reversa são opcionais: sem eles o aviso é o de sempre. A trava (canConclude) nunca depende deles. */
export type ExchangeLockRow = { pedido_novo_id: string; codigo_devolucao: string; status: string; modo_expedicao: string }
  & Partial<Pick<ReverseStateRow, "td_id" | "pedido_original_id" | "tipo" | "reverse_code" | "tracked" | "label_at" | "tracking_status" | "tracking_delivered_at">>;
export interface ExchangeLock {
  code: string; canDelete: false; canConclude: boolean; reason: string | null;
  /** action = a reversa já chegou na loja e a equipe precisa conferir e finalizar; wait = ainda esperando o par. */
  tone: ReverseTone; reverse: ReverseKind | null; saleId: string | null;
  /** Ordenação da Expedição: o par já chegou ou a troca já foi liberada para envio. */
  arrived: boolean;
}

/** Pedido normal = 0; troca recebida = 1; troca ainda aguardando o par = 2. */
export const expeditionExchangeRank = (lock: Pick<ExchangeLock, "arrived"> | null | undefined): number =>
  !lock ? 0 : lock.arrived ? 1 : 2;

const OPEN_WAITING = ["iniciada", "aguardando_retorno", "recebido_conferencia"];

export function exchangeLockFor(row: ExchangeLockRow | null | undefined, now: number = Date.now()): ExchangeLock | null {
  if (!row || row.status === "cancelada" || row.status === "concluida") return null;
  const waiting = row.modo_expedicao === "aguarda_retorno" && OPEN_WAITING.includes(row.status);
  // Situação da reversa só muda o TEXTO e a cor do aviso; a trava segue a mesma até a finalização manual.
  const sit = waiting && row.status !== "recebido_conferencia" && row.tracked !== undefined
    ? reverseSituation({ tipo: row.tipo || "troca", reverse_code: row.reverse_code ?? null, tracked: !!row.tracked, label_at: row.label_at ?? null, tracking_status: row.tracking_status ?? null, tracking_delivered_at: row.tracking_delivered_at ?? null }, now)
    : null;
  const how = "finalizar em PDV → Trocas/Devolução → Finalizar";
  const reason = !waiting ? null : row.status === "recebido_conferencia"
    ? "PAR CONFERIDO, MAS A FINALIZAÇÃO NO PDV FICOU PENDENTE — refazer em PDV → Trocas/Devolução → Finalizar"
    : !sit ? `PAR DEVOLVIDO AINDA NÃO RECEBIDO — quando chegar, ${how}`
    : sit.tone === "action" ? `${sit.text} (PDV → Trocas/Devolução → Finalizar)`
    : `${sit.text} — quando chegar, ${how}`;
  const arrived = row.status === "recebido_conferencia" || row.status === "aguardando_envio" || sit?.tone === "action";
  return { code: row.codigo_devolucao, canDelete: false, canConclude: !waiting, reason, tone: sit?.tone === "action" ? "action" : "wait", reverse: sit?.kind ?? null, saleId: row.pedido_original_id ?? null, arrived };
}

export function buildExchangeLocks(rows: ExchangeLockRow[], now: number = Date.now()): Record<string, ExchangeLock> {
  const out: Record<string, ExchangeLock> = {};
  for (const r of rows) { const l = exchangeLockFor(r, now); if (l && !out[r.pedido_novo_id]) out[r.pedido_novo_id] = l; }
  return out;
}
