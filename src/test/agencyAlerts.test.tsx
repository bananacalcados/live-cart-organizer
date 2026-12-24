import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => {
  const channel: any = { on: () => channel, subscribe: () => channel };
  return { supabase: { rpc: (...a: unknown[]) => rpc(...a), channel: () => channel, removeChannel: vi.fn() } };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { AGENCY_REMIND_MS, agencyElapsedLabel, nextModalAlert, type AgencyAlert } from "@/lib/pos/agencyAlerts";
import { useAgencyAlertStore } from "@/stores/agencyAlertStore";
import { AgencyAlertModal } from "@/components/pos/agency/AgencyAlertModal";
import { AgencyLaneCards } from "@/components/pos/agency/AgencyLaneCards";
import { AgencyContractBanner } from "@/components/pos/agency/AgencyContractBanner";

const T0 = new Date("2026-12-24T15:00:00Z").getTime();
const alert = (o: Partial<AgencyAlert> = {}): AgencyAlert => ({
  id: "a1", phone: "5511999990001", whatsapp_number_id: "n1", channel: "whatsapp", customer_name: "Cliente Teste",
  excerpt: "contrato suspenso", last_message: "Estou na agência e o código não foi aceito", last_message_at: new Date(T0).toISOString(),
  detected_at: new Date(T0 - 3 * 60_000).toISOString(), status: "aberto", assumido_por_nome: null, assumido_em: null, instance_label: "Meta Pérola", ...o,
});
let state: { alerts: AgencyAlert[]; incident: unknown } = { alerts: [], incident: null };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0);
  state = { alerts: [alert()], incident: null };
  rpc.mockReset();
  rpc.mockImplementation(async (name: string) => {
    if (name === "support_agency_state") return { data: state, error: null };
    if (name === "support_agency_claim") { state = { ...state, alerts: state.alerts.map((a) => ({ ...a, status: "assumido", assumido_por_nome: "Bia" })) }; return { data: { ok: true, assumido_por_nome: "Bia" }, error: null }; }
    if (name === "support_agency_resolve") { state = { ...state, alerts: [] }; return { data: { ok: true }, error: null }; }
    if (name === "support_correios_incident_normalize") { state = { ...state, incident: null }; return { data: { ok: true }, error: null }; }
    return { data: null, error: null };
  });
  useAgencyAlertStore.setState({ alerts: [], incident: null, snoozedUntil: {}, muted: true, openRequest: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("alerta na agência — regras da tela", () => {
  it("contador mostra o tempo desde a mensagem", () => {
    expect(agencyElapsedLabel(new Date(T0 - 20_000).toISOString(), T0)).toBe("agora");
    expect(agencyElapsedLabel(new Date(T0 - 3 * 60_000).toISOString(), T0)).toBe("há 3 min");
    expect(agencyElapsedLabel(new Date(T0 - 65 * 60_000).toISOString(), T0)).toBe("há 1 h 5 min");
  });
  it("aviso só para alerta sem dono e fora da pausa de 2 minutos", () => {
    const a = alert();
    expect(nextModalAlert([a], {}, T0)?.id).toBe("a1");
    expect(nextModalAlert([a], { a1: T0 + AGENCY_REMIND_MS }, T0 + AGENCY_REMIND_MS - 1)).toBeNull();
    expect(nextModalAlert([a], { a1: T0 + AGENCY_REMIND_MS }, T0 + AGENCY_REMIND_MS)?.id).toBe("a1");
    expect(nextModalAlert([alert({ status: "assumido" })], {}, T0)).toBeNull();
  });
});

describe("aviso na tela", () => {
  it("mostra cliente, instância e última mensagem; fechado sem assumir volta em 2 minutos", async () => {
    render(<AgencyAlertModal onAttend={() => {}} />);
    await flush();
    expect(screen.getByText("Cliente Teste")).toBeTruthy();
    expect(screen.getByText("Instância: Meta Pérola")).toBeTruthy();
    expect(screen.getByText("Estou na agência e o código não foi aceito")).toBeTruthy();
    expect(screen.getByText("há 3 min")).toBeTruthy();
    act(() => useAgencyAlertStore.getState().snooze("a1"));
    expect(screen.queryByText("Cliente Teste")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(AGENCY_REMIND_MS - 15_000); });
    expect(screen.queryByText("Cliente Teste")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText("Cliente Teste")).toBeTruthy();
  });
  it("Assumi registra quem assumiu e o aviso some; Atender agora também abre a conversa", async () => {
    const onAttend = vi.fn();
    render(<AgencyAlertModal onAttend={onAttend} />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Atender agora" })); await vi.advanceTimersByTimeAsync(0); });
    expect(rpc).toHaveBeenCalledWith("support_agency_claim", { p_id: "a1" });
    expect(onAttend).toHaveBeenCalledWith(expect.objectContaining({ phone: "5511999990001", whatsapp_number_id: "n1" }));
    await flush();
    expect(screen.queryByRole("button", { name: "Assumi" })).toBeNull();
  });
});

describe("card fixo e faixa", () => {
  it("card vermelho com etiqueta e contador; Resolvido exige dizer como e tira o card", async () => {
    render(<AgencyLaneCards onOpen={() => {}} />);
    await flush();
    expect(screen.getByText("NA AGÊNCIA AGORA")).toBeTruthy();
    expect(screen.getByText("há 3 min")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resolvido" }));
    const save = screen.getByRole("button", { name: "Marcar como resolvido" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Enviei pela Frenet" }));
    await act(async () => { fireEvent.click(save); await vi.advanceTimersByTimeAsync(0); });
    expect(rpc).toHaveBeenCalledWith("support_agency_resolve", { p_id: "a1", p_how: "frenet", p_note: null });
    await flush();
    expect(screen.queryByText("NA AGÊNCIA AGORA")).toBeNull();
  });
  it("faixa do contrato fica até clicar em Normalizado", async () => {
    state = { alerts: [], incident: { id: "i1", opened_at: new Date(T0).toISOString(), clientes: 2 } };
    render(<AgencyContractBanner />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Use a Frenet até normalizar");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Normalizado" })); await vi.advanceTimersByTimeAsync(0); });
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
