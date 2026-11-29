import { supabase } from "@/integrations/supabase/client";

/** PDV mobile push: device registration, pause and "conversation open" marker. Server decides recipients. */
const ENDPOINT_KEY = "pos_push_endpoint";
export type PushSupport = "ok" | "ios-install" | "unsupported";

export function isIos(ua = navigator.userAgent, touch = navigator.maxTouchPoints) {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
}
export function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
export function pushSupport(): PushSupport {
  const has = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIos() && !isStandalone()) return "ios-install";
  return has ? "ok" : "unsupported";
}
export function savedEndpoint(): string | null { try { return localStorage.getItem(ENDPOINT_KEY); } catch { return null; } }
function saveEndpoint(v: string | null) { try { v ? localStorage.setItem(ENDPOINT_KEY, v) : localStorage.removeItem(ENDPOINT_KEY); } catch { /* ignore */ } }

export function urlBase64ToUint8Array(b64: string) {
  const p = (b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
}
function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array) {
  if (!a) return false; const x = new Uint8Array(a); return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function callFn(body: object) {
  const { data, error } = await supabase.functions.invoke("pos-mobile-push", { body });
  if (error) throw new Error((data as { error?: string })?.error || "Falha ao falar com o servidor");
  return data as Record<string, unknown>;
}

export type DeviceState = { registered: boolean; paused?: boolean; store_id?: string; seller_id?: string; store_has_hours?: boolean; switch_on?: boolean };

export async function deviceState(): Promise<DeviceState> {
  const ep = savedEndpoint();
  if (!ep) return { registered: false };
  const { data, error } = await supabase.rpc("pos_push_update", { p_endpoint: ep });
  if (error) throw error;
  const s = data as DeviceState;
  if (!s.registered) saveEndpoint(null);
  return s;
}

export async function activatePush(storeId: string, sellerId: string): Promise<DeviceState> {
  if (pushSupport() !== "ok") throw new Error("Este navegador não recebe avisos");
  const perm = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (perm !== "granted") throw new Error("Permissão de notificação negada. Libere nas configurações do navegador.");
  const reg = await navigator.serviceWorker.register("/push-sw.js");
  await navigator.serviceWorker.ready;
  const { publicKey } = await callFn({ action: "public-key" }) as { publicKey: string };
  const key = urlBase64ToUint8Array(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  const { error } = await supabase.rpc("pos_push_register", { p_store_id: storeId, p_seller_id: sellerId, p_endpoint: sub.endpoint, p_p256dh: j.keys!.p256dh, p_auth: j.keys!.auth, p_platform: isIos() ? "ios" : /Android/.test(navigator.userAgent) ? "android" : "web" });
  if (error) throw error;
  saveEndpoint(sub.endpoint);
  return deviceState();
}

export async function setPushPaused(paused: boolean) {
  const ep = savedEndpoint(); if (!ep) return;
  const { error } = await supabase.rpc("pos_push_update", { p_endpoint: ep, p_paused: paused }); if (error) throw error;
}

export async function deactivatePush() {
  const ep = savedEndpoint();
  if (ep) { const { error } = await supabase.from("pos_push_devices").delete().eq("endpoint", ep); if (error) throw error; }
  try { const reg = await navigator.serviceWorker.getRegistration("/push-sw.js"); const sub = await reg?.pushManager.getSubscription(); await sub?.unsubscribe(); } catch { /* already gone */ }
  saveEndpoint(null);
}

export async function sendTestPush() { const ep = savedEndpoint(); if (!ep) throw new Error("Aparelho não ativado"); return callFn({ action: "test", endpoint: ep }); }

/** Marks which conversation is open on this device so it doesn't get a push for it. No-op when not registered. */
export function markOpenConversation(phone: string | null, numberId: string | null) {
  const ep = savedEndpoint(); if (!ep) return;
  void supabase.rpc("pos_push_update", { p_endpoint: ep, p_set_open: true, p_open_phone: phone, p_open_number_id: numberId }).then(() => undefined, () => undefined);
}
