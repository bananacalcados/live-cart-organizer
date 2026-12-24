import { create } from "zustand";
import { supabase } from "@/integrations/supabase/client";
import { AGENCY_REMIND_MS, type AgencyAlert, type CorreiosIncident } from "@/lib/pos/agencyAlerts";

const MUTE_KEY = "pos-agency-alert-muted";
const readMuted = () => { try { return localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; } };

interface AgencyAlertState {
  alerts: AgencyAlert[];
  incident: CorreiosIncident | null;
  loadError: boolean;
  snoozedUntil: Record<string, number>;
  muted: boolean;
  openRequest: { phone: string; numberId: string | null } | null;
  /** Liga a leitura única + o tempo real; devolve a função que desliga (contada por uso). */
  init: () => () => void;
  reload: () => Promise<void>;
  claim: (id: string) => Promise<{ ok: boolean; by?: string | null; error?: string }>;
  resolve: (id: string, how: string, note?: string) => Promise<{ ok: boolean; error?: string }>;
  normalize: () => Promise<{ ok: boolean; error?: string }>;
  snooze: (id: string) => void;
  setMuted: (muted: boolean) => void;
  requestOpen: (phone: string, numberId: string | null) => void;
  clearOpenRequest: () => void;
}

let users = 0;
let channel: ReturnType<typeof supabase.channel> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let subscribedOnce = false;

export const useAgencyAlertStore = create<AgencyAlertState>((set, get) => ({
  alerts: [],
  incident: null,
  loadError: false,
  snoozedUntil: {},
  muted: readMuted(),
  openRequest: null,

  reload: () => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const { data, error } = await supabase.rpc("support_agency_state" as never);
      if (error) { set({ loadError: true }); return; }
      const next = (data || {}) as { alerts?: AgencyAlert[]; incident?: CorreiosIncident | null };
      const alerts = next.alerts || [];
      const incident = next.incident || null;
      const cur = get();
      // Mantém a mesma referência quando nada mudou (evita redesenhar a lista de conversas).
      set({
        loadError: false,
        alerts: JSON.stringify(cur.alerts) === JSON.stringify(alerts) ? cur.alerts : alerts,
        incident: JSON.stringify(cur.incident) === JSON.stringify(incident) ? cur.incident : incident,
      });
    })().finally(() => { inFlight = null; });
    return inFlight;
  },

  init: () => {
    users += 1;
    if (users === 1) {
      void get().reload();
      const ring = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { void get().reload(); }, 300);
      };
      subscribedOnce = false;
      channel = supabase
        .channel(`support-agency-alerts-${Math.random().toString(36).slice(2)}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "support_agency_alerts" }, ring)
        .on("postgres_changes", { event: "*", schema: "public", table: "support_correios_incidents" }, ring)
        .subscribe((status) => {
          if (status !== "SUBSCRIBED") return;
          // Reconexão: avisos perdidos não são reenviados, então relê uma vez.
          if (subscribedOnce) ring();
          subscribedOnce = true;
        });
    }
    return () => {
      users = Math.max(0, users - 1);
      if (users === 0 && channel) {
        if (timer) clearTimeout(timer);
        void supabase.removeChannel(channel);
        channel = null;
      }
    };
  },

  claim: async (id) => {
    const { data, error } = await supabase.rpc("support_agency_claim" as never, { p_id: id } as never);
    if (error) return { ok: false, error: error.message };
    void get().reload();
    const r = (data || {}) as { ok?: boolean; assumido_por_nome?: string | null };
    return { ok: !!r.ok, by: r.assumido_por_nome ?? null };
  },

  resolve: async (id, how, note) => {
    const { data, error } = await supabase.rpc("support_agency_resolve" as never, { p_id: id, p_how: how, p_note: note || null } as never);
    if (error) return { ok: false, error: error.message };
    void get().reload();
    return { ok: !!(data as { ok?: boolean } | null)?.ok };
  },

  normalize: async () => {
    const { error } = await supabase.rpc("support_correios_incident_normalize" as never);
    if (error) return { ok: false, error: error.message };
    void get().reload();
    return { ok: true };
  },

  snooze: (id) => set((s) => ({ snoozedUntil: { ...s.snoozedUntil, [id]: Date.now() + AGENCY_REMIND_MS } })),
  setMuted: (muted) => {
    try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch { /* ignore */ }
    set({ muted });
  },
  requestOpen: (phone, numberId) => set({ openRequest: { phone, numberId } }),
  clearOpenRequest: () => set({ openRequest: null }),
}));
