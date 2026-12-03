import { describe, expect, it } from "vitest";
import {
  buildShipmentIncidentPatch,
  buildShipmentIncidentsPatch,
  normalizeIncidents,
  incidentInputToIso,
  toIncidentInputValue,
} from "@/lib/shipmentTracking";

describe("data do aviso manual de envio", () => {
  it("aceita uma data passada e grava somente tipo e data do aviso", () => {
    const now = new Date("2026-12-03T17:00:00.000Z");
    const patch = buildShipmentIncidentPatch("atraso_rota", "2026-11-28T13:45", now);

    expect(patch).toEqual({
      incident_type: "atraso_rota",
      incident_at: new Date("2026-11-28T13:45").toISOString(),
    });
    expect(Object.keys(patch)).toEqual(["incident_type", "incident_at"]);
    expect(patch).not.toHaveProperty("real_tracking_code");
    expect(patch).not.toHaveProperty("real_events");
    expect(patch).not.toHaveProperty("real_service_code");
    expect(patch).not.toHaveProperty("stage");
    expect(patch).not.toHaveProperty("delivered_at");
  });

  it("permite remover o aviso sem tocar no rastreio", () => {
    expect(buildShipmentIncidentPatch(null)).toEqual({ incident_type: null, incident_at: null });
  });

  it("recusa data futura ou inválida", () => {
    const now = new Date("2026-12-03T17:00:00.000Z");
    expect(() => incidentInputToIso("2026-12-04T10:00", now)).toThrow("não pode estar no futuro");
    expect(() => incidentInputToIso("data errada", now)).toThrow("data válida");
  });

  it("mostra a data salva no campo usando a hora local", () => {
    const localDate = new Date(2026, 10, 28, 9, 35);
    const input = toIncidentInputValue(localDate.toISOString());
    expect(input).toBe("2026-11-28T09:35");
    expect(incidentInputToIso(input, new Date(2026, 11, 3))).toBe(localDate.toISOString());
  });
});

describe("vários avisos no acompanhamento", () => {
  it("guarda todos em ordem e espelha o mais recente no aviso antigo", () => {
    const patch = buildShipmentIncidentsPatch([
      { id: "2", type: "extraviado", at: "2026-12-03T10:00:00.000Z" },
      { id: "1", type: "atraso_rota", at: "2026-11-28T10:00:00.000Z" },
    ]);
    expect(patch.incidents.map((i) => i.id)).toEqual(["1", "2"]);
    expect(patch.incident_type).toBe("extraviado");
    expect(patch.incident_at).toBe("2026-12-03T10:00:00.000Z");
    expect(Object.keys(patch).sort()).toEqual(["incident_at", "incident_type", "incidents"]);
  });
  it("sem avisos limpa o aviso antigo", () => {
    expect(buildShipmentIncidentsPatch([])).toEqual({ incidents: [], incident_type: null, incident_at: null });
  });
  it("lê o aviso único antigo quando a lista está vazia", () => {
    expect(normalizeIncidents({ incidents: [], incident_type: "atraso_rota", incident_at: "2026-11-28T10:00:00.000Z" }))
      .toHaveLength(1);
  });
});
