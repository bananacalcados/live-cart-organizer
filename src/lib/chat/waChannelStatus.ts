/**
 * Estado do canal único `wa_msg_inserts` (um por aba). Separado do hook para
 * evitar import circular. `rejoined` = voltou a SUBSCRIBED depois de já ter
 * estado conectado (queda/erro/timeout) → as listas precisam ressincronizar.
 */
export type WaChannelStatus = "idle" | "SUBSCRIBED" | "CHANNEL_ERROR" | "TIMED_OUT" | "CLOSED" | string;

let status: WaChannelStatus = "idle";
let everJoined = false;
const listeners = new Set<(s: WaChannelStatus, rejoined: boolean) => void>();

export function reportWaChannelStatus(next: WaChannelStatus) {
  const prev = status;
  status = next;
  const rejoined = next === "SUBSCRIBED" && everJoined && prev !== "SUBSCRIBED";
  if (next === "SUBSCRIBED") everJoined = true;
  listeners.forEach((fn) => {
    try { fn(next, rejoined); } catch (e) { console.error("[wa_channel_status] listener", e); }
  });
}

/** Canal removido de propósito (nenhuma tela ouvindo): volta ao estado inicial. */
export function resetWaChannelStatus() {
  status = "idle";
  everJoined = false;
  listeners.forEach((fn) => { try { fn("idle", false); } catch { /* noop */ } });
}

export const getWaChannelStatus = () => status;

export function onWaChannelStatus(fn: (s: WaChannelStatus, rejoined: boolean) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
